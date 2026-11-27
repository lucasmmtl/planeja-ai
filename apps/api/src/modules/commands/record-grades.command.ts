import { MAX_STUDENTS_PER_COMMAND, recordGradesCommandSchema } from '@planejai/shared';
import { sql } from 'drizzle-orm';
import { getPgError, PG_ERROR } from '../../db/pg-errors';
import { queryRows } from '../../db/query';
import { grades } from '../../db/schema';
import { withTx } from '../../db/transaction';
import { CommandFieldError, type CommandContext, type CommandDefinition, type Draft } from './engine';
import { formatScore, matchOption, matchRosterStudent, parseGradeLines } from './parsers';
import { teacherClasses, type ClassRef } from './queries';

/**
 * `/lancar-nota`: lança ou corrige notas de uma avaliação do professor,
 * para um ou vários alunos da turma. Alterar nota já lançada fica destacado
 * na confirmação e a auditoria guarda o valor antigo (trigger em `grades`).
 */

interface RosterEntry {
  id: string;
  fullName: string;
  registrationCode: string | null;
  /** Nota atual nesta avaliação (`null` = sem nota). */
  score: number | null;
}

interface AssessmentRef {
  id: string;
  title: string;
  termName: string;
  maxScore: number;
  label: string;
  /** Alunos ativos da turma no momento da escolha, com a nota atual. */
  roster: RosterEntry[];
}

interface PlannedGrade {
  studentId: string;
  fullName: string;
  score: number;
  previous: number | null;
}

interface RecordGradesDraft {
  class?: ClassRef;
  assessment?: AssessmentRef;
  grades?: PlannedGrade[];
}

const draftOf = (draft: Draft) => draft as RecordGradesDraft;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

interface AssessmentRow extends Record<string, unknown> {
  id: string;
  title: string;
  max_score: number;
  term_name: string;
  assessment_date: string | null;
  assessment_time: string | null;
  pending: number;
}

/** "25/11 às 08:00" (data curta e horário, quando houver). */
function shortWhen(date: string | null, time: string | null): string | null {
  if (!date) return null;
  const [, m, d] = date.split('-');
  return `${d}/${m}${time ? ` às ${time}` : ''}`;
}

/** Avaliações do professor na turma, com quantos alunos ainda estão sem nota. */
async function teacherAssessments(ctx: CommandContext, classId: string): Promise<Omit<AssessmentRef, 'roster'>[]> {
  const rows = await queryRows<AssessmentRow>(ctx.db, sql`
    select a.id, a.title, a.max_score::float8 as max_score, t.name as term_name,
           a.assessment_date::text, to_char(a.assessment_time, 'HH24:MI') as assessment_time,
           (select count(*)::int
              from public.enrollments e
              join public.students s on s.id = e.student_id and s.deleted_at is null
             where e.class_id = ta.class_id and e.status = 'active'
               and not exists (select 1 from public.grades g
                                where g.assessment_id = a.id and g.student_id = e.student_id)) as pending
      from public.assessments a
      join public.teaching_assignments ta on ta.id = a.teaching_assignment_id
      join public.academic_terms t on t.id = a.term_id
     where ta.teacher_id = ${ctx.actorId} and ta.class_id = ${classId}
     order by a.assessment_date desc nulls last, a.assessment_time desc nulls last, a.title
  `);
  return rows.map((r) => {
    const when = shortWhen(r.assessment_date, r.assessment_time);
    return {
      id: r.id,
      title: r.title,
      termName: r.term_name,
      maxScore: Number(r.max_score),
      label: `${r.title}${when ? ` · ${when}` : ''} · ${r.term_name}${r.pending ? ` · ${r.pending} sem nota` : ''}`,
    };
  });
}

interface RosterRow extends Record<string, unknown> {
  id: string;
  full_name: string;
  registration_code: string | null;
  score: number | null;
}

