import { CLASS_SHIFT_LABELS, CLASS_SHIFTS, SCHOOL_NETWORKS, type ClassShift, type CommandOption } from '@planejai/shared';
import { sql } from 'drizzle-orm';
import { getPgError, PG_ERROR } from '../../db/pg-errors';
import { queryRows } from '../../db/query';
import { withTx, type Transaction } from '../../db/transaction';
import { inferAssessmentType } from './create-assessment.command';
import { CommandAbortError, CommandFieldError, type CommandContext, type CommandDefinition, type Draft } from './engine';
import { markMissingAsPresent, nextSequence, ordinal } from './lessons';
import {
  describeItem,
  itemField,
  itemPhrase,
  KIND_LABELS,
  kindField,
  manageDraft,
  NETWORK_LABELS,
  reloadItem,
  sameText,
  scopeField,
  shiftLabel,
  table,
  teacherSchools,
  type AssessmentItem,
  type ClassItem,
  type Item,
  type Kind,
  type LessonItem,
  type SchoolItem,
  type StudentItem,
} from './manage';
import { addDays, cleanText, formatDateBr, formatScore, matchOption, normalize, parseDate, parseScore, parseTime, todayIso } from './parsers';
import { schoolTerms } from './terms';

/**
 * `/editar`: corrige um dado já cadastrado (escola, turma, aluno, aula ou avaliação).
 * Um campo por vez, com "antes → depois" na confirmação. Chamadas e notas continuam
 * sendo corrigidas pelos próprios comandos (`/cadastrar-falta`, `/lancar-nota`).
 */

/** Novo valor validado. `value` é o que vai para o banco; `display`, o que aparece na confirmação. */
interface NewValue {
  value: string | number | null;
  display: string;
  /** Aula: nova posição no dia e se passa de prevista para dada. */
  sequence?: number;
  becomesTaught?: boolean;
  /** Avaliação: bimestre deduzido da nova data. */
  termOrdinal?: number;
  termName?: string;
}

type Parsed = { ok: true; value: NewValue; note?: string } | { ok: false; error: string };

interface Attribute<T extends Item> {
  key: string;
  label: string;
  /** Pode ficar em branco ("Deixar em branco"). */
  clearable?: boolean;
  current(item: T): string | null;
  hint?: string;
  options?(item: T): CommandOption[];
  parse(raw: string, item: T, ctx: CommandContext): Promise<Parsed>;
  apply(tx: Transaction, item: T, value: NewValue, ctx: CommandContext): Promise<void>;
}

const CLEAR_LABEL = 'Deixar em branco';
const CLEAR_WORDS = new Set(['deixar em branco', 'em branco', 'branco', 'apagar', 'limpar', 'nenhum', 'nenhuma', 'sem', '-', 'vazio']);
const isClear = (raw: string) => CLEAR_WORDS.has(normalize(raw));

const unchanged = (label: string) => ({ ok: false as const, error: `Esse já é o valor atual de **${label.toLowerCase()}**. Informe um valor diferente ou digite \`/cancelar\`.` });
const ok = (value: string | number | null, display?: string, extra: Partial<NewValue> = {}, note?: string): Parsed => ({
  ok: true,
  value: { value, display: display ?? (value === null ? '—' : String(value)), ...extra },
  ...(note ? { note } : {}),
});

/** Texto livre com limite de tamanho, comparado ao atual. */
function textValue(raw: string, label: string, current: string | null, max: number, min = 1): Parsed {
  const text = cleanText(raw);
  if (text.length < min || text.length > max) return { ok: false, error: `${label} deve ter entre ${min} e ${max} caracteres.` };
  if (current !== null && text === current) return unchanged(label);
  return ok(text);
}

// --- Escola -----------------------------------------------------------------

const NETWORK_OPTIONS: CommandOption[] = SCHOOL_NETWORKS.map((n) => ({ value: n, label: NETWORK_LABELS[n] }));

const updateSchool = (column: 'name' | 'city' | 'state' | 'network') => async (tx: Transaction, item: SchoolItem, v: NewValue) => {
  await tx.execute(sql`update public.schools set ${sql.identifier(column)} = ${v.value} where id = ${item.id}`);
};

