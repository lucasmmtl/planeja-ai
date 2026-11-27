import type { CommandOption } from '@planejai/shared';
import { sql } from 'drizzle-orm';
import { queryRows } from '../../db/query';
import { withTx, type Transaction } from '../../db/transaction';
import { CommandAbortError, type CommandContext, type CommandDefinition, type Draft } from './engine';
import { plural } from './lessons';
import {
  describeItem,
  itemField,
  itemPhrase,
  KIND_LABELS,
  kindField,
  manageDraft,
  NOT_APPLICABLE,
  reloadItem,
  sameText,
  scopeField,
  table,
  teacherSchools,
  type Item,
  uuidArray,
} from './manage';
import { formatDateBr, matchOption, todayIso } from './parsers';

/**
 * `/excluir`: apaga uma escola, turma, aula ou avaliação, ou tira um aluno da turma.
 *
 * - Exclusão definitiva (não há lixeira): a confirmação mostra tudo o que será apagado,
 *   e escola/turma com dados pedem que o nome seja digitado.
 * - Aluno: transferência/desistência só encerram a matrícula (o histórico continua no
 *   painel); "apagar o cadastro" remove o aluno e todo o histórico dele.
 * - A auditoria (`audit_logs`) registra a exclusão de alunos, matrículas, faltas e notas.
 */

type Executor = CommandContext['db'] | Transaction;

type StudentMode = 'transferred' | 'dropped' | 'erase';

const MODE_OPTIONS: CommandOption[] = [
  { value: 'transferred', label: 'Foi transferido(a)' },
  { value: 'dropped', label: 'Deixou de frequentar' },
  { value: 'erase', label: 'Apagar o cadastro' },
];
const MODE_SYNONYMS: Record<string, StudentMode> = {
  transferido: 'transferred',
  transferida: 'transferred',
  transferencia: 'transferred',
  desistiu: 'dropped',
  desistencia: 'dropped',
  saiu: 'dropped',
  apagar: 'erase',
  excluir: 'erase',
  engano: 'erase',
  erro: 'erase',
};

interface DeleteDraft {
  mode?: StudentMode | null;
  typedName?: boolean | null;
}

const deleteDraft = (draft: Draft) => draft as DeleteDraft;

// ---------------------------------------------------------------------------
// O que será apagado

interface Impact {
  /** Frases do que some junto (vazio = só o próprio item). */
  lines: string[];
  /** Há dados ligados ao item (escola/turma pedem o nome digitado). */
  hasData: boolean;
}

async function count(db: Executor, query: ReturnType<typeof sql>): Promise<number> {
  const [row] = await queryRows<{ n: number }>(db, query);
  return row?.n ?? 0;
}

