import { CLASS_SHIFT_LABELS, type ClassShift, type CommandOption, type LessonStatus, type SchoolNetwork } from '@planejai/shared';
import { sql } from 'drizzle-orm';
import { queryRows } from '../../db/query';
import type { Transaction } from '../../db/transaction';
import type { CommandContext, CommandField, Draft } from './engine';
import { lessonsOn, ordinal, plural } from './lessons';
import { formatDateBr, formatScore, matchOption, matchRosterStudent, normalize, parseDate, todayIso } from './parsers';
import { noClassesMessage, teacherAssignments, teacherClasses } from './queries';

/**
 * Base de `/editar` e `/excluir`: o professor escolhe o TIPO de item (escola, turma,
 * aluno, aula ou avaliação), o ESCOPO quando precisa (turma do aluno; turma/disciplina
 * da aula ou da avaliação) e o ITEM. Tudo restrito ao professor do contexto.
 */

export type Kind = 'escola' | 'turma' | 'aluno' | 'aula' | 'avaliacao';

export const KIND_LABELS: Record<Kind, string> = {
  escola: 'Escola',
  turma: 'Turma',
  aluno: 'Aluno',
  aula: 'Aula',
  avaliacao: 'Avaliação',
};

const KIND_OPTIONS: CommandOption[] = (Object.keys(KIND_LABELS) as Kind[]).map((k) => ({ value: k, label: KIND_LABELS[k] }));
const KIND_SYNONYMS: Record<string, Kind> = {
  escolas: 'escola',
  turmas: 'turma',
  classe: 'turma',
  alunos: 'aluno',
  aluna: 'aluno',
  alunas: 'aluno',
  estudante: 'aluno',
  aulas: 'aula',
  avaliacoes: 'avaliacao',
  prova: 'avaliacao',
  provas: 'avaliacao',
  trabalho: 'avaliacao',
  teste: 'avaliacao',
};

export const NETWORK_LABELS: Record<SchoolNetwork, string> = {
  municipal: 'Municipal',
  estadual: 'Estadual',
  privada: 'Privada',
  federal: 'Federal',
};

export const shiftLabel = (shift: ClassShift | null) => (shift ? CLASS_SHIFT_LABELS[shift] : null);

// ---------------------------------------------------------------------------
// Itens

export interface SchoolItem {
  kind: 'escola';
  id: string;
  label: string;
  name: string;
  city: string | null;
  state: string | null;
  network: SchoolNetwork | null;
}

export interface ClassItem {
  kind: 'turma';
  id: string;
  label: string;
  name: string;
  schoolId: string;
  schoolName: string;
  schoolYear: number;
  gradeLevel: string | null;
  shift: ClassShift | null;
}

export interface StudentItem {
  kind: 'aluno';
  id: string;
  label: string;
  fullName: string;
  registrationCode: string | null;
  schoolId: string;
  classId: string;
  className: string;
}

export interface LessonItem {
  kind: 'aula';
  id: string;
  label: string;
  date: string;
  sequence: number;
  topic: string | null;
  status: LessonStatus;
  assignmentId: string;
  classId: string;
}

export interface AssessmentItem {
  kind: 'avaliacao';
  id: string;
  label: string;
  title: string;
  date: string | null;
  time: string | null;
  maxScore: number;
  weight: number;
  termName: string;
  assignmentId: string;
  schoolId: string;
  schoolYear: number;
}

export type Item = SchoolItem | ClassItem | StudentItem | LessonItem | AssessmentItem;

/** Turma (para aluno) ou turma + disciplina (para aula e avaliação). */
export interface Scope {
  id: string;
  classId: string;
  className: string;
  schoolId: string;
  schoolYear: number;
  subjectName: string | null;
  label: string;
}

export interface ManageDraft {
  kind?: Kind;
  scope?: Scope | null;
  item?: Item;
}

export const manageDraft = (draft: Draft) => draft as ManageDraft;

type Executor = CommandContext['db'] | Transaction;