const SCHOOL_ATTRIBUTES: Attribute<SchoolItem>[] = [
  {
    key: 'name',
    label: 'Nome',
    current: (s) => s.name,
    async parse(raw, s, ctx) {
      const parsed = textValue(raw, 'O nome', s.name, 160, 2);
      if (!parsed.ok) return parsed;
      const name = String(parsed.value.value);
      const others = (await teacherSchools(ctx.db, ctx.actorId)).filter((o) => o.id !== s.id);
      if (others.some((o) => sameText(o.name, name))) return { ok: false, error: `Você já tem outra escola chamada **${name}**.` };
      return parsed;
    },
    apply: updateSchool('name'),
  },
  {
    key: 'city',
    label: 'Cidade',
    clearable: true,
    current: (s) => s.city,
    parse: async (raw, s) => textValue(raw, 'A cidade', s.city, 80, 2),
    apply: updateSchool('city'),
  },
  {
    key: 'state',
    label: 'UF',
    clearable: true,
    current: (s) => s.state,
    hint: 'Use a sigla com 2 letras (ex.: SP).',
    async parse(raw, s) {
      const uf = raw.trim().toUpperCase();
      if (!/^[A-Z]{2}$/.test(uf)) return { ok: false, error: 'Use a sigla do estado com 2 letras (ex.: SP).' };
      return uf === s.state ? unchanged('UF') : ok(uf);
    },
    apply: updateSchool('state'),
  },
  {
    key: 'network',
    label: 'Rede',
    clearable: true,
    current: (s) => (s.network ? NETWORK_LABELS[s.network] : null),
    options: () => [...NETWORK_OPTIONS],
    async parse(raw, s) {
      const option = matchOption(raw, NETWORK_OPTIONS, { particular: 'privada' });
      if (!option) return { ok: false, error: 'Escolha Municipal, Estadual, Privada ou Federal.' };
      return option.value === s.network ? unchanged('Rede') : ok(option.value, option.label);
    },
    apply: updateSchool('network'),
  },
];

// --- Turma ------------------------------------------------------------------

const SHIFT_OPTIONS: CommandOption[] = CLASS_SHIFTS.map((s) => ({ value: s, label: CLASS_SHIFT_LABELS[s] }));
const SHIFT_SYNONYMS: Record<string, ClassShift> = { matutino: 'morning', manha: 'morning', vespertino: 'afternoon', noturno: 'evening', 'tempo integral': 'full_time' };

const updateClass = (column: 'name' | 'grade_level' | 'shift') => async (tx: Transaction, item: ClassItem, v: NewValue) => {
  await tx.execute(sql`update public.classes set ${sql.identifier(column)} = ${v.value} where id = ${item.id}`);
};

async function classNameTaken(db: CommandContext['db'] | Transaction, item: ClassItem, name: string): Promise<boolean> {
  const rows = await queryRows<{ id: string }>(db, sql`
    select id from public.classes
     where school_id = ${item.schoolId} and school_year = ${item.schoolYear} and id <> ${item.id}
       and deleted_at is null and normalized_name = public.normalize_text(${name})
     limit 1
  `);
  return rows.length > 0;
}

const CLASS_ATTRIBUTES: Attribute<ClassItem>[] = [
  {
    key: 'name',
    label: 'Nome',
    current: (c) => c.name,
    hint: 'Ex.: 7º B, 1ª série A.',
    async parse(raw, c, ctx) {
      const parsed = textValue(raw, 'O nome', c.name, 60);
      if (!parsed.ok) return parsed;
      const name = String(parsed.value.value);
      if (await classNameTaken(ctx.db, c, name)) return { ok: false, error: `Já existe a turma **${name}** em ${c.schoolYear} nessa escola.` };
      return parsed;
    },
    async apply(tx, c, v) {
      if (await classNameTaken(tx, c, String(v.value))) throw new CommandFieldError('value', `Já existe a turma **${v.value}** em ${c.schoolYear} nessa escola.`);
      await updateClass('name')(tx, c, v);
    },
  },
  {
    key: 'gradeLevel',
    label: 'Série/ano escolar',
    clearable: true,
    current: (c) => c.gradeLevel,
    hint: 'Ex.: 7º ano.',
    parse: async (raw, c) => textValue(raw, 'A série', c.gradeLevel, 60),
    apply: updateClass('grade_level'),
  },
  {
    key: 'shift',
    label: 'Turno',
    clearable: true,
    current: (c) => shiftLabel(c.shift),
    options: () => [...SHIFT_OPTIONS],
    async parse(raw, c) {
      const option = matchOption(raw, SHIFT_OPTIONS, SHIFT_SYNONYMS);
      if (!option) return { ok: false, error: 'Escolha Manhã, Tarde, Noite ou Integral.' };
      return option.value === c.shift ? unchanged('Turno') : ok(option.value, option.label);
    },
    apply: updateClass('shift'),
  },
];