async function roster(ctx: CommandContext, classId: string, assessmentId: string): Promise<RosterEntry[]> {
  const rows = await queryRows<RosterRow>(ctx.db, sql`
    select s.id, s.full_name, s.registration_code, g.score::float8 as score
      from public.enrollments e
      join public.students s on s.id = e.student_id and s.deleted_at is null
      left join public.grades g on g.assessment_id = ${assessmentId} and g.student_id = s.id
     where e.class_id = ${classId} and e.status = 'active'
     order by s.full_name
  `);
  return rows.map((r) => ({
    id: r.id,
    fullName: r.full_name,
    registrationCode: r.registration_code,
    score: r.score === null ? null : Number(r.score),
  }));
}

/** Turmas do professor que têm ao menos uma avaliação dele. */
async function classesWithAssessments(ctx: CommandContext): Promise<ClassRef[]> {
  const rows = await queryRows<{ class_id: string }>(ctx.db, sql`
    select distinct ta.class_id
      from public.assessments a
      join public.teaching_assignments ta on ta.id = a.teaching_assignment_id
     where ta.teacher_id = ${ctx.actorId}
  `);
  const ids = new Set(rows.map((r) => r.class_id));
  return (await teacherClasses(ctx)).filter((c) => ids.has(c.id));
}

const NO_ASSESSMENTS =
  'Você ainda não tem avaliações cadastradas nas suas turmas, então não há onde lançar notas. Cadastre a avaliação primeiro com `/cadastrar-avaliacao` (turma, data e horário).';