/** Lista de UUIDs como literal de array do Postgres (o Drizzle expandiria um array JS em vários parâmetros). */
export const uuidArray = (ids: readonly string[]) => `{${ids.join(',')}}`;

// ---------------------------------------------------------------------------
// Consultas (sempre do professor)

export async function teacherSchools(db: Executor, actorId: string, onlySchoolId?: string | null): Promise<SchoolItem[]> {
  const rows = await queryRows<{ id: string; name: string; city: string | null; state: string | null; network: SchoolNetwork | null }>(db, sql`
    select s.id, s.name, s.city, s.state, s.network
      from public.school_memberships m
      join public.schools s on s.id = m.school_id and s.deleted_at is null
     where m.user_id = ${actorId} and m.status = 'active'
       ${onlySchoolId ? sql`and s.id = ${onlySchoolId}::uuid` : sql``}
     order by s.name
  `);
  return rows.map((r) => ({ kind: 'escola', ...r, label: r.name }));
}

async function classItems(ctx: CommandContext): Promise<ClassItem[]> {
  const refs = await teacherClasses(ctx);
  if (!refs.length) return [];
  const details = await queryRows<{ id: string; grade_level: string | null; shift: ClassShift | null }>(ctx.db, sql`
    select id, grade_level, shift from public.classes where id = any(${uuidArray(refs.map((r) => r.id))}::uuid[])
  `);
  const byId = new Map(details.map((d) => [d.id, d]));
  return refs.map((r) => ({
    kind: 'turma',
    id: r.id,
    label: r.label,
    name: r.name,
    schoolId: r.schoolId,
    schoolName: r.schoolName,
    schoolYear: r.schoolYear,
    gradeLevel: byId.get(r.id)?.grade_level ?? null,
    shift: byId.get(r.id)?.shift ?? null,
  }));
}

/** Alunos ativos de uma turma. */
export async function studentItems(db: Executor, scope: Pick<Scope, 'classId' | 'className' | 'schoolId'>): Promise<StudentItem[]> {
  const rows = await queryRows<{ id: string; full_name: string; registration_code: string | null }>(db, sql`
    select s.id, s.full_name, s.registration_code
      from public.enrollments e
      join public.students s on s.id = e.student_id and s.deleted_at is null
     where e.class_id = ${scope.classId} and e.status = 'active'
     order by s.full_name
  `);
  return rows.map((r) => ({
    kind: 'aluno',
    id: r.id,
    label: r.registration_code ? `${r.full_name} (${r.registration_code})` : r.full_name,
    fullName: r.full_name,
    registrationCode: r.registration_code,
    schoolId: scope.schoolId,
    classId: scope.classId,
    className: scope.className,
  }));
}

export const lessonLabel = (date: string, sequence: number, topic: string | null, status: LessonStatus) =>
  `${formatDateBr(date)} · ${ordinal(sequence)} aula${topic ? ` · ${topic}` : ''}${status === 'scheduled' ? ' (prevista)' : ''}`;

/** Aulas de uma turma/disciplina, das mais recentes para as mais antigas. */
export async function lessonItems(db: Executor, scope: Pick<Scope, 'id' | 'classId'>): Promise<LessonItem[]> {
  const rows = await queryRows<{ id: string; d: string; sequence: number; topic: string | null; status: LessonStatus }>(db, sql`
    select id, lesson_date::text as d, sequence::int as sequence, topic, status
      from public.lessons
     where teaching_assignment_id = ${scope.id} and status <> 'cancelled'
     order by lesson_date desc, sequence desc
  `);
  return rows.map((r) => ({
    kind: 'aula',
    id: r.id,
    label: lessonLabel(r.d, r.sequence, r.topic, r.status),
    date: r.d,
    sequence: r.sequence,
    topic: r.topic,
    status: r.status,
    assignmentId: scope.id,
    classId: scope.classId,
  }));
}

export const assessmentLabel = (title: string, date: string | null, time: string | null) =>
  `${title} · ${date ? `${formatDateBr(date, false)}${time ? ` às ${time}` : ''}` : 'sem data'}`;

