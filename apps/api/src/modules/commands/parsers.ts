import type { CommandOption } from '@planejai/shared';

/**
 * Interpretação das respostas digitadas nos comandos `/`.
 * Tudo determinístico e local: nenhuma resposta passa por LLM.
 */

/** Minúsculo, sem acento, espaços colapsados. */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Remove espaços extras sem alterar maiúsculas/acentos (valor que será gravado). */
export function cleanText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

const SKIP_WORDS = new Set(['pular', 'pula', 'pule', 'nenhum', 'nenhuma', 'sem', 'nao', 'nao sei', '-']);
const YES_WORDS = new Set(['confirmar', 'confirmo', 'confirma', 'sim', 's', 'ok', 'pode', 'pode gravar', 'gravar']);
const NO_WORDS = new Set(['cancelar', 'cancela', 'nao', 'n']);

export const isSkip = (text: string) => SKIP_WORDS.has(normalize(text));
export const isYes = (text: string) => YES_WORDS.has(normalize(text));
export const isNo = (text: string) => NO_WORDS.has(normalize(text));

/**
 * Encontra a opção escolhida: pelo número da lista ("2"), pelo valor ou rótulo
 * exatos (sem acento/caixa), por sinônimo, ou por trecho que identifique uma única opção.
 */
export function matchOption(
  raw: string,
  options: readonly CommandOption[],
  synonyms: Record<string, string> = {},
): CommandOption | null {
  const text = normalize(raw);
  if (!text) return null;

  if (/^\d{1,2}$/.test(text)) {
    const byIndex = options[Number(text) - 1];
    // Só usa o índice se nenhuma opção tiver exatamente esse texto (ex.: ano "2027").
    if (byIndex && !options.some((o) => normalize(o.value) === text)) return byIndex;
  }

  const exact = options.find((o) => normalize(o.value) === text || normalize(o.label) === text);
  if (exact) return exact;

  const synonym = synonyms[text];
  if (synonym) {
    const found = options.find((o) => o.value === synonym);
    if (found) return found;
  }

  if (text.length >= 3) {
    const partial = options.filter((o) => normalize(o.label).includes(text));
    if (partial.length === 1) return partial[0]!;
  }
  return null;
}

/** Ano letivo com 4 dígitos entre 2000 e 2100. */
export function parseSchoolYear(raw: string): number | null {
  const text = normalize(raw);
  if (!/^\d{4}$/.test(text)) return null;
  const year = Number(text);
  return year >= 2000 && year <= 2100 ? year : null;
}

/** "7º A" → "7º ano"; "1ª série B" → "1ª série". `null` se o nome não começar com número. */
export function inferGradeLevel(className: string): string | null {
  const text = cleanText(className);
  const serie = /^(\d{1,2})\s*[ªa°]?\s*s[ée]rie\b/i.exec(text);
  if (serie) return `${serie[1]}ª série`;
  const ano = /^(\d{1,2})\s*[ºo°]?(?:\s*ano)?\b/i.exec(text);
  if (ano) return `${ano[1]}º ano`;
  return null;
}