// --- Aluno ------------------------------------------------------------------

async function codeOwner(db: CommandContext['db'] | Transaction, item: StudentItem, code: string): Promise<string | null> {
  const [row] = await queryRows<{ full_name: string }>(db, sql`
    select full_name from public.students
     where school_id = ${item.schoolId} and id <> ${item.id} and deleted_at is null
       and lower(registration_code) = lower(${code})
     limit 1
  `);
  return row?.full_name ?? null;
}

const STUDENT_ATTRIBUTES: Attribute<StudentItem>[] = [
  {
    key: 'fullName',
    label: 'Nome',
    current: (s) => s.fullName,
    hint: 'Nome completo do aluno.',
    async parse(raw, s) {
      const parsed = textValue(raw, 'O nome', s.fullName, 120, 2);
      if (!parsed.ok) return parsed;
      const name = String(parsed.value.value);
      if (!/\p{L}/u.test(name) || /\d/.test(name)) return { ok: false, error: 'O nome deve ter só letras (a matrícula é outro campo).' };
      return parsed;
    },
    async apply(tx, s, v) {
      await tx.execute(sql`update public.students set full_name = ${v.value} where id = ${s.id}`);
    },
  },
  {
    key: 'registrationCode',
    label: 'Matrícula',
    clearable: true,
    current: (s) => s.registrationCode,
    async parse(raw, s, ctx) {
      const parsed = textValue(raw, 'A matrícula', s.registrationCode, 30);
      if (!parsed.ok) return parsed;
      const owner = await codeOwner(ctx.db, s, String(parsed.value.value));
      return owner ? { ok: false, error: `A matrícula **${parsed.value.value}** já é de **${owner}** nesta escola.` } : parsed;
    },
    async apply(tx, s, v) {
      if (v.value !== null) {
        const owner = await codeOwner(tx, s, String(v.value));
        if (owner) throw new CommandFieldError('value', `A matrícula **${v.value}** já é de **${owner}** nesta escola.`);
      }
      await tx.execute(sql`update public.students set registration_code = ${v.value} where id = ${s.id}`);
    },
  },
];

// --- Aula -------------------------------------------------------------------

const LESSON_DAYS_PAST = 400;
const LESSON_DAYS_FUTURE = 180;

const LESSON_ATTRIBUTES: Attribute<LessonItem>[] = [
  {
    key: 'date',
    label: 'Data',
    current: (l) => formatDateBr(l.date),
    options: () => [
      { value: 'hoje', label: 'Hoje' },
      { value: 'ontem', label: 'Ontem' },
    ],
    hint: 'Ex.: hoje, ontem, segunda, 25/11.',
    async parse(raw, l, ctx) {
      const today = todayIso(ctx.now);
      const date = parseDate(raw, today);
      if (!date) return { ok: false, error: 'Não entendi a data. Use, por exemplo, `hoje`, `ontem`, `segunda` ou `25/11/2026`.' };
      if (date === l.date) return unchanged('Data');
      if (date < addDays(today, -LESSON_DAYS_PAST) || date > addDays(today, LESSON_DAYS_FUTURE)) {
        return { ok: false, error: `A data ${formatDateBr(date)} está muito longe de hoje. Confira o dia, o mês e o ano.` };
      }
      if (l.status === 'taught' && date > today) {
        return { ok: false, error: 'Esta aula já foi dada (tem chamada), então não pode ir para uma data futura. Se ela ainda não aconteceu, exclua-a com `/excluir` e cadastre como prevista.' };
      }
      const sequence = await nextSequence(ctx.db, l.assignmentId, date);
      const becomesTaught = l.status === 'scheduled' && date <= today;
      const notes = [
        sequence > 1 ? `Já há aula nesse dia: esta passa a ser a **${ordinal(sequence)} aula** do dia.` : null,
        becomesTaught ? 'Como a nova data já chegou, a aula passa a **dada** e os alunos ativos ficam **presentes** (lance as faltas com `/cadastrar-falta`).' : null,
      ].filter(Boolean);
      return ok(date, `${formatDateBr(date)}${sequence > 1 ? ` · ${ordinal(sequence)} aula` : ''}`, { sequence, becomesTaught }, notes.join(' ') || undefined);
    },
    async apply(tx, l, v, ctx) {
      const date = String(v.value);
      const sequence = await nextSequence(tx, l.assignmentId, date);
      if (sequence > 20) throw new CommandFieldError('value', 'Esse dia já tem 20 aulas registradas nessa turma.');
      await tx.execute(sql`
        update public.lessons
           set lesson_date = ${date}::date, sequence = ${sequence},
               status = case when ${Boolean(v.becomesTaught)} then 'taught' else status end
         where id = ${l.id}
      `);
      if (v.becomesTaught) await markMissingAsPresent(tx, l.id, l.classId, ctx.actorId);
    },
  },
  {
    key: 'topic',
    label: 'Conteúdo',
    clearable: true,
    current: (l) => l.topic,
    hint: 'Ex.: Frações equivalentes.',
    parse: async (raw, l) => textValue(raw, 'O conteúdo', l.topic, 500),
    async apply(tx, l, v) {
      await tx.execute(sql`update public.lessons set topic = ${v.value} where id = ${l.id}`);
    },
  },
];

