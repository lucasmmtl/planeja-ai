import { createAssessmentCommandSchema, type AssessmentType } from '@planejai/shared';
import { and, eq, sql } from 'drizzle-orm';
import { queryRows } from '../../db/query';
import { assessments, classes, teachingAssignments } from '../../db/schema';
import { withTx } from '../../db/transaction';
import { assignmentField } from './create-lesson.command';
import { CommandFieldError, type CommandContext, type CommandDefinition, type Draft } from './engine';
import { addDays, cleanText, formatDateBr, formatScore, matchOption, normalize, parseDate, parseScore, parseTime, todayIso } from './parsers';
import type { AssignmentRef } from './queries';
import { ensureTerm, schoolTerms, type TermRef } from './terms';

/**
 * `/cadastrar-avaliacao`: registra uma avaliação (prova, trabalho…) de uma
 * turma/disciplina do professor, com data e horário opcional. O bimestre é
 * deduzido pela data. Depois, as notas são lançadas com `/lancar-nota`.
 */

interface CreateAssessmentDraft {
  assignment?: AssignmentRef;
  title?: { title: string; type: AssessmentType };
  date?: string;
  time?: string | null;
  term?: TermRef & { defaults: boolean };
  maxScore?: number | null;
  weight?: number | null;
}

const draftOf = (draft: Draft) => draft as CreateAssessmentDraft;

const TYPE_LABELS: Record<AssessmentType, string> = {
  exam: 'Prova',
  quiz: 'Teste/simulado',
  assignment: 'Trabalho',
  project: 'Projeto',
  participation: 'Participação',
  other: 'Outra',
};

/** Tipo pela palavra do nome ("Prova 1" → prova; "Trabalho em grupo" → trabalho). */
export function inferAssessmentType(title: string): AssessmentType {
  const t = normalize(title);
  if (/\b(prova|avaliacao|exame|recuperacao)\b/.test(t)) return 'exam';
  if (/\b(teste|simulado|quiz|questionario)\b/.test(t)) return 'quiz';
  if (/\b(trabalho|atividade|lista|exercicio|redacao|tarefa|seminario)\b/.test(t)) return 'assignment';
  if (/\b(projeto|feira)\b/.test(t)) return 'project';
  if (/\b(participacao|comportamento|caderno)\b/.test(t)) return 'participation';
  return 'other';
}

/** Já existe avaliação com esse nome (sem acento/caixa) nessa turma/disciplina? */
async function titleTaken(ctx: CommandContext, assignmentId: string, title: string): Promise<boolean> {
  const rows = await queryRows<{ id: string }>(ctx.db, sql`
    select id from public.assessments
     where teaching_assignment_id = ${assignmentId}
       and public.normalize_text(title) = public.normalize_text(${title})
     limit 1
  `);
  return rows.length > 0;
}

const MAX_DAYS_PAST = 400;
const MAX_DAYS_FUTURE = 365;

const when = (date?: string, time?: string | null) => (date ? `${formatDateBr(date)}${time ? ` às ${time}` : ''}` : '—');