export async function assessmentItems(db: Executor, scope: Pick<Scope, 'id' | 'schoolId' | 'schoolYear'>): Promise<AssessmentItem[]> {
  const rows = await queryRows<{
    id: string;
    title: string;
    d: string | null;
    t: string | null;
    max_score: number;
    weight: number;
    term_name: string;
  }>(db, sql`
    select a.id, a.title, a.assessment_date::text as d, to_char(a.assessment_time, 'HH24:MI') as t,
           a.max_score::float8 as max_score, a.weight::float8 as weight, t.name as term_name
      from public.assessments a
      join public.academic_terms t on t.id = a.term_id
     where a.teaching_assignment_id = ${scope.id}
     order by a.assessment_date desc nulls last, a.title
  `);
  return rows.map((r) => ({
    kind: 'avaliacao',
    id: r.id,
    label: assessmentLabel(r.title, r.d, r.t),
    title: r.title,
    date: r.d,
    time: r.t,
    maxScore: r.max_score,
    weight: r.weight,
    termName: r.term_name,
    assignmentId: scope.id,
    schoolId: scope.schoolId,
    schoolYear: scope.schoolYear,
  }));
}

/** Itens do tipo escolhido que o professor pode editar/excluir. */
export async function itemsOf(ctx: CommandContext, draft: ManageDraft): Promise<Item[]> {
  switch (draft.kind) {
    case 'escola':
      return teacherSchools(ctx.db, ctx.actorId, ctx.schoolId);
    case 'turma':
      return classItems(ctx);
    case 'aluno':
      return draft.scope ? studentItems(ctx.db, draft.scope) : [];
    case 'aula':
      return draft.scope ? lessonItems(ctx.db, draft.scope) : [];
    case 'avaliacao':
      return draft.scope ? assessmentItems(ctx.db, draft.scope) : [];
    default:
      return [];
  }
}

/** Relê o item no banco (ainda é do professor?) com os valores atuais. */
export async function reloadItem(ctx: CommandContext, draft: ManageDraft): Promise<Item | null> {
  const item = draft.item;
  if (!item) return null;
  // Sem o filtro da escola do topo: o item já foi escolhido e validado.
  const list = await itemsOf({ ...ctx, schoolId: item.kind === 'escola' ? null : ctx.schoolId }, draft);
  return list.find((i) => i.id === item.id) ?? null;
}

// ---------------------------------------------------------------------------
// Campos comuns: tipo, escopo e item

export function kindField(verb: string): CommandField {
  return {
    key: 'kind',
    question: () => `O que você quer **${verb}**?`,
    options: async () => [...KIND_OPTIONS],
    placeholder: 'Escola, turma, aluno, aula ou avaliação',
    async parse(raw) {
      const option = matchOption(raw, KIND_OPTIONS, KIND_SYNONYMS);
      return option
        ? { ok: true, value: option.value }
        : { ok: false, error: 'Escolha **Escola**, **Turma**, **Aluno**, **Aula** ou **Avaliação**.' };
    },
  };
}

/** Pula o campo sem perguntar (não se aplica a este tipo de item). */
export const NOT_APPLICABLE = { value: null, note: '' };

async function scopesOf(ctx: CommandContext, kind: Kind | undefined): Promise<Scope[]> {
  if (kind === 'aluno') {
    return (await teacherClasses(ctx)).map((c) => ({
      id: c.id,
      classId: c.id,
      className: c.name,
      schoolId: c.schoolId,
      schoolYear: c.schoolYear,
      subjectName: null,
      label: c.label,
    }));
  }
  if (kind === 'aula' || kind === 'avaliacao') {
    return (await teacherAssignments(ctx)).map((a) => ({
      id: a.id,
      classId: a.classId,
      className: a.className,
      schoolId: a.schoolId,
      schoolYear: a.schoolYear,
      subjectName: a.subjectName,
      label: a.label,
    }));
  }
  return [];
}