/** Data de hoje (`AAAA-MM-DD`) no fuso do professor. */
export function todayIso(now: Date, timeZone = 'America/Sao_Paulo'): string {
  // en-CA formata como AAAA-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

const toIso = (d: Date) => d.toISOString().slice(0, 10);
const fromIso = (iso: string) => new Date(`${iso}T12:00:00Z`);

/** Soma dias a uma data `AAAA-MM-DD`. */
export function addDays(iso: string, days: number): string {
  const d = fromIso(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return toIso(d);
}

const WEEKDAYS = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado'];
const WEEKDAY_LABELS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

/** `2026-11-25` → `25/11/2026 (qua)`. */
export function formatDateBr(iso: string, withWeekday = true): string {
  const [y, m, d] = iso.split('-');
  const weekday = WEEKDAY_LABELS[fromIso(iso).getUTCDay()];
  return `${d}/${m}/${y}${withWeekday ? ` (${weekday})` : ''}`;
}

/**
 * Data digitada pelo professor → `AAAA-MM-DD`.
 * Aceita "hoje", "ontem", "anteontem", "amanhã", dia da semana ("segunda" = a mais
 * recente, contando hoje), "25/11", "25/11/2026", "25/11/26", "25-11" e "2026-11-25".
 */
export function parseDate(raw: string, today: string): string | null {
  const text = normalize(raw).replace(/^(dia|em|no|na)\s+/, '').replace(/-feira$/, '').replace(/ feira$/, '');
  const relative: Record<string, number> = { hoje: 0, ontem: -1, anteontem: -2, amanha: 1 };
  if (text in relative) return addDays(today, relative[text]!);

  const weekday = WEEKDAYS.findIndex((w) => text === w || text === w.slice(0, 3));
  if (weekday >= 0) {
    const diff = (fromIso(today).getUTCDay() - weekday + 7) % 7;
    return addDays(today, -diff);
  }

  let y: number;
  let m: number;
  let d: number;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  const br = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2}|\d{4}))?$/.exec(text);
  if (iso) {
    [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  } else if (br) {
    d = Number(br[1]);
    m = Number(br[2]);
    y = br[3] ? Number(br[3].length === 2 ? `20${br[3]}` : br[3]) : Number(today.slice(0, 4));
  } else {
    return null;
  }

  const date = new Date(Date.UTC(y, m - 1, d, 12));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  // "20/12" digitado em janeiro é dezembro passado, não daqui a 11 meses.
  if (br && !br[3] && toIso(date) > addDays(today, 60)) return parseDate(`${d}/${m}/${y - 1}`, today);
  return toIso(date);
}

/** Horário digitado ("8h", "8", "08:00", "8:30", "14h30", "14 h 30") → `HH:MM`. */
export function parseTime(raw: string): string | null {
  const text = normalize(raw).replace(/^(as|a partir das)\s+/, '').replace(/\s+/g, '');
  const match = /^(\d{1,2})(?:(?:h|:)(\d{2})?|h(?:oras?)?)?(?:min)?$/.exec(text);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = match[2] ? Number(match[2]) : 0;
  if (hours > 23 || minutes > 59) return null;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

export interface AbsenceLine {
  line: number;
  /** Nome (completo ou parcial) ou matrícula do aluno. */
  who: string;
  justified: boolean;
}

const NOBODY = new Set(['ninguem', 'ninguem faltou', 'nenhum', 'nenhuma', 'nenhuma falta', 'sem faltas', 'todos presentes', 'todos vieram', 'todos']);
const JUSTIFIED = new Set(['justificada', 'justificado', 'justificativa', 'justif', 'j', 'atestado', 'falta justificada', 'com atestado']);

/** "ninguém faltou" / "todos presentes": chamada sem faltas. */
export const isNobody = (text: string) => NOBODY.has(normalize(text).replace(/[.!]$/, ''));

/**
 * Quem faltou: um aluno por linha (ou separados por vírgula numa linha só).
 * Falta justificada: `Nome; justificada` (também aceita "(justificada)", "- atestado").
 */
export function parseAbsenceLines(
  raw: string,
  max: number,
): { ok: true; lines: AbsenceLine[] } | { ok: false; errors: string[] } {
  const text = raw.replace(/\r\n?/g, '\n').trim();
  const chunks = text.includes('\n') ? text.split('\n') : text.split(/,\s*/);

  const lines: AbsenceLine[] = [];
  const errors: string[] = [];
  chunks.forEach((chunk, index) => {
    const line = index + 1;
    const content = chunk.replace(/^\s*(?:\d{1,3}\s*[.)]\s+|[-*•–]\s+)/, '').trim();
    if (!content) return;
    const match = /^(.+?)\s*(?:[;\t]|\s[-–]\s|\()\s*([^)]*)\)?\s*$/u.exec(content);
    let who = cleanText(match ? match[1]! : content);
    let extra = match ? normalize(match[2]!) : '';
    // "Pedro justificada" (sem separador).
    const trailing = /\s+(justificad[ao])$/i.exec(who);
    if (!extra && trailing) {
      who = who.slice(0, trailing.index);
      extra = 'justificada';
    }
    if (extra && !JUSTIFIED.has(extra)) {
      errors.push(`Linha ${line}: depois do nome, só "justificada" é aceito (ex.: Pedro Henrique; justificada).`);
      return;
    }
    if (!/\p{L}/u.test(who) && !/\d/.test(who)) {
      errors.push(`Linha ${line}: informe o nome ou a matrícula do aluno.`);
      return;
    }
    lines.push({ line, who, justified: Boolean(extra) });
  });

  if (errors.length === 0 && lines.length === 0) errors.push('Não encontrei nenhum aluno. Se ninguém faltou, responda "ninguém".');
  if (lines.length > max) errors.push(`São ${lines.length} alunos; envie no máximo ${max} por vez.`);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, lines };
}