async function impactOf(db: Executor, item: Item, mode: StudentMode | null): Promise<Impact> {
  const lines = (pairs: [number, string, string][]) => pairs.filter(([n]) => n > 0).map(([n, one, many]) => plural(n, one, many));

  switch (item.kind) {
    case 'escola': {
      const classes = await count(db, sql`select count(*)::int as n from public.classes where school_id = ${item.id}`);
      const students = await count(db, sql`select count(*)::int as n from public.students where school_id = ${item.id}`);
      const lessons = await count(db, sql`
        select count(*)::int as n from public.lessons l
          join public.teaching_assignments ta on ta.id = l.teaching_assignment_id
          join public.classes c on c.id = ta.class_id where c.school_id = ${item.id}`);
      const assessments = await count(db, sql`
        select count(*)::int as n from public.assessments a
          join public.teaching_assignments ta on ta.id = a.teaching_assignment_id
          join public.classes c on c.id = ta.class_id where c.school_id = ${item.id}`);
      return {
        lines: lines([
          [classes, 'turma', 'turmas'],
          [students, 'aluno', 'alunos'],
          [lessons, 'aula (com a chamada)', 'aulas (com as chamadas)'],
          [assessments, 'avaliação (com as notas)', 'avaliações (com as notas)'],
        ]),
        hasData: classes + students > 0,
      };
    }
    case 'turma': {
      const students = await count(db, sql`select count(*)::int as n from public.enrollments where class_id = ${item.id} and status = 'active'`);
      const lessons = await count(db, sql`
        select count(*)::int as n from public.lessons l
          join public.teaching_assignments ta on ta.id = l.teaching_assignment_id where ta.class_id = ${item.id}`);
      const assessments = await count(db, sql`
        select count(*)::int as n from public.assessments a
          join public.teaching_assignments ta on ta.id = a.teaching_assignment_id where ta.class_id = ${item.id}`);
      const grades = await count(db, sql`
        select count(*)::int as n from public.grades g
          join public.assessments a on a.id = g.assessment_id
          join public.teaching_assignments ta on ta.id = a.teaching_assignment_id where ta.class_id = ${item.id}`);
      return {
        lines: lines([
          [students, 'matrícula de aluno', 'matrículas de alunos'],
          [lessons, 'aula (com a chamada)', 'aulas (com as chamadas)'],
          [assessments, 'avaliação', 'avaliações'],
          [grades, 'nota lançada', 'notas lançadas'],
        ]),
        hasData: students + lessons + assessments > 0,
      };
    }
    case 'aluno': {
      if (mode !== 'erase') return { lines: [], hasData: false };
      const classes = await count(db, sql`select count(*)::int as n from public.enrollments where student_id = ${item.id}`);
      const attendances = await count(db, sql`select count(*)::int as n from public.attendances where student_id = ${item.id}`);
      const grades = await count(db, sql`select count(*)::int as n from public.grades where student_id = ${item.id}`);
      return {
        lines: lines([
          [classes, 'matrícula', 'matrículas'],
          [attendances, 'registro de presença/falta', 'registros de presença/falta'],
          [grades, 'nota', 'notas'],
        ]),
        hasData: false,
      };
    }
    case 'aula': {
      const absences = await count(db, sql`select count(*)::int as n from public.attendances where lesson_id = ${item.id} and status <> 'present'`);
      const records = await count(db, sql`select count(*)::int as n from public.attendances where lesson_id = ${item.id}`);
      return {
        lines: records ? [`a chamada da aula (${plural(records, 'aluno', 'alunos')}${absences ? `, ${plural(absences, 'falta', 'faltas')}` : ''})`] : [],
        hasData: false,
      };
    }
    case 'avaliacao': {
      const grades = await count(db, sql`select count(*)::int as n from public.grades where assessment_id = ${item.id}`);
      return { lines: lines([[grades, 'nota lançada', 'notas lançadas']]), hasData: false };
    }
  }
}

// ---------------------------------------------------------------------------
// Exclusões (dentro da transação)

/** Alunos sem nenhuma matrícula restante: o cadastro não aparece em lugar nenhum, então sai junto. */
async function deleteOrphanStudents(tx: Transaction, ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const orphans = (
    await queryRows<{ id: string }>(tx, sql`
      select s.id from public.students s
       where s.id = any(${uuidArray(ids)}::uuid[])
         and not exists (select 1 from public.enrollments e where e.student_id = s.id)
    `)
  ).map((r) => r.id);
  if (!orphans.length) return 0;
  await tx.execute(sql`delete from public.grades where student_id = any(${uuidArray(orphans)}::uuid[])`);
  await tx.execute(sql`delete from public.attendances where student_id = any(${uuidArray(orphans)}::uuid[])`);
  await tx.execute(sql`delete from public.students where id = any(${uuidArray(orphans)}::uuid[])`);
  return orphans.length;
}

async function deleteClass(tx: Transaction, classId: string): Promise<void> {
  const students = (await queryRows<{ id: string }>(tx, sql`select distinct student_id as id from public.enrollments where class_id = ${classId}`)).map((r) => r.id);
  const assignments = sql`select id from public.teaching_assignments where class_id = ${classId}`;
  // Notas e chamadas saem em cascata com as avaliações e as aulas.
  await tx.execute(sql`delete from public.assessments where teaching_assignment_id in (${assignments})`);
  await tx.execute(sql`delete from public.lessons where teaching_assignment_id in (${assignments})`);
  await tx.execute(sql`delete from public.teaching_assignments where class_id = ${classId}`);
  await tx.execute(sql`delete from public.enrollments where class_id = ${classId}`);
  await tx.execute(sql`delete from public.classes where id = ${classId}`);
  await deleteOrphanStudents(tx, students);
}