export const scopeField: CommandField = {
  key: 'scope',
  question: (draft) => (manageDraft(draft).kind === 'aluno' ? 'De qual **turma** é o aluno?' : 'De qual **turma e disciplina**?'),
  options: async (draft, ctx) => (await scopesOf(ctx, manageDraft(draft).kind)).map((s) => ({ value: s.label, label: s.label })),
  async autofill(draft, ctx) {
    const kind = manageDraft(draft).kind;
    if (kind !== 'aluno' && kind !== 'aula' && kind !== 'avaliacao') return NOT_APPLICABLE;
    const list = await scopesOf(ctx, kind);
    if (list.length === 0) return { abort: noClassesMessage(ctx), suggestions: ['/cadastrar-turma'] };
    return list.length === 1 ? { value: list[0], note: `Turma: **${list[0]!.label}**.` } : null;
  },
  async parse(raw, draft, ctx) {
    const list = await scopesOf(ctx, manageDraft(draft).kind);
    const option = matchOption(raw, list.map((s) => ({ value: s.id, label: s.label })));
    const found = option && list.find((s) => s.id === option.value);
    return found ? { ok: true, value: found } : { ok: false, error: 'Não encontrei essa turma entre as suas. Escolha uma da lista.' };
  },
};

const EMPTY_MESSAGES: Record<Kind, (draft: ManageDraft, ctx: CommandContext) => string> = {
  escola: () => 'Você não tem nenhuma escola cadastrada.',
  turma: (_d, ctx) => noClassesMessage(ctx),
  aluno: (d) => `A turma **${d.scope?.className}** não tem alunos ativos.`,
  aula: (d) => `Não há aulas registradas em **${d.scope?.label}**.`,
  avaliacao: (d) => `Não há avaliações cadastradas em **${d.scope?.label}**.`,
};

const ITEM_QUESTIONS: Record<Kind, string> = {
  escola: 'Qual **escola**?',
  turma: 'Qual **turma**?',
  aluno: 'Qual **aluno**? Escolha na lista ou digite o nome (ou parte dele) ou a matrícula.',
  aula: 'Qual **aula**? Escolha na lista (as mais recentes) ou digite a data.',
  avaliacao: 'Qual **avaliação**?',
};

/**
 * Campo do item. Escola/turma únicas são escolhidas sozinhas (aluno, aula e
 * avaliação sempre são escolhidos pelo professor). `guard` impede o comando
 * antes da escolha (ex.: excluir a única escola).
 */
export function itemField(options: { guard?: (draft: ManageDraft, ctx: CommandContext, items: Item[]) => Promise<string | null> } = {}): CommandField {
  return {
    key: 'item',
    question: (draft) => ITEM_QUESTIONS[manageDraft(draft).kind ?? 'escola'],
    options: async (draft, ctx) => (await itemsOf(ctx, manageDraft(draft))).slice(0, 12).map((i) => ({ value: i.label, label: i.label })),
    placeholder: undefined,
    async autofill(draft, ctx) {
      const d = manageDraft(draft);
      const items = await itemsOf(ctx, d);
      if (items.length === 0) {
        const suggestions = d.kind === 'aula' ? ['/cadastrar-aula'] : d.kind === 'avaliacao' ? ['/cadastrar-avaliacao'] : d.kind === 'aluno' ? ['/cadastrar-alunos'] : [];
        return { abort: EMPTY_MESSAGES[d.kind ?? 'escola'](d, ctx), suggestions };
      }
      const blocked = await options.guard?.(d, ctx, items);
      if (blocked) return { abort: blocked };
      if ((d.kind === 'escola' || d.kind === 'turma') && items.length === 1) {
        return { value: items[0], note: `${KIND_LABELS[d.kind]}: **${items[0]!.label}**.` };
      }
      return null;
    },
    async parse(raw, draft, ctx) {
      const d = manageDraft(draft);
      const items = await itemsOf(ctx, d);

      if (d.kind === 'aluno') {
        const students = items as StudentItem[];
        const byLabel = matchOption(raw, students.map((s) => ({ value: s.id, label: s.label })));
        if (byLabel) return { ok: true, value: students.find((s) => s.id === byLabel.value) };
        const match = matchRosterStudent(raw, students);
        return match.ok ? { ok: true, value: match.student } : { ok: false, error: match.error.charAt(0).toUpperCase() + match.error.slice(1) };
      }

      const option = matchOption(raw, items.map((i) => ({ value: i.id, label: i.label })));
      if (option) return { ok: true, value: items.find((i) => i.id === option.value) };

      if (d.kind === 'aula' && d.scope) {
        // Data digitada ("25/11", "ontem"): basta se houver uma aula só nesse dia.
        const date = parseDate(raw, todayIso(ctx.now));
        if (date) {
          const sameDay = (items as LessonItem[]).filter((l) => l.date === date);
          if (sameDay.length === 1) return { ok: true, value: sameDay[0] };
          if (sameDay.length > 1) {
            return { ok: false, error: `Há ${plural(sameDay.length, 'aula', 'aulas')} em ${formatDateBr(date)}. Escolha qual na lista:\n\n${sameDay.map((l) => `- ${l.label}`).join('\n')}` };
          }
          const all = await lessonsOn(ctx.db, d.scope.id, date);
          if (all.length === 0) return { ok: false, error: `Não há aula registrada em ${formatDateBr(date)} nessa turma.` };
        }
      }
      return { ok: false, error: 'Não encontrei esse item. Escolha um da lista.' };
    },
  };
}