// --- Avaliação --------------------------------------------------------------

async function assessmentTitleTaken(db: CommandContext['db'] | Transaction, a: AssessmentItem, title: string): Promise<boolean> {
  const rows = await queryRows<{ id: string }>(db, sql`
    select id from public.assessments
     where teaching_assignment_id = ${a.assignmentId} and id <> ${a.id}
       and public.normalize_text(title) = public.normalize_text(${title})
     limit 1
  `);
  return rows.length > 0;
}

async function highestGrade(db: CommandContext['db'] | Transaction, assessmentId: string): Promise<number | null> {
  const [row] = await queryRows<{ max: number | null }>(db, sql`select max(score)::float8 as max from public.grades where assessment_id = ${assessmentId}`);
  return row?.max ?? null;
}

const scoreValue = (raw: string, label: string, current: number, max: number): Parsed => {
  const value = parseScore(raw);
  if (value === null || value <= 0 || value > max) return { ok: false, error: `Informe ${label} maior que zero e até ${max} (ex.: 10 ou 2,5).` };
  if (value === current) return unchanged(label === 'uma nota máxima' ? 'Nota máxima' : 'Peso');
  return ok(value, formatScore(value));
};

const ASSESSMENT_ATTRIBUTES: Attribute<AssessmentItem>[] = [
  {
    key: 'title',
    label: 'Nome',
    current: (a) => a.title,
    hint: 'Ex.: Prova 1, Trabalho de frações.',
    async parse(raw, a, ctx) {
      const parsed = textValue(raw, 'O nome', a.title, 120, 2);
      if (!parsed.ok) return parsed;
      const title = String(parsed.value.value);
      if (await assessmentTitleTaken(ctx.db, a, title)) return { ok: false, error: `Já existe outra avaliação chamada **${title}** nessa turma/disciplina.` };
      return parsed;
    },
    async apply(tx, a, v) {
      const title = String(v.value);
      if (await assessmentTitleTaken(tx, a, title)) throw new CommandFieldError('value', `Já existe outra avaliação chamada **${title}** nessa turma/disciplina.`);
      await tx.execute(sql`update public.assessments set title = ${title}, type = ${inferAssessmentType(title)} where id = ${a.id}`);
    },
  },
  {
    key: 'date',
    label: 'Data',
    current: (a) => (a.date ? formatDateBr(a.date) : null),
    hint: 'Ex.: sexta, 02/12.',
    async parse(raw, a, ctx) {
      const date = parseDate(raw, todayIso(ctx.now));
      if (!date) return { ok: false, error: 'Não entendi a data. Use, por exemplo, `hoje`, `sexta` ou `02/12/2026`.' };
      if (date === a.date) return unchanged('Data');
      if (Number(date.slice(0, 4)) !== a.schoolYear) return { ok: false, error: `A turma é do ano letivo ${a.schoolYear}; informe uma data desse ano.` };
      const { terms } = await schoolTerms(ctx.db, a.schoolId, a.schoolYear);
      const term = terms.find((t) => t.startsOn <= date && date <= t.endsOn);
      if (!term) return { ok: false, error: `A data ${formatDateBr(date)} não cai em nenhum bimestre cadastrado da escola. Informe outra data.` };
      const note = term.name !== a.termName ? `Com a nova data, a avaliação passa para o **${term.name}**.` : undefined;
      return ok(date, `${formatDateBr(date)} (${term.name})`, { termOrdinal: term.ordinal, termName: term.name }, note);
    },
    async apply(tx, a, v) {
      const [term] = await queryRows<{ id: string }>(tx, sql`
        select id from public.academic_terms where school_id = ${a.schoolId} and school_year = ${a.schoolYear} and ordinal = ${v.termOrdinal ?? 0}
      `);
      if (!term) throw new CommandFieldError('value', 'O bimestre dessa data não está mais cadastrado. Informe a data de novo.');
      await tx.execute(sql`update public.assessments set assessment_date = ${String(v.value)}::date, term_id = ${term.id} where id = ${a.id}`);
    },
  },
  {
    key: 'time',
    label: 'Horário',
    clearable: true,
    current: (a) => a.time,
    hint: 'Ex.: 8h, 10:30.',
    async parse(raw, a) {
      const time = parseTime(raw);
      if (!time) return { ok: false, error: 'Não entendi o horário. Use, por exemplo, `8h`, `10:30` ou `14h15`.' };
      return time === a.time ? unchanged('Horário') : ok(time);
    },
    async apply(tx, a, v) {
      await tx.execute(sql`update public.assessments set assessment_time = ${v.value}::time where id = ${a.id}`);
    },
  },
  {
    key: 'maxScore',
    label: 'Nota máxima',
    current: (a) => formatScore(a.maxScore),
    async parse(raw, a, ctx) {
      const parsed = scoreValue(raw, 'uma nota máxima', a.maxScore, 1000);
      if (!parsed.ok) return parsed;
      const highest = await highestGrade(ctx.db, a.id);
      if (highest !== null && highest > Number(parsed.value.value)) {
        return { ok: false, error: `Já há nota **${formatScore(highest)}** lançada nessa avaliação. A nota máxima não pode ficar abaixo dela: corrija as notas antes com \`/lancar-nota\`.` };
      }
      return parsed;
    },
    async apply(tx, a, v) {
      const highest = await highestGrade(tx, a.id);
      if (highest !== null && highest > Number(v.value)) throw new CommandFieldError('value', `Já há nota ${formatScore(highest)} lançada; a nota máxima não pode ficar abaixo dela.`);
      await tx.execute(sql`update public.assessments set max_score = ${v.value} where id = ${a.id}`);
    },
  },
  {
    key: 'weight',
    label: 'Peso',
    current: (a) => formatScore(a.weight),
    parse: async (raw, a) => scoreValue(raw, 'um peso', a.weight, 100),
    async apply(tx, a, v) {
      await tx.execute(sql`update public.assessments set weight = ${v.value} where id = ${a.id}`);
    },
  },
];