async function deleteSchool(tx: Transaction, schoolId: string): Promise<void> {
  const classes = await queryRows<{ id: string }>(tx, sql`select id from public.classes where school_id = ${schoolId}`);
  for (const c of classes) await deleteClass(tx, c.id);
  const students = sql`select id from public.students where school_id = ${schoolId}`;
  await tx.execute(sql`delete from public.grades where student_id in (${students})`);
  await tx.execute(sql`delete from public.attendances where student_id in (${students})`);
  await tx.execute(sql`delete from public.enrollments where student_id in (${students})`);
  await tx.execute(sql`delete from public.students where school_id = ${schoolId}`);
  await tx.execute(sql`delete from public.activities where school_id = ${schoolId}`);
  await tx.execute(sql`delete from public.lesson_plans where school_id = ${schoolId}`);
  // Disciplinas, vínculos, bimestres, calendário e regras da escola saem em cascata.
  await tx.execute(sql`delete from public.schools where id = ${schoolId}`);
}

async function eraseStudent(tx: Transaction, studentId: string): Promise<void> {
  await tx.execute(sql`delete from public.grades where student_id = ${studentId}`);
  await tx.execute(sql`delete from public.attendances where student_id = ${studentId}`);
  await tx.execute(sql`delete from public.enrollments where student_id = ${studentId}`);
  await tx.execute(sql`delete from public.students where id = ${studentId}`);
}

// ---------------------------------------------------------------------------

const ONLY_SCHOOL =
  'Você só tem uma escola cadastrada, e o PlanejAI precisa de pelo menos uma. Para mudar o nome ou os dados dela, use `/editar`. Para trocar de escola, adicione a nova pelo seletor no topo da tela e depois exclua esta.';