/** Ano corrente no fuso do professor (evita virar o ano às 21h do dia 31/12 em UTC). */
export function currentYear(now: Date, timeZone = 'America/Sao_Paulo'): number {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric' }).format(now));
}

export interface StudentLine {
  /** Linha da lista enviada (1 = primeira), para apontar erros. */
  line: number;
  fullName: string;
  registrationCode: string | null;
}

/**
 * Lista de alunos colada ou digitada: um por linha (ou separados por vírgula, numa linha só).
 * Matrícula opcional após `;`, tabulação (colar do Excel) ou ` - `.
 * Numeração e marcadores ("1.", "2)", "-", "•") são ignorados.
 */
export function parseStudentList(
  raw: string,
  max: number,
): { ok: true; students: StudentLine[] } | { ok: false; errors: string[] } {
  const text = raw.replace(/\r\n?/g, '\n').trim();
  const chunks = text.includes('\n') ? text.split('\n') : text.split(',');

  const students: StudentLine[] = [];
  const errors: string[] = [];
  chunks.forEach((chunk, index) => {
    const line = index + 1;
    const content = chunk.replace(/^\s*(?:\d{1,3}\s*[.)\-–]\s+|[-*•–]\s+)/, '').trim();
    if (!content) return;

    const [namePart = '', codePart = '', ...extra] = content.split(/\t|;|\s+[-–]\s+/);
    const fullName = cleanText(namePart);
    const code = cleanText(codePart);

    if (extra.some((e) => e.trim())) errors.push(`Linha ${line}: use só "Nome; matrícula".`);
    else if (fullName.length < 2 || fullName.length > 120) errors.push(`Linha ${line}: o nome deve ter entre 2 e 120 caracteres.`);
    else if (!/\p{L}/u.test(fullName)) errors.push(`Linha ${line}: "${fullName}" não parece um nome.`);
    else if (/\d/.test(fullName)) errors.push(`Linha ${line}: "${fullName}" tem números. Se for a matrícula, separe com ";" (ex.: Ana Souza; JF-0101).`);
    else if (code.length > 30) errors.push(`Linha ${line}: a matrícula deve ter até 30 caracteres.`);
    else students.push({ line, fullName, registrationCode: code || null });
  });

  if (errors.length === 0 && students.length === 0) errors.push('Não encontrei nenhum nome na lista.');
  if (students.length > max) errors.push(`São ${students.length} alunos; envie no máximo ${max} por vez.`);

  const seenNames = new Map<string, number>();
  const seenCodes = new Map<string, number>();
  for (const s of students) {
    const name = normalize(s.fullName);
    const first = seenNames.get(name);
    if (first !== undefined) errors.push(`Linhas ${first} e ${s.line}: "${s.fullName}" está repetido na lista.`);
    else seenNames.set(name, s.line);

    if (s.registrationCode) {
      const code = normalize(s.registrationCode);
      const firstCode = seenCodes.get(code);
      if (firstCode !== undefined) errors.push(`Linhas ${firstCode} e ${s.line}: a matrícula ${s.registrationCode} está repetida.`);
      else seenCodes.set(code, s.line);
    }
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, students };
}