export const recordGradesCommand: CommandDefinition = {
  name: 'lancar-nota',
  intro: 'Vamos lançar notas. Digite `/cancelar` a qualquer momento para desistir.',
  again: 'Vamos lançar **mais notas**.',
  fields: [
    {
      key: 'class',
      question: () => 'Em qual **turma**?',
      options: async (_d, ctx) => (await classesWithAssessments(ctx)).map((c) => ({ value: c.label, label: c.label })),
      async autofill(_d, ctx) {
        const list = await classesWithAssessments(ctx);
        if (list.length === 0) return { abort: NO_ASSESSMENTS, suggestions: ['/cadastrar-avaliacao'] };
        return list.length === 1 ? { value: list[0], note: `Turma: **${list[0]!.label}**.` } : null;
      },
      async parse(raw, _d, ctx) {
        const list = await classesWithAssessments(ctx);
        const option = matchOption(raw, list.map((c) => ({ value: c.id, label: c.label })));
        const cls = option && list.find((c) => c.id === option.value);
        return cls
          ? { ok: true, value: cls }
          : { ok: false, error: 'Não encontrei essa turma entre as suas que têm avaliações. Escolha uma da lista.' };
      },
    },
    {
      key: 'assessment',
      question: () => 'Em qual **avaliação**?',
      options: async (draft, ctx) => {
        const cls = draftOf(draft).class;
        return cls ? (await teacherAssessments(ctx, cls.id)).map((a) => ({ value: a.label, label: a.label })) : [];
      },
      async autofill(draft, ctx) {
        const cls = draftOf(draft).class;
        if (!cls) return null;
        const list = await teacherAssessments(ctx, cls.id);
        if (list.length === 0) return { abort: NO_ASSESSMENTS, suggestions: ['/cadastrar-avaliacao'] };
        if (list.length > 1) return null;
        const only = list[0]!;
        return { value: { ...only, roster: await roster(ctx, cls.id, only.id) }, note: `Avaliação: **${only.title}** (${only.termName}).` };
      },
      async parse(raw, draft, ctx) {
        const cls = draftOf(draft).class;
        if (!cls) return { ok: false, error: 'Escolha a turma antes da avaliação.' };
        const list = await teacherAssessments(ctx, cls.id);
        // Compara também só pelo título: o rótulo muda quando o número de pendências muda.
        const option =
          matchOption(raw, list.map((a) => ({ value: a.id, label: a.label }))) ??
          matchOption(raw.split(' · ')[0] ?? raw, list.map((a) => ({ value: a.id, label: a.title })));
        const found = option && list.find((a) => a.id === option.value);
        if (!found) return { ok: false, error: 'Não encontrei essa avaliação na turma. Escolha uma da lista.' };
        return { ok: true, value: { ...found, roster: await roster(ctx, cls.id, found.id) } };
      },
    },
    {
      key: 'grades',
      question(draft) {
        const a = draftOf(draft).assessment;
        const list = a?.roster ?? [];
        const rows = list.map((s) => `| ${s.fullName} | ${s.score === null ? '_sem nota_' : formatScore(s.score)} |`);
        return [
          `Envie as notas, **um aluno por linha**, com a nota no fim (nota máxima: **${formatScore(a?.maxScore ?? 10)}**). Pode usar o nome, parte dele ou a matrícula:`,
          '- `Pedro Henrique; 7,5`\n- `Beatriz 8`',
          list.length ? ['| Aluno | Nota atual |', '| --- | --- |', ...rows].join('\n') : '_A turma não tem alunos ativos._',
        ].join('\n\n');
      },
      placeholder: 'Um aluno por linha · Nome; nota',
      async parse(raw, draft) {
        const a = draftOf(draft).assessment;
        if (!a) return { ok: false, error: 'Escolha a avaliação antes das notas.' };
        if (a.roster.length === 0) return { ok: false, error: 'A turma não tem alunos ativos. Use `/cadastrar-alunos` primeiro.' };

        const parsed = parseGradeLines(raw, MAX_STUDENTS_PER_COMMAND);
        if (!parsed.ok) return { ok: false, error: `Corrija e envie de novo:\n\n${parsed.errors.map((e) => `- ${e}`).join('\n')}` };

        const errors: string[] = [];
        const planned: PlannedGrade[] = [];
        const seen = new Map<string, number>();
        for (const line of parsed.lines) {
          const match = matchRosterStudent(line.who, a.roster);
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
          if (line.score > a.maxScore) {
            errors.push(`Linha ${line.line}: ${formatScore(line.score)} passa da nota máxima (${formatScore(a.maxScore)}).`);
            continue;
          }
          planned.push({ studentId: match.student.id, fullName: match.student.fullName, score: line.score, previous: match.student.score });
        }

        if (errors.length) return { ok: false, error: `Corrija e envie de novo:\n\n${errors.map((e) => `- ${e}`).join('\n')}` };
        if (planned.every((p) => p.previous === p.score)) {
          return { ok: false, error: 'Essas notas já estão lançadas com os mesmos valores. Nada a alterar.' };
        }
        return { ok: true, value: planned };
      },
    },
  ],

  async confirmation(draft) {
    const { class: cls, assessment: a, grades: list = [] } = draftOf(draft);
    const status = (g: PlannedGrade) =>
      g.previous === null ? 'Nova' : g.previous === g.score ? 'Sem mudança' : '⚠️ Corrige nota lançada';
    const rows = list.map(
      (g) => `| ${g.fullName} | ${g.previous === null ? '—' : formatScore(g.previous)} | **${formatScore(g.score)}** | ${status(g)} |`,
    );
    const listed = new Set(list.map((g) => g.studentId));
    const missing = (a?.roster ?? []).filter((s) => s.score === null && !listed.has(s.id));
    const changes = list.filter((g) => g.previous !== null && g.previous !== g.score).length;
    const toWrite = list.filter((g) => g.previous !== g.score).length;

    const details = [
      `**${a?.title}** · ${cls?.name} · ${a?.termName} · nota máxima ${formatScore(a?.maxScore ?? 10)}`,
      ['| Aluno | Antes | Nova | Situação |', '| --- | --- | --- | --- |', ...rows].join('\n'),
      changes ? `⚠️ ${plural(changes, 'nota já lançada será alterada', 'notas já lançadas serão alteradas')}. O valor anterior fica registrado na auditoria.` : null,
      missing.length ? `Continuam sem nota: ${missing.map((s) => s.fullName).join(', ')}.` : null,
    ]
      .filter(Boolean)
      .join('\n\n');
    const summary = `Lançar ${plural(toWrite, 'nota', 'notas')} em ${a?.title} (${cls?.name})${changes ? ` · ${plural(changes, 'correção', 'correções')}` : ''}`;
    return { details, summary };
  },

  async execute(draft, ctx) {
    const { class: cls, assessment: a, grades: list = [] } = draftOf(draft);
    const toWrite = list.filter((g) => g.previous !== g.score);
    const input = recordGradesCommandSchema.parse({
      assessmentId: a?.id,
      grades: toWrite.map((g) => ({ studentId: g.studentId, score: g.score })),
    });

    try {
      const written = await withTx(ctx.db, { actorId: ctx.actorId, source: 'chat' }, async (tx) => {
        // Revalida: a avaliação continua sendo do professor e os alunos continuam na turma.
        const [owner] = await queryRows<{ class_id: string }>(tx, sql`
          select ta.class_id
            from public.assessments a
            join public.teaching_assignments ta on ta.id = a.teaching_assignment_id
            join public.classes c on c.id = ta.class_id and c.deleted_at is null
           where a.id = ${input.assessmentId} and ta.teacher_id = ${ctx.actorId}
        `);
        if (!owner) throw new CommandFieldError('assessment', 'Essa avaliação não está mais disponível para você. Escolha outra.');

        const active = await queryRows<{ student_id: string }>(tx, sql`
          select e.student_id from public.enrollments e
           where e.class_id = ${owner.class_id} and e.status = 'active'
        `);
        const activeIds = new Set(active.map((r) => r.student_id));
        const gone = toWrite.filter((g) => !activeIds.has(g.studentId));
        if (gone.length) {
          throw new CommandFieldError('grades', `${gone.map((g) => g.fullName).join(', ')} não está mais na turma. Envie as notas de novo.`);
        }

        const rows = await tx
          .insert(grades)
          .values(input.grades.map((g) => ({ assessmentId: input.assessmentId, studentId: g.studentId, score: String(g.score), recordedBy: ctx.actorId })))
          .onConflictDoUpdate({
            target: [grades.assessmentId, grades.studentId],
            set: { score: sql`excluded.score`, recordedBy: sql`excluded.recorded_by` },
            setWhere: sql`${grades.score} is distinct from excluded.score`,
          })
          .returning({ id: grades.id });
        return rows.length;
      });

      const created = toWrite.filter((g) => g.previous === null).length;
      const corrected = toWrite.length - created;
      const listed = new Set(list.map((g) => g.studentId));
      const missing = (a?.roster ?? []).filter((s) => s.score === null && !listed.has(s.id));
      return {
        reply: [
          `Pronto! ${plural(written, 'nota lançada', 'notas lançadas')} em **${a?.title}** (${cls?.name})${corrected ? `: ${plural(created, 'nova', 'novas')} e ${plural(corrected, 'corrigida', 'corrigidas')}` : ''}.`,
          missing.length ? `Ainda sem nota: ${missing.map((s) => s.fullName).join(', ')}.` : 'Todos os alunos da turma têm nota nessa avaliação.',
        ].join('\n\n'),
        tools: [{ name: 'lancar_notas', label: 'Lançou notas', summary: `${plural(written, 'nota', 'notas')} · ${a?.title}` }],
        result: { assessmentId: input.assessmentId, written, created, corrected },
      };
    } catch (error) {
      const pg = getPgError(error);
      if (pg?.code === PG_ERROR.CHECK_VIOLATION && pg.constraint === 'grades_score_max_check') {
        throw new CommandFieldError('grades', 'A nota máxima da avaliação mudou e alguma nota passou do limite. Envie as notas de novo.');
      }
      throw error;
    }
  },
};
