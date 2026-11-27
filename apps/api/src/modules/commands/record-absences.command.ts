import { MAX_STUDENTS_PER_COMMAND, recordAbsencesCommandSchema, type AttendanceStatus } from '@planejai/shared';
import { and, eq, sql } from 'drizzle-orm';
import { queryRows } from '../../db/query';
import { attendances, lessons, teachingAssignments } from '../../db/schema';
import { withTx } from '../../db/transaction';
import { assignmentField } from './create-lesson.command';
import { CommandFieldError, type CommandDefinition, type Draft } from './engine';
import {
  ATTENDANCE_LABELS,
  lessonsOn,
  nextSequence,
  ordinal,
  plural,
  rosterForLesson,
  type RosterWithAttendance,
} from './lessons';
import { addDays, formatDateBr, isNobody, matchOption, matchRosterStudent, parseAbsenceLines, parseDate, todayIso } from './parsers';
import type { AssignmentRef } from './queries';

/**
 * `/cadastrar-falta`: chamada de uma aula. O professor informa quem faltou
 * (ou falta justificada); todos os outros alunos ativos ficam presentes.
 * Refazer a chamada corrige a anterior (a auditoria guarda o valor antigo).
 * Se não houver aula registrada no dia, ela é registrada junto.
 */

interface LessonChoice {
  /** `null` = não há aula no dia; ela será criada ao gravar. */
  id: string | null;
  sequence: number;
  topic: string | null;
  roster: RosterWithAttendance[];
}

interface PlannedAbsence {
  studentId: string;
  fullName: string;
  status: Exclude<AttendanceStatus, 'present'>;
}

interface RecordAbsencesDraft {
  assignment?: AssignmentRef;
  date?: string;
  lesson?: LessonChoice;
  absences?: PlannedAbsence[];
}

const draftOf = (draft: Draft) => draft as RecordAbsencesDraft;
const MAX_DAYS_PAST = 400;

const lessonLabel = (sequence: number, topic: string | null) => `${ordinal(sequence)} aula${topic ? ` · ${topic}` : ''}`;

/** Situação de cada aluno depois da chamada. */
function plannedStatus(roster: RosterWithAttendance[], absences: PlannedAbsence[]) {
  const byId = new Map(absences.map((a) => [a.studentId, a.status]));
  return roster.map((s) => ({ ...s, next: (byId.get(s.id) ?? 'present') as AttendanceStatus }));
}

/** Dias recentes com aula dessa turma/disciplina (atalhos da pergunta da data). */
async function recentLessonDates(db: Parameters<typeof lessonsOn>[0], assignmentId: string, today: string): Promise<string[]> {
  const rows = await queryRows<{ d: string }>(db, sql`
    select distinct lesson_date::text as d
      from public.lessons
     where teaching_assignment_id = ${assignmentId} and lesson_date <= ${today}::date and status <> 'cancelled'
     order by d desc
     limit 4
  `);
  return rows.map((r) => r.d);
}