/** "7,5" / "7.5" / "10" → número (até 2 casas). `null` se não for nota. */
export function parseScore(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d{1,4}(?:[.,]\d{1,2})?$/.test(text)) return null;
  return Number(text.replace(',', '.'));
}

/** 7.5 → "7,5" (formato brasileiro). */
export function formatScore(score: number): string {
  return score.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
}

export interface GradeLine {
  line: number;
  /** Nome (completo ou parcial) ou matrícula do aluno. */
  who: string;
  score: number;
}

/**
 * Notas digitadas ou coladas: um aluno por linha, nota no fim
 * ("Pedro Henrique; 7,5", "Ana 8", "JF-0003 6.5"). Numa linha só, várias
 * entradas podem vir separadas por vírgula + espaço ("Pedro 7,5, Ana 8").
 */
export function parseGradeLines(
  raw: string,
  max: number,
): { ok: true; lines: GradeLine[] } | { ok: false; errors: string[] } {
  const text = raw.replace(/\r\n?/g, '\n').trim();
  const chunks = text.includes('\n') ? text.split('\n') : text.split(/,\s+(?=\p{L})/u);

  const lines: GradeLine[] = [];
  const errors: string[] = [];
  chunks.forEach((chunk, index) => {
    const line = index + 1;
    const content = chunk.replace(/^\s*(?:\d{1,3}\s*[.)]\s+|[-*•–]\s+)/, '').trim();
    if (!content) return;
    const match = /^(.+?)\s*[;:=\t–-]?\s*(\d{1,4}(?:[.,]\d{1,2})?)$/u.exec(content);
    const score = match ? parseScore(match[2]!) : null;
    const who = match ? cleanText(match[1]!) : '';
    if (!match || score === null || !/\p{L}/u.test(who)) {
      errors.push(`Linha ${line}: informe o aluno e a nota no fim (ex.: Pedro Henrique; 7,5).`);
      return;
    }
    lines.push({ line, who, score });
  });

  if (errors.length === 0 && lines.length === 0) errors.push('Não encontrei nenhuma nota.');
  if (lines.length > max) errors.push(`São ${lines.length} notas; envie no máximo ${max} por vez.`);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, lines };
}

export interface RosterStudent {
  id: string;
  fullName: string;
  registrationCode: string | null;
}

const NAME_STOPWORDS = new Set(['de', 'da', 'do', 'das', 'dos', 'e']);
const nameTokens = (text: string) => normalize(text).split(/[^\p{L}\p{N}-]+/u).filter((t) => t && !NAME_STOPWORDS.has(t));

/**
 * Acha o aluno da turma por matrícula, nome completo ou partes do nome
 * ("Pedro", "Bea Nog"): cada parte digitada precisa iniciar uma parte do nome.
 */
export function matchRosterStudent<T extends RosterStudent>(
  who: string,
  roster: readonly T[],
): { ok: true; student: T } | { ok: false; error: string } {
  const text = normalize(who);
  const byCode = roster.find((s) => s.registrationCode && normalize(s.registrationCode) === text);
  if (byCode) return { ok: true, student: byCode };

  const exact = roster.filter((s) => normalize(s.fullName) === text);
  if (exact.length === 1) return { ok: true, student: exact[0]! };

  const wanted = nameTokens(who);
  const candidates = roster.filter((s) => {
    const parts = nameTokens(s.fullName);
    return wanted.length > 0 && wanted.every((w) => parts.some((p) => p.startsWith(w)));
  });
  if (candidates.length === 1) return { ok: true, student: candidates[0]! };
  if (candidates.length > 1) {
    return { ok: false, error: `"${who}" pode ser ${candidates.map((c) => `**${c.fullName}**`).join(' ou ')}. Use o nome completo.` };
  }
  return { ok: false, error: `não encontrei "${who}" na turma.` };
}
