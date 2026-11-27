import { createStudentsCommandSchema, MAX_STUDENTS_PER_COMMAND } from '@planejai/shared';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { getPgError, PG_ERROR } from '../../db/pg-errors';
import {
  classes,
  enrollments,
  schoolMemberships,
  students,
  teachingAssignments,
} from '../../db/schema';
import type { Transaction } from '../../db/transaction';
import { withTx } from '../../db/transaction';
import {
  CommandFieldError,
  type CommandContext,
  type CommandDefinition,
  type Draft,
  type ParseResult,
} from './engine';
import { matchOption, parseStudentList, type StudentLine } from './parsers';
import { teacherClasses, type ClassRef } from './queries';
import { queryRows } from '../../db/query';

/**
 * `/cadastrar-alunos`: cadastra e matricula vários alunos de uma vez numa turma
 * do professor. Coleta mínima (LGPD, menores): só nome e matrícula opcional.
 *
 * Regras de identificação, nesta ordem:
 * 1. matrícula igual à de um aluno da escola → é o mesmo aluno (só matricula);
 * 2. nome igual ao de um aluno já ativo na turma → já está lá (ignorado);
 * 3. senão → cadastro novo (avisando se há homônimo em outra turma da escola).
 */

type StudentStatus = 'new' | 'existing' | 'already';

interface PlannedStudent {
  fullName: string;
  registrationCode: string | null;
  studentId: string | null;
  status: StudentStatus;
  /** Aluno com o mesmo nome em outra turma da escola (pode ser a mesma pessoa). */
  homonym: boolean;
}

interface CreateStudentsDraft {
  class?: ClassRef;
  students?: PlannedStudent[];
}

const draftOf = (draft: Draft) => draft as CreateStudentsDraft;

/** Confronta a lista com o banco (matrículas da escola e alunos já na turma). */
async function plan(ctx: CommandContext, cls: ClassRef, lines: StudentLine[]): Promise<ParseResult> {
  const names = lines.map((l) => l.fullName);
  const codes = lines.flatMap((l) => (l.registrationCode ? [l.registrationCode] : []));

  // Normalização feita pelo próprio banco (mesma função da coluna gerada).
  const normalizedRows = await queryRows<{ idx: number; norm: string }>(ctx.db, sql`
    select idx::int, public.normalize_text(n) as norm
    from (values ${sql.join(names.map((n, i) => sql`(${i}, ${n})`), sql`, `)}) as t(idx, n)
  `);
  const normalized = new Map(normalizedRows.map((r) => [Number(r.idx), r.norm]));

  const nameFilter = sql`${students.normalizedName} in (${sql.join([...normalized.values()].map((n) => sql`${n}`), sql`, `)})`;
  const codeFilter = codes.length
    ? sql`lower(${students.registrationCode}) in (${sql.join(codes.map((c) => sql`lower(${c})`), sql`, `)})`
    : sql`false`;

  const known = await ctx.db
    .select({
      id: students.id,
      fullName: students.fullName,
      normalizedName: students.normalizedName,
      registrationCode: students.registrationCode,
      // Nomes qualificados à mão: num select de tabela única o Drizzle não prefixa as
      // colunas, e um "id" solto dentro do subselect seria o da matrícula, não o do aluno.
      inClass: sql<boolean>`exists (
        select 1 from public.enrollments e
        where e.student_id = students.id
          and e.class_id = ${cls.id}
          and e.status = 'active')`,
    })
    .from(students)
    .where(and(eq(students.schoolId, cls.schoolId), isNull(students.deletedAt), sql`(${nameFilter} or ${codeFilter})`));

  const errors: string[] = [];
  const planned: PlannedStudent[] = lines.map((line, i) => {
    const norm = normalized.get(i) ?? '';
    const byCode = line.registrationCode
      ? known.find((k) => k.registrationCode?.toLowerCase() === line.registrationCode!.toLowerCase())
      : undefined;

    if (byCode) {
      if (byCode.normalizedName !== norm) {
        errors.push(`Linha ${line.line}: a matrícula ${line.registrationCode} já pertence a **${byCode.fullName}** nesta escola.`);
      }
      return {
        fullName: byCode.fullName,
        registrationCode: byCode.registrationCode,
        studentId: byCode.id,
        status: byCode.inClass ? 'already' : 'existing',
        homonym: false,
      };
    }

    const sameName = known.filter((k) => k.normalizedName === norm);
    if (sameName.some((k) => k.inClass)) {
      return { fullName: line.fullName, registrationCode: line.registrationCode, studentId: null, status: 'already', homonym: false };
    }
    return {
      fullName: line.fullName,
      registrationCode: line.registrationCode,
      studentId: null,
      status: 'new',
      homonym: sameName.length > 0,
    };
  });

  if (errors.length) return { ok: false, error: `Corrija a lista e envie de novo:\n\n${errors.map((e) => `- ${e}`).join('\n')}` };
  if (planned.every((p) => p.status === 'already')) {
    return { ok: false, error: `Todos esses alunos já estão matriculados no ${cls.name}. Envie outra lista ou digite \`/cancelar\`.` };
  }
  return { ok: true, value: planned };
}