// ---------------------------------------------------------------------------

const ATTRIBUTES: Record<Kind, Attribute<Item>[]> = {
  escola: SCHOOL_ATTRIBUTES as Attribute<Item>[],
  turma: CLASS_ATTRIBUTES as Attribute<Item>[],
  aluno: STUDENT_ATTRIBUTES as Attribute<Item>[],
  aula: LESSON_ATTRIBUTES as Attribute<Item>[],
  avaliacao: ASSESSMENT_ATTRIBUTES as Attribute<Item>[],
};

interface EditDraft {
  attribute?: string;
  value?: NewValue;
}

const editDraft = (draft: Draft) => draft as EditDraft;

function attributeOf(draft: Draft): Attribute<Item> | null {
  const kind = manageDraft(draft).kind;
  const key = editDraft(draft).attribute;
  return (kind && ATTRIBUTES[kind].find((a) => a.key === key)) || null;
}

export const editCommand: CommandDefinition = {
  name: 'editar',
  intro: 'Vamos corrigir um dado já cadastrado. Digite `/cancelar` a qualquer momento para desistir.',
  again: 'Vamos **editar outro item**.',
  argsField: 'kind',
  confirmQuestion: 'Confira os dados. Posso salvar a alteração?',
  fields: [
    kindField('editar'),
    scopeField,
    itemField(),
    {
      key: 'attribute',
      question: (draft) => `O que você quer mudar em ${describeItem(manageDraft(draft).item!).title}?`,
      options: async (draft) => ATTRIBUTES[manageDraft(draft).kind ?? 'escola'].map((a) => ({ value: a.key, label: a.label })),
      async parse(raw, draft) {
        const list = ATTRIBUTES[manageDraft(draft).kind ?? 'escola'];
        const option = matchOption(raw, list.map((a) => ({ value: a.key, label: a.label })), { serie: 'gradeLevel', 'ano escolar': 'gradeLevel', estado: 'state', nota: 'maxScore', hora: 'time', titulo: 'title', codigo: 'registrationCode' });
        return option ? { ok: true, value: option.value } : { ok: false, error: `Escolha uma das opções: ${list.map((a) => `**${a.label}**`).join(', ')}.` };
      },
    },
    {
      key: 'value',
      question(draft) {
        const item = manageDraft(draft).item!;
        const attribute = attributeOf(draft)!;
        const current = attribute.current(item);
        return [
          `**${attribute.label}** atual: ${current ? `**${current}**` : '_em branco_'}.`,
          `Qual o novo valor?${attribute.hint ? ` ${attribute.hint}` : ''}${attribute.clearable ? ` Para apagar, responda **${CLEAR_LABEL}**.` : ''}`,
        ].join('\n\n');
      },
      options: async (draft) => {
        const item = manageDraft(draft).item!;
        const attribute = attributeOf(draft)!;
        const options = attribute.options?.(item) ?? [];
        return attribute.clearable && attribute.current(item) !== null ? [...options, { value: CLEAR_LABEL, label: CLEAR_LABEL }] : options;
      },
      async parse(raw, draft, ctx) {
        const item = manageDraft(draft).item!;
        const attribute = attributeOf(draft);
        if (!attribute) return { ok: false, error: 'Escolha antes o que mudar.' };
        if (isClear(raw)) {
          if (!attribute.clearable) return { ok: false, error: `**${attribute.label}** não pode ficar em branco.` };
          if (attribute.current(item) === null) return unchanged(attribute.label);
          return { ok: true, value: { value: null, display: '—' } satisfies NewValue };
        }
        return attribute.parse(raw, item, ctx);
      },
    },
  ],

  async confirmation(draft) {
    const item = manageDraft(draft).item!;
    const attribute = attributeOf(draft)!;
    const value = editDraft(draft).value!;
    const { title } = describeItem(item);
    return {
      details: [
        `Alterar ${title}:`,
        table(['Campo', 'Antes', 'Depois'], [[attribute.label, attribute.current(item) ?? '—', `**${value.display}**`]]),
      ].join('\n\n'),
      summary: `${itemPhrase(item)}: ${attribute.label.toLowerCase()} → ${value.display}`,
    };
  },

  async execute(draft, ctx) {
    const d = manageDraft(draft);
    const attribute = attributeOf(draft);
    const value = editDraft(draft).value;
    if (!d.item || !attribute || !value) throw new CommandAbortError('Faltaram dados para editar. Comece de novo com `/editar`.');

    // Relê fora da transação (o PGlite tem uma conexão só): o item continua seu e existe?
    const fresh = await reloadItem(ctx, d);
    if (!fresh) throw new CommandAbortError(`Não encontrei mais ${describeItem(d.item).title}: ele pode ter sido excluído. Nada foi alterado.`, ['/editar']);

    try {
      await withTx(ctx.db, { actorId: ctx.actorId, source: 'chat' }, (tx) => attribute.apply(tx, fresh, value, ctx));
    } catch (error) {
      const pg = getPgError(error);
      if (pg?.code === PG_ERROR.UNIQUE_VIOLATION) throw new CommandFieldError('value', 'Esse valor já está em uso por outro cadastro. Informe outro.');
      throw error;
    }

    const before = attribute.current(fresh) ?? '—';
    return {
      reply: `Pronto! ${itemPhrase(fresh).replace(fresh.label, `**${fresh.label}**`)} ${fresh.kind === 'aluno' ? 'atualizado' : 'atualizada'}: ${attribute.label.toLowerCase()} de ${before} para **${value.display}**.`,
      tools: [{ name: 'editar', label: `Editou ${KIND_LABELS[fresh.kind].toLowerCase()}`, summary: `${attribute.label}: ${before} → ${value.display}` }],
      suggestions: ['/editar'],
      result: { kind: fresh.kind, id: fresh.id, attribute: attribute.key },
    };
  },
};

