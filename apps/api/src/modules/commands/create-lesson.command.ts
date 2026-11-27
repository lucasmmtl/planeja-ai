import { createLessonCommandSchema } from '@planejai/shared';
import { and, eq } from 'drizzle-orm';
import { getPgError, PG_ERROR } from '../../db/pg-errors';
import { lessons, teachingAssignments } from '../../db/schema';
import { withTx } from '../../db/transaction';
import { CommandFieldError, type CommandContext, type CommandDefinition, type Draft } from './engine';
import { lessonsOn, markMissingAsPresent, nextSequence, ordinal, plural, rosterForLesson } from './lessons';
import { addDays, cleanText, formatDateBr, matchOption, parseDate, todayIso } from './parsers';
import { noClassesMessage, teacherAssignments, type AssignmentRef } from './queries';

/**
 * `/cadastrar-aula`: registra uma aula de uma turma/disciplina do professor.
 * Data até hoje = aula dada (todos os alunos ativos ficam presentes; as faltas
 * vêm depois, com `/cadastrar-falta`). Data futura = aula prevista, sem chamada.
 */

interface LessonDateValue {
  date: string;
  /** Aulas que já existem nesse dia (a nova será a seguinte). */
  existing: number;
}

interface CreateLessonDraft {
  assignment?: AssignmentRef;
  date?: LessonDateValue;
  topic?: string | null;
}

const draftOf = (draft: Draft) => draft as CreateLessonDraft;

/** Quão longe a data pode estar de hoje (evita "25/11/2062" por engano). */
const MAX_DAYS_PAST = 400;
const MAX_DAYS_FUTURE = 180;

export const assignmentField = (purpose: string) => ({
  key: 'assignment',
  question: () => `Em qual **turma e disciplina** ${purpose}?`,
  options: async (_d: Draft, ctx: CommandContext) => (await teacherAssignments(ctx)).map((a) => ({ value: a.label, label: a.label })),
  async autofill(_d: Draft, ctx: CommandContext) {
    const list = await teacherAssignments(ctx);
    if (list.length === 0) return { abort: noClassesMessage(ctx), suggestions: ['/cadastrar-turma'] };
    return list.length === 1 ? { value: list[0], note: `Turma: **${list[0]!.label}**.` } : null;
  },
  async parse(raw: string, _d: Draft, ctx: CommandContext) {
    const list = await teacherAssignments(ctx);
    const option = matchOption(raw, list.map((a) => ({ value: a.id, label: a.label })));
    const found = option && list.find((a) => a.id === option.value);
    return found
      ? { ok: true as const, value: found }
      : { ok: false as const, error: 'Não encontrei essa turma/disciplina entre as suas. Escolha uma da lista.' };
  },
});