const STATUS_LABEL: Record<StudentStatus, string> = {
  new: 'Novo cadastro',
  existing: 'Já cadastrado na escola: só matricula',
  already: 'Já está na turma (ignorado)',
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

async function insertOrReuse(tx: Transaction, schoolId: string, s: PlannedStudent): Promise<{ id: string; created: boolean }> {
  if (s.studentId) {
    const [found] = await tx
      .select({ id: students.id })
      .from(students)
      .where(and(eq(students.id, s.studentId), eq(students.schoolId, schoolId), isNull(students.deletedAt)))
      .limit(1);
    if (!found) throw new CommandFieldError('students', `O cadastro de ${s.fullName} não existe mais. Envie a lista de novo.`);
    return { id: found.id, created: false };
  }
  const [created] = await tx
    .insert(students)
    .values({ schoolId, fullName: s.fullName, registrationCode: s.registrationCode })
    .returning({ id: students.id });
  return { id: created!.id, created: true };
}

export const createStudentsCommand: CommandDefinition = {
  name: 'cadastrar-alunos',
  intro: 'Vamos cadastrar alunos. Digite `/cancelar` a qualquer momento para desistir.',
  again: 'Vamos cadastrar **mais alunos**.',
  fields: [
    {
      key: 'class',
      question: () => 'Em qual **turma** os alunos serão matriculados?',
      options: async (_d, ctx) => (await teacherClasses(ctx)).map((c) => ({ value: c.label, label: c.label })),
      async autofill(_d, ctx) {
        const list = await teacherClasses(ctx);
        if (list.length === 0) {
          return {
            abort: ctx.schoolId
              ? 'Você ainda não leciona em nenhuma turma nesta escola. Use `/cadastrar-turma` primeiro ou escolha outra escola no topo da tela.'
              : 'Você ainda não leciona em nenhuma turma. Use `/cadastrar-turma` primeiro.',
            suggestions: ['/cadastrar-turma'],
          };
        }
        return list.length === 1 ? { value: list[0], note: `Turma: **${list[0]!.label}**.` } : null;
      },
      async parse(raw, _d, ctx) {
        const list = await teacherClasses(ctx);
        if (list.length === 0) {
          return { ok: false, error: 'Você ainda não leciona em nenhuma turma. Use `/cadastrar-turma` primeiro.' };
        }
        const option = matchOption(raw, list.map((c) => ({ value: c.id, label: c.label })));
        const cls = option && list.find((c) => c.id === option.value);
        return cls
          ? { ok: true, value: cls }
          : { ok: false, error: 'Não encontrei essa turma entre as suas (ou há mais de uma com esse nome). Escolha uma da lista.' };
      },
    },
    {
      key: 'students',
      question: () =>
        [
          `Envie os alunos, **um por linha** (até ${MAX_STUDENTS_PER_COMMAND}). A matrícula é opcional, depois de \`;\`. Pode colar direto de uma planilha. Exemplo:`,
          '- `Ana Clara Souza; JF-0101`\n- `Bruno Lima`\n- `Carla Mendes; JF-0103`',
          '_Use Shift+Enter para quebrar linha. Se já houver aluno com a mesma matrícula na escola, ele só será matriculado na turma._',
        ].join('\n\n'),
      placeholder: 'Um aluno por linha · Nome; matrícula',
      async parse(raw, draft, ctx) {
        const cls = draftOf(draft).class;
        if (!cls) return { ok: false, error: 'Escolha a turma antes de enviar os alunos.' };
        const parsed = parseStudentList(raw, MAX_STUDENTS_PER_COMMAND);
        if (!parsed.ok) {
          return { ok: false, error: `Corrija a lista e envie de novo:\n\n${parsed.errors.map((e) => `- ${e}`).join('\n')}` };
        }
        return plan(ctx, cls, parsed.students);
      },
    },
  ],

  async confirmation(draft) {
    const { class: cls, students: list = [] } = draftOf(draft);
    const toEnroll = list.filter((s) => s.status !== 'already');
    const rows = list.map(
      (s, i) =>
        `| ${i + 1} | ${s.fullName} | ${s.registrationCode ?? '—'} | ${STATUS_LABEL[s.status]}${s.homonym ? ' ⚠️ homônimo' : ''} |`,
    );
    const homonyms = list.some((s) => s.homonym)
      ? '\n\n⚠️ **Homônimo:** já existe aluno com esse nome em outra turma da escola. Se for o mesmo aluno, cancele e envie a lista com a matrícula dele, para não duplicar o cadastro.'
      : '';
    const details = [
      `**Turma:** ${cls?.label ?? '—'}`,
      ['| # | Aluno | Matrícula | Situação |', '| --- | --- | --- | --- |', ...rows].join('\n') + homonyms,
    ].join('\n\n');
    const skipped = list.length - toEnroll.length;
    const summary = `Matricular ${plural(toEnroll.length, 'aluno', 'alunos')} no ${cls?.name} (${cls?.schoolYear})${skipped ? ` · ${skipped} já ${skipped === 1 ? 'estava' : 'estavam'} na turma` : ''}`;
    return { details, summary };
  },

  async execute(draft, ctx) {
    const { class: cls, students: list = [] } = draftOf(draft);
    const toEnroll = list.filter((s) => s.status !== 'already');
    const input = createStudentsCommandSchema.parse({
      classId: cls?.id,
      students: toEnroll.map((s) => ({ fullName: s.fullName, registrationCode: s.registrationCode, studentId: s.studentId })),
    });

    try {
      const result = await withTx(ctx.db, { actorId: ctx.actorId, source: 'chat' }, async (tx) => {
        // Revalida no momento da gravação: a turma ou o vínculo podem ter mudado.
        const [target] = await tx
          .select({ schoolId: classes.schoolId })
          .from(teachingAssignments)
          .innerJoin(classes, eq(classes.id, teachingAssignments.classId))
          .innerJoin(
            schoolMemberships,
            and(
              eq(schoolMemberships.schoolId, classes.schoolId),
              eq(schoolMemberships.userId, ctx.actorId),
              eq(schoolMemberships.status, 'active'),
            ),
          )
          .where(and(eq(teachingAssignments.classId, input.classId), eq(teachingAssignments.teacherId, ctx.actorId), isNull(classes.deletedAt)))
          .limit(1);
        if (!target) throw new CommandFieldError('class', 'Você não leciona mais nessa turma. Escolha outra.');

        let created = 0;
        let enrolled = 0;
        const studentIds: string[] = [];
        for (const s of toEnroll) {
          const student = await insertOrReuse(tx, target.schoolId, s);
          if (student.created) created += 1;
          const inserted = await tx
            .insert(enrollments)
            .values({ classId: input.classId, studentId: student.id })
            .onConflictDoNothing()
            .returning({ id: enrollments.id });
          if (inserted.length) enrolled += 1;
          studentIds.push(student.id);
        }
        return { classId: input.classId, studentIds, created, enrolled };
      });

      const skipped = list.length - result.enrolled;
      return {
        reply: [
          `Pronto! ${plural(result.enrolled, 'aluno matriculado', 'alunos matriculados')} no **${cls?.name}** (${cls?.schoolYear}).`,
          result.created < result.enrolled ? `${plural(result.enrolled - result.created, 'já tinha', 'já tinham')} cadastro na escola e só ${result.enrolled - result.created === 1 ? 'foi matriculado' : 'foram matriculados'}.` : null,
          skipped ? `${plural(skipped, 'aluno já estava', 'alunos já estavam')} na turma e ${skipped === 1 ? 'foi ignorado' : 'foram ignorados'}.` : null,
        ]
          .filter(Boolean)
          .join(' '),
        tools: [
          ...(result.created ? [{ name: 'cadastrar_alunos', label: 'Cadastrou alunos', summary: plural(result.created, 'novo', 'novos') }] : []),
          { name: 'matricular_alunos', label: 'Matriculou na turma', summary: `${plural(result.enrolled, 'aluno', 'alunos')} · ${cls?.name}` },
        ],
        result,
      };
    } catch (error) {
      const pg = getPgError(error);
      if (pg?.code === PG_ERROR.UNIQUE_VIOLATION && pg.constraint === 'students_school_registration_code_unique') {
        throw new CommandFieldError('students', 'Uma das matrículas acabou de ser usada em outro cadastro. Envie a lista de novo.');
      }
      throw error;
    }
  },
};