const MODE_TEXT: Record<StudentMode, string> = {
  transferred: 'transferência',
  dropped: 'desistência',
  erase: 'apagar o cadastro',
};

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export const deleteCommand: CommandDefinition = {
  name: 'excluir',
  intro: 'Vamos excluir um item. Antes de apagar, eu mostro tudo o que sai junto e peço confirmação. Digite `/cancelar` a qualquer momento para desistir.',
  again: 'Vamos **excluir outro item**.',
  argsField: 'kind',
  confirmQuestion: 'Confira os dados. Posso excluir?',
  fields: [
    kindField('excluir'),
    scopeField,
    itemField({
      guard: async (d, ctx) => (d.kind === 'escola' && (await teacherSchools(ctx.db, ctx.actorId)).length < 2 ? ONLY_SCHOOL : null),
    }),
    {
      key: 'mode',
      question: (draft) =>
        [
          `O que aconteceu com **${manageDraft(draft).item?.label}**?`,
          '- **Transferido(a)** ou **deixou de frequentar**: sai da chamada e das próximas listas da turma, mas as faltas e notas já lançadas **continuam** no histórico.',
          '- **Apagar o cadastro**: para aluno lançado por engano. Remove o aluno e **todo** o histórico dele (faltas e notas).',
        ].join('\n'),
      options: async () => [...MODE_OPTIONS],
      async autofill(draft) {
        return manageDraft(draft).kind === 'aluno' ? null : NOT_APPLICABLE;
      },
      async parse(raw) {
        const option = matchOption(raw, MODE_OPTIONS, MODE_SYNONYMS);
        return option ? { ok: true, value: option.value } : { ok: false, error: 'Escolha **Foi transferido(a)**, **Deixou de frequentar** ou **Apagar o cadastro**.' };
      },
    },
    {
      key: 'typedName',
      async question(draft, ctx) {
        const item = manageDraft(draft).item!;
        const impact = await impactOf(ctx.db, item, null);
        const name = item.kind === 'turma' ? item.name : item.label;
        return [
          `⚠️ Excluir ${describeItem(item).title} apaga também: **${impact.lines.join(', ')}**. Isso **não pode ser desfeito**.`,
          `Para continuar, digite o nome ${item.kind === 'escola' ? 'da escola' : 'da turma'}: **${name}**`,
        ].join('\n\n');
      },
      placeholder: 'Digite o nome para confirmar',
      async autofill(draft, ctx) {
        const { kind, item } = manageDraft(draft);
        if ((kind !== 'escola' && kind !== 'turma') || !item) return NOT_APPLICABLE;
        return (await impactOf(ctx.db, item, null)).hasData ? null : NOT_APPLICABLE;
      },
      async parse(raw, draft) {
        const item = manageDraft(draft).item!;
        const name = item.kind === 'turma' ? item.name : item.label;
        return sameText(raw, name)
          ? { ok: true, value: true }
          : { ok: false, error: `O nome não confere. Digite exatamente **${name}** ou \`/cancelar\` para desistir.` };
      },
    },
  ],

  async confirmation(draft, ctx) {
    const item = manageDraft(draft).item!;
    const mode = deleteDraft(draft).mode ?? null;
    const { title, rows } = describeItem(item);
    const impact = await impactOf(ctx.db, item, mode);
    const leaving = item.kind === 'aluno' && mode !== 'erase';

    const details = [
      table(['Campo', 'Valor'], rows.map(([k, v]) => [k, v])),
      leaving
        ? `${capitalize(title.replace(/\*\*/g, ''))} sai do **${item.kind === 'aluno' ? item.className : ''}** por **${MODE_TEXT[mode ?? 'dropped']}** a partir de hoje (${formatDateBr(todayIso(ctx.now))}). As faltas e notas já lançadas continuam no histórico.`
        : [
            `Vou apagar ${title}${impact.lines.length ? `, junto com: **${impact.lines.join(', ')}**` : ''}.`,
            item.kind === 'aluno' ? 'O aluno sai de **todas** as turmas em que estiver.' : null,
            item.kind === 'turma' ? 'Alunos que não estiverem em outra turma também são apagados.' : null,
            '⚠️ Isso **não pode ser desfeito**.',
          ]
            .filter(Boolean)
            .join(' '),
    ].join('\n\n');

    const summary = leaving
      ? `Tirar ${item.label} da turma ${item.kind === 'aluno' ? item.className : ''} (${MODE_TEXT[mode ?? 'dropped']})`
      : `Excluir ${itemPhrase(item).charAt(0).toLowerCase()}${itemPhrase(item).slice(1)}${impact.lines.length ? ` e ${impact.lines.join(', ')}` : ''}`;
    return { details, summary };
  },

  async execute(draft, ctx) {
    const d = manageDraft(draft);
    const mode = deleteDraft(draft).mode ?? null;
    if (!d.item) throw new CommandAbortError('Faltaram dados para excluir. Comece de novo com `/excluir`.');

    // Relê fora da transação (o PGlite tem uma conexão só): o item continua seu e existe?
    const item = await reloadItem(ctx, d);
    if (!item) throw new CommandAbortError(`Não encontrei mais ${describeItem(d.item).title}: ele pode já ter sido excluído. Nada foi alterado.`, ['/excluir']);
    if (item.kind === 'escola' && (await teacherSchools(ctx.db, ctx.actorId)).length < 2) throw new CommandAbortError(ONLY_SCHOOL);
    const impact = await impactOf(ctx.db, item, mode);

    await withTx(ctx.db, { actorId: ctx.actorId, source: 'chat' }, async (tx) => {
      switch (item.kind) {
        case 'escola':
          return deleteSchool(tx, item.id);
        case 'turma':
          return deleteClass(tx, item.id);
        case 'aula':
          await tx.execute(sql`delete from public.lessons where id = ${item.id}`);
          return;
        case 'avaliacao':
          await tx.execute(sql`delete from public.assessments where id = ${item.id}`);
          return;
        case 'aluno':
          if (mode === 'erase') return eraseStudent(tx, item.id);
          await tx.execute(sql`
            update public.enrollments
               set status = ${mode ?? 'dropped'}, left_on = greatest(current_date, enrolled_on)
             where class_id = ${item.classId} and student_id = ${item.id} and status = 'active'
          `);
          return;
      }
    });

    const leaving = item.kind === 'aluno' && mode !== 'erase';
    const reply = leaving
      ? `Pronto! **${item.label}** saiu do **${item.kind === 'aluno' ? item.className : ''}** (${MODE_TEXT[mode ?? 'dropped']}). O histórico de faltas e notas foi mantido.`
      : `Pronto! ${capitalize(describeItem(item).title)} foi ${item.kind === 'aluno' ? 'apagado' : 'apagada'}${impact.lines.length ? `, com ${impact.lines.join(', ')}` : ''}.`;

    return {
      reply,
      tools: [
        {
          name: 'excluir',
          label: leaving ? 'Encerrou a matrícula' : `Excluiu ${KIND_LABELS[item.kind].toLowerCase()}`,
          summary: item.label,
        },
      ],
      suggestions: ['/excluir'],
      result: { kind: item.kind, id: item.id, mode },
    };
  },
};