export const createLessonCommand: CommandDefinition = {
  name: 'cadastrar-aula',
  intro: 'Vamos registrar uma aula. Digite `/cancelar` a qualquer momento para desistir.',
  again: 'Vamos registrar **outra aula**.',
  fields: [
    assignmentField('foi a aula'),
    {
      key: 'date',
      question: () => 'Qual a **data** da aula?',
      options: async (_d, ctx) => {
        const today = todayIso(ctx.now);
        return [
          { value: 'hoje', label: `Hoje · ${formatDateBr(today, false)}` },
          { value: 'ontem', label: `Ontem · ${formatDateBr(addDays(today, -1), false)}` },
        ];
      },
      placeholder: 'Ex.: hoje, ontem, segunda, 25/11',
      async parse(raw, draft, ctx) {
        const today = todayIso(ctx.now);
        const date = parseDate(raw.split(' · ')[0] ?? raw, today);
        if (!date) return { ok: false, error: 'Não entendi a data. Use, por exemplo, `hoje`, `ontem`, `segunda` ou `25/11/2026`.' };
        if (date < addDays(today, -MAX_DAYS_PAST) || date > addDays(today, MAX_DAYS_FUTURE)) {
          return { ok: false, error: `A data ${formatDateBr(date)} está muito longe de hoje. Confira o dia, o mês e o ano.` };
        }
        const assignment = draftOf(draft).assignment;
        const existing = assignment ? (await lessonsOn(ctx.db, assignment.id, date)).length : 0;
        const value: LessonDateValue = { date, existing };
        const future = date > today;
        const notes = [
          future ? `A data ${formatDateBr(date)} ainda não chegou: a aula fica como **prevista** (sem chamada).` : null,
          existing ? `Já há ${plural(existing, 'aula', 'aulas')} nesse dia nessa turma: esta será a **${ordinal(existing + 1)} aula** do dia.` : null,
        ].filter(Boolean);
        return { ok: true, value, ...(notes.length ? { note: notes.join(' ') } : {}) };
      },
    },
    {
      key: 'topic',
      optional: true,
      question: () => 'Qual foi o **conteúdo** da aula? (opcional)',
      placeholder: 'Ex.: Frações equivalentes',
      async parse(raw) {
        const topic = cleanText(raw);
        return topic.length > 0 && topic.length <= 500
          ? { ok: true, value: topic }
          : { ok: false, error: 'Descreva o conteúdo em até 500 caracteres.' };
      },
    },
  ],

  async confirmation(draft, ctx) {
    const { assignment: a, date: d, topic } = draftOf(draft);
    const future = d ? d.date > todayIso(ctx.now) : false;
    const students = a && !future ? (await rosterForLesson(ctx.db, a.classId, null)).length : 0;
    const details = [
      [
        '| Campo | Valor |',
        '| --- | --- |',
        `| Turma | ${a?.className ?? '—'} (${a?.schoolYear ?? '—'}) |`,
        `| Disciplina | ${a?.subjectName ?? '—'} |`,
        `| Data | ${d ? formatDateBr(d.date) : '—'}${d?.existing ? ` · ${ordinal(d.existing + 1)} aula do dia` : ''} |`,
        `| Conteúdo | ${topic ?? '—'} |`,
        `| Situação | ${future ? 'Prevista' : 'Dada'} |`,
      ].join('\n'),
      future
        ? 'Aula prevista: a chamada poderá ser feita no dia, com `/cadastrar-falta`.'
        : students
          ? `Os ${plural(students, 'aluno ativo', 'alunos ativos')} da turma ficam **presentes**. Depois, registre as faltas com \`/cadastrar-falta\`.`
          : 'A turma ainda não tem alunos ativos: a aula fica registrada sem chamada.',
    ].join('\n\n');
    const summary = `Aula de ${a?.subjectName} · ${a?.className} · ${d ? formatDateBr(d.date, false) : ''}${future ? ' (prevista)' : ''}`;
    return { details, summary };
  },

  async execute(draft, ctx) {
    const { assignment: a, date: d, topic } = draftOf(draft);
    const input = createLessonCommandSchema.parse({ teachingAssignmentId: a?.id, lessonDate: d?.date, topic: topic ?? null });
    const future = input.lessonDate > todayIso(ctx.now);

    try {
      const result = await withTx(ctx.db, { actorId: ctx.actorId, source: 'chat' }, async (tx) => {
        // Revalida: a turma/disciplina continua sendo do professor.
        const [assignment] = await tx
          .select({ classId: teachingAssignments.classId })
          .from(teachingAssignments)
          .where(and(eq(teachingAssignments.id, input.teachingAssignmentId), eq(teachingAssignments.teacherId, ctx.actorId)))
          .limit(1);
        if (!assignment) throw new CommandFieldError('assignment', 'Essa turma/disciplina não está mais disponível para você. Escolha outra.');

        const sequence = await nextSequence(tx, input.teachingAssignmentId, input.lessonDate);
        if (sequence > 20) throw new CommandFieldError('date', 'Esse dia já tem 20 aulas registradas nessa turma. Confira a data.');

        const [lesson] = await tx
          .insert(lessons)
          .values({
            teachingAssignmentId: input.teachingAssignmentId,
            lessonDate: input.lessonDate,
            sequence,
            topic: input.topic,
            status: future ? 'scheduled' : 'taught',
          })
          .returning({ id: lessons.id });

        const present = future ? 0 : await markMissingAsPresent(tx, lesson!.id, assignment.classId, ctx.actorId);
        return { lessonId: lesson!.id, sequence, present };
      });

      const when = formatDateBr(input.lessonDate);
      const reply = future
        ? `Pronto! A aula de **${a?.subjectName}** no **${a?.className}** ficou prevista para ${when}.`
        : [
            `Pronto! A aula de **${a?.subjectName}** no **${a?.className}** em ${when}${result.sequence > 1 ? ` (${ordinal(result.sequence)} do dia)` : ''} foi registrada.`,
            result.present
              ? `${plural(result.present, 'aluno ficou presente', 'alunos ficaram presentes')}. Alguém faltou? Use \`/cadastrar-falta\`.`
              : 'A turma ainda não tem alunos ativos, então não houve chamada.',
          ].join('\n\n');

      return {
        reply,
        tools: [
          { name: 'cadastrar_aula', label: 'Registrou a aula', summary: `${a?.className} · ${a?.subjectName} · ${formatDateBr(input.lessonDate, false)}` },
          ...(result.present ? [{ name: 'registrar_presenca', label: 'Marcou presença', summary: plural(result.present, 'aluno', 'alunos') }] : []),
        ],
        suggestions: future ? ['/cadastrar-aula'] : ['/cadastrar-falta', '/cadastrar-aula'],
        result,
      };
    } catch (error) {
      const pg = getPgError(error);
      if (pg?.code === PG_ERROR.UNIQUE_VIOLATION && pg.constraint === 'lessons_assignment_date_sequence_unique') {
        throw new CommandFieldError('date', 'Outra aula foi registrada nesse mesmo dia agora há pouco. Informe a data de novo.');
      }
      throw error;
    }
  },
};