// ---------------------------------------------------------------------------
// Descrição do item (confirmações)

export function describeItem(item: Item): { title: string; rows: [string, string][] } {
  switch (item.kind) {
    case 'escola':
      return {
        title: `a escola **${item.name}**`,
        rows: [
          ['Nome', item.name],
          ['Cidade', item.city ?? '—'],
          ['UF', item.state ?? '—'],
          ['Rede', item.network ? NETWORK_LABELS[item.network] : '—'],
        ],
      };
    case 'turma':
      return {
        title: `a turma **${item.name}** (${item.schoolYear})`,
        rows: [
          ['Turma', `${item.name} (${item.schoolYear})`],
          ['Escola', item.schoolName],
          ['Série/ano', item.gradeLevel ?? '—'],
          ['Turno', shiftLabel(item.shift) ?? '—'],
        ],
      };
    case 'aluno':
      return {
        title: `**${item.fullName}**`,
        rows: [
          ['Aluno', item.fullName],
          ['Matrícula', item.registrationCode ?? '—'],
          ['Turma', item.className],
        ],
      };
    case 'aula':
      return {
        title: `a aula de **${formatDateBr(item.date)}**`,
        rows: [
          ['Data', `${formatDateBr(item.date)} · ${ordinal(item.sequence)} aula`],
          ['Conteúdo', item.topic ?? '—'],
          ['Situação', item.status === 'scheduled' ? 'Prevista' : 'Dada'],
        ],
      };
    case 'avaliacao':
      return {
        title: `a avaliação **${item.title}**`,
        rows: [
          ['Avaliação', item.title],
          ['Data', item.date ? `${formatDateBr(item.date)}${item.time ? ` às ${item.time}` : ''}` : '—'],
          ['Bimestre', item.termName],
          ['Nota máxima', formatScore(item.maxScore)],
          ['Peso', formatScore(item.weight)],
        ],
      };
  }
}

/** "Turma 7º A · 2026", "Aluno Ana (EX-01)"; escola cujo nome já começa com "Escola" fica sem prefixo. */
export function itemPhrase(item: Item): string {
  if (item.kind === 'escola' && normalize(item.label).startsWith('escola')) return item.label;
  return `${KIND_LABELS[item.kind]} ${item.label}`;
}

export const table = (header: string[], rows: string[][]) =>
  [`| ${header.join(' | ')} |`, `| ${header.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

/** Compara textos ignorando acento, caixa e espaços extras. */
export const sameText = (a: string, b: string) => normalize(a) === normalize(b);
