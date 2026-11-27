import {
  CLASS_SHIFT_LABELS,
  CLASS_SHIFTS,
  createClassCommandSchema,
  type ClassShift,
  type CommandOption,
} from '@planejai/shared';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { getPgError, PG_ERROR } from '../../db/pg-errors';
import { classes, schoolMemberships, schools, subjects, teachingAssignments } from '../../db/schema';
import { withTx } from '../../db/transaction';
import {
  CommandFieldError,
  type CommandContext,
  type CommandDefinition,
  type Draft,
} from './engine';
import { cleanText, currentYear, inferGradeLevel, matchOption, parseSchoolYear } from './parsers';

/**
 * `/cadastrar-turma`: cria a turma e o vínculo do professor com uma disciplina
 * nela (teaching_assignment). Sem o vínculo, a turma não apareceria para ele.
 */

interface SchoolRef {
  id: string;
  name: string;
}
type SubjectRef = { id: string; name: string } | { newName: string };

interface CreateClassDraft {
  school?: SchoolRef;
  schoolYear?: number;
  name?: string;
  gradeLevel?: string | null;
  shift?: ClassShift | null;
  subject?: SubjectRef;
}

const draftOf = (draft: Draft) => draft as CreateClassDraft;

async function memberSchools(ctx: CommandContext): Promise<SchoolRef[]> {
  return ctx.db
    .select({ id: schools.id, name: schools.name })
    .from(schoolMemberships)
    .innerJoin(schools, eq(schools.id, schoolMemberships.schoolId))
    .where(
      and(
        eq(schoolMemberships.userId, ctx.actorId),
        eq(schoolMemberships.status, 'active'),
        isNull(schools.deletedAt),
        // Escola escolhida no topo da tela: a turma é cadastrada nela, sem perguntar.
        ctx.schoolId ? eq(schools.id, ctx.schoolId) : undefined,
      ),
    )
    .orderBy(asc(schools.name));
}

async function schoolSubjects(ctx: CommandContext, schoolId: string) {
  return ctx.db
    .select({ id: subjects.id, name: subjects.name })
    .from(subjects)
    .where(eq(subjects.schoolId, schoolId))
    .orderBy(asc(subjects.name))
    .limit(19);
}

async function classExists(ctx: CommandContext, schoolId: string, year: number, name: string) {
  const [row] = await ctx.db
    .select({ id: classes.id })
    .from(classes)
    .where(
      and(
        eq(classes.schoolId, schoolId),
        eq(classes.schoolYear, year),
        sql`${classes.normalizedName} = public.normalize_text(${name})`,
        isNull(classes.deletedAt),
      ),
    )
    .limit(1);
  return Boolean(row);
}

const SHIFT_OPTIONS: CommandOption[] = CLASS_SHIFTS.map((s) => ({ value: s, label: CLASS_SHIFT_LABELS[s] }));
const SHIFT_SYNONYMS: Record<string, ClassShift> = {
  matutino: 'morning',
  manha: 'morning',
  vespertino: 'afternoon',
  noturno: 'evening',
  'tempo integral': 'full_time',
};

const subjectName = (s: SubjectRef) => ('id' in s ? s.name : s.newName);