export const createAssessmentCommand: CommandDefinition = {
  name: 'cadastrar-avaliacao',
  intro: 'Vamos cadastrar uma avaliação. Digite `/cancelar` a qualquer momento para desistir.',
  again: 'Vamos cadastrar **outra avaliação**.',
  fields: [
    assignmentField('é a avaliação'),
    {
      key: 'title',
      question: () => 'Qual o **nome** da avaliação? (ex.: Prova 1, Trabalho de frações)',
      placeholder: 'Ex.: Prova 1',
      async parse(raw, draft, ctx) {
        const title = cleanText(raw);
        if (title.length < 2 || title.length > 120) return { ok: false, error: 'O nome deve ter entre 2 e 120 caracteres.' };
        const a = draftOf(draft).assignment;
        if (a && (await titleTaken(ctx, a.id, title))) {
          return { ok: false, error: `Já existe a avaliação **${title}** no ${a.className} (${a.subjectName}). Use outro nome (ex.: ${title} - 2ª chamada).` };
        }
        return { ok: true, value: { title, type: inferAssessmentType(title) } };
      },
    },
    {
      key: 'date',
      question: () => 'Qual a **data** da avaliação?',
      options: async (_d, ctx) => {
        const today = todayIso(ctx.now);
        return [
          { value: 'hoje', label: `Hoje · ${formatDateBr(today, false)}` },
          { value: 'amanhã', label: `Amanhã · ${formatDateBr(addDays(today, 1), false)}` },
        ];
      },
      placeholder: 'Ex.: hoje, 02/12, sexta',
      async parse(raw, draft, ctx) {
        const today = todayIso(ctx.now);
        const date = parseDate(raw.split(' · ')[0] ?? raw, today);
        if (!date) return { ok: false, error: 'Não entendi a data. Use, por exemplo, `hoje`, `amanhã`, `sexta` ou `02/12/2026`.' };
        if (date < addDays(today, -MAX_DAYS_PAST) || date > addDays(today, MAX_DAYS_FUTURE)) {
          return { ok: false, error: `A data ${formatDateBr(date)} está muito longe de hoje. Confira o dia, o mês e o ano.` };
        }
        const a = draftOf(draft).assignment;
        if (a && Number(date.slice(0, 4)) !== a.schoolYear) {
          return { ok: false, error: `A turma ${a.className} é do ano letivo ${a.schoolYear}; informe uma data desse ano.` };
        }
        return { ok: true, value: date };
      },
    },
    {
      key: 'time',
      optional: true,
      question: () => 'Qual o **horário**? (opcional)',
      placeholder: 'Ex.: 8h, 10:30, 14h15',
      async parse(raw) {
        const time = parseTime(raw);
        return time ? { ok: true, value: time } : { ok: false, error: 'Não entendi o horário. Use, por exemplo, `8h`, `10:30` ou `14h15`.' };
      },
    },
    {
      key: 'term',
      question: () => 'Essa data não cai em nenhum bimestre cadastrado. Em **qual bimestre** fica a avaliação?',
      options: async (draft, ctx) => {
        const a = draftOf(draft).assignment;
        if (!a) return [];
        return (await schoolTerms(ctx.db, a.schoolId, a.schoolYear)).terms.map((t) => ({ value: t.name, label: t.name }));
      },
      async autofill(draft, ctx) {
        const { assignment: a, date } = draftOf(draft);
        if (!a || !date) return null;
        const { terms, defaults } = await schoolTerms(ctx.db, a.schoolId, a.schoolYear);
        const term = terms.find((t) => date >= t.startsOn && date <= t.endsOn);
        return term ? { value: { ...term, defaults }, note: `Bimestre: **${term.name}** (pela data).` } : null;
      },
      async parse(raw, draft, ctx) {
        const a = draftOf(draft).assignment;
        if (!a) return { ok: false, error: 'Escolha a turma antes.' };
        const { terms, defaults } = await schoolTerms(ctx.db, a.schoolId, a.schoolYear);
        const option = matchOption(raw, terms.map((t) => ({ value: String(t.ordinal), label: t.name })));
        const term = option && terms.find((t) => String(t.ordinal) === option.value);
        return term ? { ok: true, value: { ...term, defaults } } : { ok: false, error: 'Escolha um dos bimestres da lista.' };
      },
    },
    {
      key: 'maxScore',
      optional: true,
      question: () => 'Qual a **nota máxima**? (opcional, padrão 10)',
      options: async () => [
        { value: '10', label: '10' },
        { value: '100', label: '100' },
      ],
      placeholder: 'Ex.: 10',
      async parse(raw) {
        const value = parseScore(raw);
        return value !== null && value > 0 && value <= 1000
          ? { ok: true, value }
          : { ok: false, error: 'Informe um número maior que zero (ex.: 10, 5 ou 100).' };
      },
    },
    {
      key: 'weight',
      optional: true,
      question: () => 'Qual o **peso** na média? (opcional, padrão 1)',
      options: async () => [
        { value: '1', label: '1' },
        { value: '2', label: '2' },
      ],
      placeholder: 'Ex.: 2',
      async parse(raw) {
        const value = parseScore(raw);
        return value !== null && value > 0 && value <= 100
          ? { ok: true, value }
          : { ok: false, error: 'Informe um peso maior que zero (ex.: 1, 2 ou 0,5).' };
      },
    },
  ],

  async confirmation(draft) {
    const d = draftOf(draft);
    const details = [
      [
        '| Campo | Valor |',
        '| --- | --- |',
        `| Turma | ${d.assignment?.className ?? '—'} (${d.assignment?.schoolYear ?? '—'}) |`,
        `| Disciplina | ${d.assignment?.subjectName ?? '—'} |`,
        `| Avaliação | ${d.title?.title ?? '—'} |`,
        `| Tipo | ${d.title ? TYPE_LABELS[d.title.type] : '—'} |`,
        `| Data | ${when(d.date, d.time)} |`,
        `| Bimestre | ${d.term?.name ?? '—'} |`,
        `| Nota máxima | ${formatScore(d.maxScore ?? 10)} |`,
        `| Peso | ${formatScore(d.weight ?? 1)} |`,
      ].join('\n'),
      d.term?.defaults
        ? `A escola ainda não tem bimestres cadastrados em ${d.assignment?.schoolYear}: serão criados os 4 bimestres padrão (jan–abr, mai–jul, ago–set, out–dez).`
        : null,
    ]
      .filter(Boolean)
      .join('\n\n');
    const summary = `${d.title?.title} · ${d.assignment?.className} · ${d.assignment?.subjectName} · ${when(d.date, d.time)}`;
    return { details, summary };
  },

  async execute(draft, ctx) {
    const d = draftOf(draft);
    const input = createAssessmentCommandSchema.parse({
      teachingAssignmentId: d.assignment?.id,
      title: d.title?.title,
      type: d.title?.type,
      assessmentDate: d.date,
      assessmentTime: d.time ?? null,
      termOrdinal: d.term?.ordinal,
      maxScore: d.maxScore ?? 10,
      weight: d.weight ?? 1,
    });

    const result = await withTx(ctx.db, { actorId: ctx.actorId, source: 'chat' }, async (tx) => {
      const [assignment] = await tx
        .select({ schoolId: classes.schoolId, schoolYear: classes.schoolYear })
        .from(teachingAssignments)
        .innerJoin(classes, eq(classes.id, teachingAssignments.classId))
        .where(and(eq(teachingAssignments.id, input.teachingAssignmentId), eq(teachingAssignments.teacherId, ctx.actorId)))
        .limit(1);
      if (!assignment) throw new CommandFieldError('assignment', 'Essa turma/disciplina não está mais disponível para você. Escolha outra.');

      const termId = await ensureTerm(tx, assignment.schoolId, assignment.schoolYear, input.termOrdinal);
      const [created] = await tx
        .insert(assessments)
        .values({
          teachingAssignmentId: input.teachingAssignmentId,
          termId,
          title: input.title,
          type: input.type,
          assessmentDate: input.assessmentDate,
          assessmentTime: input.assessmentTime,
          maxScore: String(input.maxScore),
          weight: String(input.weight),
        })
        .returning({ id: assessments.id });
      return { assessmentId: created!.id, termId };
    });

    const past = input.assessmentDate <= todayIso(ctx.now);
    return {
      reply: [
        `Pronto! A avaliação **${input.title}** do **${d.assignment?.className}** (${d.assignment?.subjectName}) foi cadastrada para ${when(input.assessmentDate, input.assessmentTime)}, no ${d.term?.name}.`,
        past ? 'Já pode lançar as notas com `/lancar-nota`.' : 'Quando ela acontecer, lance as notas com `/lancar-nota`.',
      ].join('\n\n'),
      tools: [{ name: 'cadastrar_avaliacao', label: 'Cadastrou a avaliação', summary: `${input.title} · ${d.assignment?.className} · ${formatDateBr(input.assessmentDate, false)}` }],
      suggestions: past ? ['/lancar-nota', '/cadastrar-avaliacao'] : ['/cadastrar-avaliacao'],
      result,
    };
  },
};