export const recordAbsencesCommand: CommandDefinition = {
  name: 'cadastrar-falta',
  intro: 'Vamos fazer a chamada. Digite `/cancelar` a qualquer momento para desistir.',
  again: 'Vamos fazer **outra chamada**.',
  fields: [
    assignmentField('é a chamada'),
    {
      key: 'date',
      question: () => 'De qual **dia** é a chamada?',
      options: async (draft, ctx) => {
        const today = todayIso(ctx.now);
        const a = draftOf(draft).assignment;
        const recent = a ? await recentLessonDates(ctx.db, a.id, today) : [];
        const dates = [...new Set([today, ...recent])].slice(0, 5);
        return dates.map((d) => ({
          value: formatDateBr(d, false),
          label: d === today ? `Hoje · ${formatDateBr(d, false)}` : formatDateBr(d),
        }));
      },
      placeholder: 'Ex.: hoje, ontem, segunda, 25/11',
      async parse(raw, _draft, ctx) {
        const today = todayIso(ctx.now);
        const text = raw.replace(/^Hoje · /i, '').replace(/\s*\(.*\)$/, '');
        const date = parseDate(text, today);
        if (!date) return { ok: false, error: 'Não entendi a data. Use, por exemplo, `hoje`, `ontem`, `segunda` ou `25/11/2026`.' };
        if (date > today) return { ok: false, error: `A chamada de ${formatDateBr(date)} só pode ser feita a partir desse dia.` };
        if (date < addDays(today, -MAX_DAYS_PAST)) return { ok: false, error: `A data ${formatDateBr(date)} está muito longe de hoje. Confira o ano.` };
        return { ok: true, value: date };
      },
    },
    {
      key: 'lesson',
      question: () => 'Nesse dia há mais de uma aula. De **qual aula** é a chamada?',
      options: async (draft, ctx) => {
        const { assignment: a, date } = draftOf(draft);
        if (!a || !date) return [];
        return (await lessonsOn(ctx.db, a.id, date)).map((l) => ({ value: lessonLabel(l.sequence, l.topic), label: lessonLabel(l.sequence, l.topic) }));
      },
      async autofill(draft, ctx) {
        const { assignment: a, date } = draftOf(draft);
        if (!a || !date) return null;
        const list = await lessonsOn(ctx.db, a.id, date);
        if (list.length === 0) {
          const value: LessonChoice = {
            id: null,
            sequence: await nextSequence(ctx.db, a.id, date),
            topic: null,
            roster: await rosterForLesson(ctx.db, a.classId, null),
          };
          return { value, note: `Não há aula registrada em ${formatDateBr(date)}: ela será registrada junto com a chamada.` };
        }
        if (list.length > 1) return null;
        const only = list[0]!;
        const value: LessonChoice = { ...only, roster: await rosterForLesson(ctx.db, a.classId, only.id) };
        return { value, note: `Aula de ${formatDateBr(date)}${only.topic ? ` · ${only.topic}` : ''}.` };
      },
      async parse(raw, draft, ctx) {
        const { assignment: a, date } = draftOf(draft);
        if (!a || !date) return { ok: false, error: 'Informe a turma e a data antes.' };
        const list = await lessonsOn(ctx.db, a.id, date);
        const option = matchOption(raw, list.map((l) => ({ value: l.id, label: lessonLabel(l.sequence, l.topic) })), {
          ...Object.fromEntries(list.map((l) => [`${l.sequence}a`, l.id])),
          ...Object.fromEntries(list.map((l) => [`${l.sequence}a aula`, l.id])),
        });
        const found = option && list.find((l) => l.id === option.value);
        if (!found) return { ok: false, error: 'Não encontrei essa aula. Escolha uma da lista.' };
        return { ok: true, value: { ...found, roster: await rosterForLesson(ctx.db, a.classId, found.id) } satisfies LessonChoice };
      },
    },
    {
      key: 'absences',
      question(draft) {
        const roster = draftOf(draft).lesson?.roster ?? [];
        const rows = roster.map((s) => `| ${s.fullName} | ${s.registrationCode ?? '—'} | ${s.status ? ATTENDANCE_LABELS[s.status] : '_sem registro_'} |`);
        return [
          'Quem **faltou**? Envie **um aluno por linha** (nome, parte dele ou matrícula). Os demais ficam **presentes**.',
          '- `Pedro Henrique`\n- `Beatriz; justificada` _(falta justificada)_',
          'Se ninguém faltou, responda `ninguém`.',
          roster.length
            ? ['| Aluno | Matrícula | Situação atual |', '| --- | --- | --- |', ...rows].join('\n')
            : '_A turma não tem alunos ativos._',
        ].join('\n\n');
      },
      options: async () => [{ value: 'Ninguém faltou', label: 'Ninguém faltou' }],
      placeholder: 'Um aluno por linha · Nome (ou Nome; justificada)',
      async parse(raw, draft) {
        const lesson = draftOf(draft).lesson;
        if (!lesson) return { ok: false, error: 'Escolha a aula antes.' };
        if (lesson.roster.length === 0) return { ok: false, error: 'A turma não tem alunos ativos. Use `/cadastrar-alunos` primeiro.' };

        let planned: PlannedAbsence[] = [];
        if (!isNobody(raw)) {
          const parsed = parseAbsenceLines(raw, MAX_STUDENTS_PER_COMMAND);
          if (!parsed.ok) return { ok: false, error: `Corrija e envie de novo:\n\n${parsed.errors.map((e) => `- ${e}`).join('\n')}` };

          const errors: string[] = [];
          const seen = new Map<string, number>();
          for (const line of parsed.lines) {
            const match = matchRosterStudent(line.who, lesson.roster);
            if (!match.ok) {
              errors.push(`Linha ${line.line}: ${match.error}`);
              continue;
            }
            const first = seen.get(match.student.id);
            if (first !== undefined) {
              errors.push(`Linhas ${first} e ${line.line}: **${match.student.fullName}** aparece duas vezes.`);
              continue;
            }
            seen.set(match.student.id, line.line);
            planned.push({ studentId: match.student.id, fullName: match.student.fullName, status: line.justified ? 'justified' : 'absent' });
          }
          if (errors.length) return { ok: false, error: `Corrija e envie de novo:\n\n${errors.map((e) => `- ${e}`).join('\n')}` };
        }

        const changes = plannedStatus(lesson.roster, planned).filter((s) => s.status !== s.next);
        if (lesson.id && changes.length === 0) {
          return { ok: false, error: 'A chamada dessa aula já está exatamente assim. Nada a alterar.' };
        }
        planned = planned.sort((x, y) => x.fullName.localeCompare(y.fullName, 'pt-BR'));
        return { ok: true, value: planned };
      },
    },
  ],

  async confirmation(draft) {
    const { assignment: a, date, lesson, absences = [] } = draftOf(draft);
    const roster = lesson?.roster ?? [];
    const result = plannedStatus(roster, absences);
    const absentRows = result
      .filter((s) => s.next !== 'present')
      .map((s) => `| ${s.fullName} | ${s.status ? ATTENDANCE_LABELS[s.status] : '—'} | **${ATTENDANCE_LABELS[s.next]}** |`);
    const backToPresent = result.filter((s) => s.next === 'present' && s.status && s.status !== 'present');
    const presentCount = result.filter((s) => s.next === 'present').length;
    const absentCount = result.filter((s) => s.next === 'absent').length;
    const justifiedCount = result.filter((s) => s.next === 'justified').length;
    const counts =
      [
        absentCount ? plural(absentCount, 'falta', 'faltas') : null,
        justifiedCount ? plural(justifiedCount, 'falta justificada', 'faltas justificadas') : null,
      ]
        .filter(Boolean)
        .join(' e ') || 'sem faltas';

    const details = [
      `**${a?.className}** · ${a?.subjectName} · ${date ? formatDateBr(date) : ''} · ${lesson ? lessonLabel(lesson.sequence, lesson.topic) : ''}${lesson && !lesson.id ? ' _(nova)_' : ''}`,
      absentRows.length
        ? ['| Aluno | Antes | Agora |', '| --- | --- | --- |', ...absentRows].join('\n')
        : 'Ninguém faltou.',
      backToPresent.length ? `⚠️ Passam a ficar **presentes** (estavam com falta): ${backToPresent.map((s) => s.fullName).join(', ')}.` : null,
      `${plural(presentCount, 'aluno presente', 'alunos presentes')} · ${counts}.`,
    ]
      .filter(Boolean)
      .join('\n\n');
    const summary = `Chamada de ${a?.className} · ${a?.subjectName} · ${date ? formatDateBr(date, false) : ''}: ${counts}`;
    return { details, summary };
  },

  async execute(draft, ctx) {
    const { assignment: a, date, lesson, absences = [] } = draftOf(draft);
    const input = recordAbsencesCommandSchema.parse({
      teachingAssignmentId: a?.id,
      lessonDate: date,
      lessonId: lesson?.id ?? null,
      absences: absences.map((x) => ({ studentId: x.studentId, status: x.status })),
    });

    const written = await withTx(ctx.db, { actorId: ctx.actorId, source: 'chat' }, async (tx) => {
      const [assignment] = await tx
        .select({ classId: teachingAssignments.classId })
        .from(teachingAssignments)
        .where(and(eq(teachingAssignments.id, input.teachingAssignmentId), eq(teachingAssignments.teacherId, ctx.actorId)))
        .limit(1);
      if (!assignment) throw new CommandFieldError('assignment', 'Essa turma/disciplina não está mais disponível para você. Escolha outra.');

      // Aula: a escolhida (revalidada) ou uma nova, registrada como dada.
      let lessonId = input.lessonId;
      let created = false;
      if (lessonId) {
        const [current] = await tx
          .select({ status: lessons.status })
          .from(lessons)
          .where(
            and(
              eq(lessons.id, lessonId),
              eq(lessons.teachingAssignmentId, input.teachingAssignmentId),
              eq(lessons.lessonDate, input.lessonDate),
            ),
          )
          .limit(1);
        if (!current || current.status === 'cancelled') {
          throw new CommandFieldError('date', 'Essa aula não está mais disponível. Informe a data de novo.');
        }
        if (current.status === 'scheduled') await tx.update(lessons).set({ status: 'taught' }).where(eq(lessons.id, lessonId));
      } else {
        const sequence = await nextSequence(tx, input.teachingAssignmentId, input.lessonDate);
        const [inserted] = await tx
          .insert(lessons)
          .values({ teachingAssignmentId: input.teachingAssignmentId, lessonDate: input.lessonDate, sequence, status: 'taught' })
          .returning({ id: lessons.id });
        lessonId = inserted!.id;
        created = true;
      }

      // Chamada completa: quem foi listado com falta, os demais ativos presentes.
      const roster = await rosterForLesson(tx, assignment.classId, lessonId);
      const activeIds = new Set(roster.map((s) => s.id));
      const gone = absences.filter((x) => !activeIds.has(x.studentId));
      if (gone.length) {
        throw new CommandFieldError('absences', `${gone.map((g) => g.fullName).join(', ')} não está mais na turma. Envie a lista de novo.`);
      }
      const byId = new Map(input.absences.map((x) => [x.studentId, x.status]));
      const rows = roster.map((s) => ({
        lessonId: lessonId!,
        studentId: s.id,
        status: (byId.get(s.id) ?? 'present') as AttendanceStatus,
        recordedBy: ctx.actorId,
      }));
      const changed = rows.length
        ? await tx
            .insert(attendances)
            .values(rows)
            .onConflictDoUpdate({
              target: [attendances.lessonId, attendances.studentId],
              set: { status: sql`excluded.status`, recordedBy: sql`excluded.recorded_by` },
              setWhere: sql`${attendances.status} is distinct from excluded.status`,
            })
            .returning({ id: attendances.id })
        : [];

      return { lessonId, created, changed: changed.length, students: rows.length };
    });

    const absent = absences.filter((x) => x.status === 'absent').length;
    const justified = absences.length - absent;
    const counts = [
      absent ? plural(absent, 'falta', 'faltas') : null,
      justified ? plural(justified, 'falta justificada', 'faltas justificadas') : null,
    ].filter(Boolean);

    return {
      reply: [
        `Pronto! Chamada do **${a?.className}** (${a?.subjectName}) em ${date ? formatDateBr(date) : ''} registrada: ${counts.length ? counts.join(' e ') : 'ninguém faltou'}; ${plural(written.students - absences.length, 'aluno presente', 'alunos presentes')}.`,
        written.created ? 'A aula desse dia também foi registrada.' : null,
      ]
        .filter(Boolean)
        .join('\n\n'),
      tools: [
        ...(written.created ? [{ name: 'cadastrar_aula', label: 'Registrou a aula', summary: `${a?.className} · ${date ? formatDateBr(date, false) : ''}` }] : []),
        { name: 'registrar_chamada', label: 'Registrou a chamada', summary: counts.length ? counts.join(' · ') : 'sem faltas' },
      ],
      suggestions: ['/cadastrar-aula'],
      result: written,
    };
  },
};