export const createClassCommand: CommandDefinition = {
  name: 'cadastrar-turma',
  intro: 'Vamos cadastrar uma turma. Digite `/cancelar` a qualquer momento para desistir.',
  again: 'Vamos cadastrar **outra turma**.',
  fields: [
    {
      key: 'school',
      question: () => 'Em qual escola fica a turma?',
      options: async (_d, ctx) => (await memberSchools(ctx)).map((s) => ({ value: s.name, label: s.name })),
      async autofill(_d, ctx) {
        const list = await memberSchools(ctx);
        return list.length === 1 ? { value: list[0], note: `Escola: **${list[0]!.name}**.` } : null;
      },
      async parse(raw, _d, ctx) {
        const list = await memberSchools(ctx);
        if (list.length === 0) return { ok: false, error: 'Você não está vinculado(a) a nenhuma escola ativa.' };
        const option = matchOption(
          raw,
          list.map((s) => ({ value: s.id, label: s.name })),
        );
        const school = option && list.find((s) => s.id === option.value);
        return school ? { ok: true, value: school } : { ok: false, error: 'Não encontrei essa escola entre as suas. Escolha uma da lista.' };
      },
    },
    {
      key: 'schoolYear',
      question: () => 'Qual o **ano letivo** da turma?',
      options: async (_d, ctx) => {
        const year = currentYear(ctx.now);
        return [year, year + 1].map((y) => ({ value: String(y), label: String(y) }));
      },
      placeholder: 'Ex.: 2027',
      async parse(raw) {
        const year = parseSchoolYear(raw);
        return year ? { ok: true, value: year } : { ok: false, error: 'Informe o ano com 4 dígitos, entre 2000 e 2100 (ex.: 2027).' };
      },
    },
    {
      key: 'name',
      question: () => 'Qual o **nome da turma**? (ex.: 7º B, 1ª série A)',
      placeholder: 'Ex.: 7º B',
      async parse(raw, draft, ctx) {
        const name = cleanText(raw);
        if (name.length === 0 || name.length > 60) return { ok: false, error: 'O nome deve ter entre 1 e 60 caracteres.' };
        const { school, schoolYear } = draftOf(draft);
        if (school && schoolYear && (await classExists(ctx, school.id, schoolYear, name))) {
          return { ok: false, error: `Já existe a turma **${name}** em ${schoolYear} nessa escola. Informe outro nome.` };
        }
        return { ok: true, value: name };
      },
    },
    {
      key: 'gradeLevel',
      optional: true,
      question: () => 'Qual a **série/ano escolar**? (opcional)',
      options: async (draft) => {
        const inferred = draftOf(draft).name ? inferGradeLevel(draftOf(draft).name!) : null;
        return inferred ? [{ value: inferred, label: inferred }] : [];
      },
      placeholder: 'Ex.: 7º ano',
      async parse(raw) {
        const value = cleanText(raw);
        return value.length > 0 && value.length <= 60
          ? { ok: true, value }
          : { ok: false, error: 'Use até 60 caracteres (ex.: 7º ano).' };
      },
    },
    {
      key: 'shift',
      optional: true,
      question: () => 'Qual o **turno**? (opcional)',
      options: async () => [...SHIFT_OPTIONS],
      async parse(raw) {
        const option = matchOption(raw, SHIFT_OPTIONS, SHIFT_SYNONYMS);
        return option ? { ok: true, value: option.value } : { ok: false, error: 'Escolha Manhã, Tarde, Noite ou Integral.' };
      },
    },
    {
      key: 'subject',
      question: () =>
        `Qual **disciplina** você vai lecionar nessa turma? Escolha uma da escola ou digite o nome de uma nova.`,
      options: async (draft, ctx) => {
        const school = draftOf(draft).school;
        if (!school) return [];
        return (await schoolSubjects(ctx, school.id)).map((s) => ({ value: s.name, label: s.name }));
      },
      placeholder: 'Ex.: Matemática',
      async parse(raw, draft, ctx) {
        const school = draftOf(draft).school;
        if (!school) return { ok: false, error: 'Escolha a escola antes da disciplina.' };
        const name = cleanText(raw);
        if (name.length < 2 || name.length > 80) return { ok: false, error: 'O nome da disciplina deve ter entre 2 e 80 caracteres.' };

        const [existing] = await ctx.db
          .select({ id: subjects.id, name: subjects.name })
          .from(subjects)
          .where(and(eq(subjects.schoolId, school.id), sql`${subjects.normalizedName} = public.normalize_text(${name})`))
          .limit(1);
        // Só nome exato (sem acento/caixa): busca parcial confundiria "Física" com "Educação Física".
        if (existing) return { ok: true, value: existing };

        return {
          ok: true,
          value: { newName: name },
          note: `A disciplina **${name}** ainda não existe na escola: ela será criada junto com a turma.`,
        };
      },
    },
  ],

  async confirmation(draft) {
    const d = draftOf(draft);
    const shift = d.shift ? CLASS_SHIFT_LABELS[d.shift] : '—';
    const subject = d.subject ? `${subjectName(d.subject)}${'newName' in d.subject ? ' _(nova)_' : ''}` : '—';
    const details = [
      '| Campo | Valor |',
      '| --- | --- |',
      `| Escola | ${d.school?.name ?? '—'} |`,
      `| Ano letivo | ${d.schoolYear ?? '—'} |`,
      `| Turma | ${d.name ?? '—'} |`,
      `| Série/ano | ${d.gradeLevel ?? '—'} |`,
      `| Turno | ${shift} |`,
      `| Sua disciplina | ${subject} |`,
    ].join('\n');
    const summary = `Turma ${d.name} (${d.schoolYear}) · ${d.school?.name} · sua disciplina: ${d.subject ? subjectName(d.subject) : '—'}`;
    return { details, summary };
  },

  async execute(draft, ctx) {
    const d = draftOf(draft);
    const input = createClassCommandSchema.parse({
      schoolId: d.school?.id,
      schoolYear: d.schoolYear,
      name: d.name,
      gradeLevel: d.gradeLevel ?? null,
      shift: d.shift ?? null,
      subject: d.subject && 'id' in d.subject ? { id: d.subject.id } : d.subject,
    });

    try {
      const result = await withTx(ctx.db, { actorId: ctx.actorId, source: 'chat' }, async (tx) => {
        // Revalida no momento da gravação: o vínculo pode ter mudado desde a pergunta.
        const [membership] = await tx
          .select({ schoolId: schoolMemberships.schoolId })
          .from(schoolMemberships)
          .where(
            and(
              eq(schoolMemberships.schoolId, input.schoolId),
              eq(schoolMemberships.userId, ctx.actorId),
              eq(schoolMemberships.status, 'active'),
            ),
          )
          .limit(1);
        if (!membership) throw new CommandFieldError('school', 'Você não tem mais vínculo ativo com essa escola. Escolha outra.');

        let subjectId: string;
        let subjectCreated = false;
        if ('id' in input.subject) {
          const [found] = await tx
            .select({ id: subjects.id })
            .from(subjects)
            .where(and(eq(subjects.id, input.subject.id), eq(subjects.schoolId, input.schoolId)))
            .limit(1);
          if (!found) throw new CommandFieldError('subject', 'Essa disciplina não existe mais na escola. Escolha outra.');
          subjectId = found.id;
        } else {
          const [inserted] = await tx
            .insert(subjects)
            .values({ schoolId: input.schoolId, name: input.subject.newName })
            .onConflictDoNothing({ target: [subjects.schoolId, subjects.normalizedName] })
            .returning({ id: subjects.id });
          if (inserted) {
            subjectId = inserted.id;
            subjectCreated = true;
          } else {
            const [existing] = await tx
              .select({ id: subjects.id })
              .from(subjects)
              .where(
                and(
                  eq(subjects.schoolId, input.schoolId),
                  sql`${subjects.normalizedName} = public.normalize_text(${input.subject.newName})`,
                ),
              )
              .limit(1);
            subjectId = existing!.id;
          }
        }

        const [created] = await tx
          .insert(classes)
          .values({
            schoolId: input.schoolId,
            name: input.name,
            schoolYear: input.schoolYear,
            gradeLevel: input.gradeLevel,
            shift: input.shift,
          })
          .returning({ id: classes.id });

        const [assignment] = await tx
          .insert(teachingAssignments)
          .values({ classId: created!.id, subjectId, teacherId: ctx.actorId })
          .returning({ id: teachingAssignments.id });

        return { classId: created!.id, subjectId, subjectCreated, teachingAssignmentId: assignment!.id };
      });

      const subject = d.subject ? subjectName(d.subject) : '';
      return {
        reply: `Pronto! A turma **${input.name}** (${input.schoolYear}) foi cadastrada e você está vinculado(a) a **${subject}** nela.\n\nPróximo passo: cadastrar os alunos da turma.`,
        tools: [
          { name: 'cadastrar_turma', label: 'Cadastrou a turma', summary: `${input.name} · ${input.schoolYear}` },
          ...(result.subjectCreated
            ? [{ name: 'cadastrar_disciplina', label: 'Cadastrou a disciplina', summary: subject }]
            : []),
          { name: 'vincular_professor', label: 'Vinculou você à turma', summary: subject },
        ],
        suggestions: ['/cadastrar-alunos'],
        result,
      };
    } catch (error) {
      const pg = getPgError(error);
      if (pg?.code === PG_ERROR.UNIQUE_VIOLATION && pg.constraint === 'classes_school_year_name_unique') {
        throw new CommandFieldError('name', `Já existe a turma **${input.name}** em ${input.schoolYear} nessa escola. Informe outro nome.`);
      }
      throw error;
    }
  },
};
