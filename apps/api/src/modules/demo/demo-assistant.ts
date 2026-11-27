import type { ChatToolCall, DemoChatRequest, DemoChatResponse, DemoDashboard } from '@planejai/shared';

/**
 * Assistente de DEMONSTRAÇÃO: interpreta a pergunta por regras simples e responde
 * com os dados do painel. Simula o fluxo que o Gemini fará com function calling
 * (ferramentas consultadas + confirmação de ações sensíveis), sem chamar nenhum LLM
 * e sem gravar nada. Será substituído pelo orquestrador real.
 */

type Student = DemoDashboard['students'][number];
type ClassInfo = DemoDashboard['classes'][number];

const DEFAULT_SUGGESTIONS = [
  'Quais aulas tenho hoje?',
  'Quais alunos precisam de atenção?',
  'Como está a frequência por turma?',
  'Quais notas estão pendentes?',
];

const STOPWORDS = new Set(['de', 'da', 'do', 'das', 'dos', 'e']);

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[º°ª]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const fmt1 = (n: number) => n.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmtPct = (n: number | null) => (n === null ? '—' : `${fmt1(n)}%`);
const fmtGrade = (n: number | null) => (n === null ? '—' : fmt1(n));
const fmtDate = (iso: string) => {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
};
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "7º A", "7a", "7 a", "7º ano A" → "7a". */
function classKey(text: string): string | null {
  const match = /(\d{1,2})\s*(?:o\s+|ano\s+)?([a-z])\b/.exec(normalize(text));
  return match ? `${match[1]}${match[2]}` : null;
}

function findClass(text: string, data: DemoDashboard): ClassInfo | null {
  const normalized = normalize(text);
  const pattern = /(\d{1,2})\s*(?:o\s+|ano\s+)?([a-z])\b/g;
  for (const match of normalized.matchAll(pattern)) {
    const key = `${match[1]}${match[2]}`;
    const cls = data.classes.find((c) => classKey(c.name) === key);
    if (cls) return cls;
  }
  return null;
}

type StudentMatch = { kind: 'none' } | { kind: 'one'; student: Student } | { kind: 'many'; students: Student[] };

function findStudent(text: string, data: DemoDashboard, cls: ClassInfo | null): StudentMatch {
  const words = new Set(normalize(text).split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOPWORDS.has(w)));
  const pool = cls ? data.students.filter((s) => s.classId === cls.id) : data.students;

  let best = 0;
  let matches: Student[] = [];
  for (const student of pool) {
    const tokens = normalize(student.fullName).split(' ').filter((t) => !STOPWORDS.has(t));
    let score = tokens.filter((t) => words.has(t)).length;
    if (student.registrationCode && words.has(normalize(student.registrationCode))) score += 5;
    if (score === 0) continue;
    if (score > best) {
      best = score;
      matches = [student];
    } else if (score === best) {
      matches.push(student);
    }
  }

  if (matches.length === 0) return { kind: 'none' };
  if (matches.length === 1) return { kind: 'one', student: matches[0]! };
  return { kind: 'many', students: matches };
}

function passingGradeFor(student: Student, data: DemoDashboard): number {
  return data.schools.find((s) => s.id === student.schoolId)?.passingGrade ?? 6;
}

function minAttendanceFor(schoolId: string, data: DemoDashboard): number {
  return data.schools.find((s) => s.id === schoolId)?.minAttendancePct ?? 75;
}

function table(headers: string[], rows: string[][]): string {
  const head = `| ${headers.join(' | ')} |`;
  const sep = `| ${headers.map(() => '---').join(' | ')} |`;
  return [head, sep, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
}

function reply(
  text: string,
  tools: ChatToolCall[],
  suggestions: string[] = DEFAULT_SUGGESTIONS,
  pendingAction: DemoChatResponse['pendingAction'] = null,
): DemoChatResponse {
  return { reply: text, tools, pendingAction, suggestions: suggestions.slice(0, 4), mode: 'demo' };
}

function ambiguity(students: Student[]): DemoChatResponse {
  const list = students.map((s) => `- **${s.fullName}** — ${s.className} (${s.schoolName})`).join('\n');
  return reply(
    `Encontrei ${students.length} alunos com esse nome. De qual deles você está falando?\n\n${list}`,
    [{ name: 'buscar_aluno', label: 'Buscou aluno pelo nome', summary: `${students.length} resultados` }],
    students.slice(0, 3).map((s) => `Como está ${s.fullName}?`),
  );
}

// ---------------------------------------------------------------------------
// Intenções
// ---------------------------------------------------------------------------

function todayLessons(data: DemoDashboard, cls: ClassInfo | null): DemoChatResponse {
  const lessons = cls ? data.todayLessons.filter((l) => l.classId === cls.id) : data.todayLessons;
  const tool = {
    name: 'listar_aulas_do_dia',
    label: 'Consultou a agenda de hoje',
    summary: plural(lessons.length, 'aula', 'aulas'),
  };
  if (lessons.length === 0) {
    return reply(
      `Não há aulas previstas para hoje (${fmtDate(data.today)})${cls ? ` no ${cls.name}` : ''}.`,
      [tool],
    );
  }
  const rows = lessons.map((l) => [
    l.startsAt && l.endsAt ? `${l.startsAt}–${l.endsAt}` : '—',
    l.className,
    l.subject,
    l.teacher,
    l.status === 'taught' ? 'Dada' : l.status === 'cancelled' ? 'Cancelada' : 'Prevista',
  ]);
  return reply(
    `Hoje (${fmtDate(data.today)}) ${lessons.length === 1 ? 'está prevista 1 aula' : `estão previstas ${lessons.length} aulas`}${cls ? ` no ${cls.name}` : ''}:\n\n${table(['Horário', 'Turma', 'Disciplina', 'Professor(a)', 'Status'], rows)}\n\nQuer que eu prepare a chamada de alguma delas?`,
    [tool],
    ['Registrar falta para Pedro Henrique hoje', 'Quais alunos precisam de atenção?', 'Como está a frequência por turma?'],
  );
}

function pendingGrades(data: DemoDashboard, cls: ClassInfo | null): DemoChatResponse {
  const items = data.assessments
    .filter((a) => !cls || a.classId === cls.id)
    .flatMap((a) => {
      const graded = new Set(a.scores.map((s) => s.studentId));
      return data.students
        .filter((s) => s.classId === a.classId && !graded.has(s.id))
        .map((s) => ({ assessment: a, student: s }));
    });
  const tool = {
    name: 'listar_notas_pendentes',
    label: 'Verificou notas não lançadas',
    summary: plural(items.length, 'pendência', 'pendências'),
  };
  if (items.length === 0) {
    return reply('Tudo em dia: não há notas pendentes nas avaliações cadastradas. ✅', [tool]);
  }
  const rows = items.map(({ assessment, student }) => [
    student.fullName,
    student.className,
    assessment.title,
    assessment.date ? fmtDate(assessment.date) : '—',
  ]);
  return reply(
    `Encontrei **${plural(items.length, 'nota pendente', 'notas pendentes')}**:\n\n${table(['Aluno', 'Turma', 'Avaliação', 'Data'], rows)}`,
    [tool],
    [`Lançar nota 7 para ${items[0]!.student.fullName.split(' ')[0]} no ${items[0]!.assessment.title}`, 'Como estão as notas do 7º A?'],
  );
}

function atRisk(data: DemoDashboard, cls: ClassInfo | null): DemoChatResponse {
  const pool = cls ? data.students.filter((s) => s.classId === cls.id) : data.students;
  const flagged = pool
    .map((s) => {
      const reasons: string[] = [];
      const minAtt = minAttendanceFor(s.schoolId, data);
      if (s.attendancePct !== null && s.attendancePct < minAtt) reasons.push(`frequência ${fmtPct(s.attendancePct)} (mín. ${fmt1(minAtt)}%)`);
      if (s.average !== null && s.average < passingGradeFor(s, data)) reasons.push(`média ${fmtGrade(s.average)} (mín. ${fmt1(passingGradeFor(s, data))})`);
      if (s.pendingGrades > 0) reasons.push(plural(s.pendingGrades, 'nota pendente', 'notas pendentes'));
      return { student: s, reasons };
    })
    .filter((x) => x.reasons.length > 0)
    .sort((a, b) => b.reasons.length - a.reasons.length || a.student.fullName.localeCompare(b.student.fullName));

  const tools: ChatToolCall[] = [
    { name: 'calcular_frequencia', label: 'Calculou a frequência dos alunos', summary: plural(pool.length, 'aluno', 'alunos') },
    { name: 'calcular_medias', label: 'Calculou as médias parciais', summary: 'conforme a política de cada escola' },
  ];

  if (flagged.length === 0) {
    return reply(`Nenhum aluno${cls ? ` do ${cls.name}` : ''} está abaixo dos critérios de frequência ou média no momento. 🎉`, tools);
  }
  const rows = flagged.map(({ student, reasons }) => [student.fullName, student.className, reasons.join('; ')]);
  return reply(
    `**${plural(flagged.length, 'aluno precisa', 'alunos precisam')} de atenção**${cls ? ` no ${cls.name}` : ''}:\n\n${table(['Aluno', 'Turma', 'Motivo'], rows)}\n\nOs critérios seguem a política de avaliação de cada escola (nota mínima e frequência mínima).`,
    tools,
    [`Como está ${flagged[0]!.student.fullName}?`, 'Quais notas estão pendentes?', 'Crie um plano de recuperação'],
  );
}

function studentProfile(student: Student, data: DemoDashboard): DemoChatResponse {
  const grades = data.assessments
    .filter((a) => a.classId === student.classId)
    .map((a) => {
      const score = a.scores.find((s) => s.studentId === student.id);
      return [a.title, a.subject, score ? `${fmt1(score.score)} / ${fmt1(a.maxScore)}` : '_pendente_', `peso ${fmt1(a.weight)}`];
    });
  const passing = passingGradeFor(student, data);
  const minAtt = minAttendanceFor(student.schoolId, data);
  const status: string[] = [];
  if (student.attendancePct !== null && student.attendancePct < minAtt) status.push('⚠️ frequência abaixo do mínimo');
  if (student.average !== null && student.average < passing) status.push('⚠️ média abaixo da nota de aprovação');

  const lines = [
    `### ${student.fullName}`,
    `${student.className} · ${student.schoolName}${student.registrationCode ? ` · matrícula ${student.registrationCode}` : ''}`,
    '',
    `- **Frequência:** ${fmtPct(student.attendancePct)} (${plural(student.absences, 'falta', 'faltas')} em ${plural(student.attendanceRecords, 'registro', 'registros')})`,
    `- **Média parcial:** ${fmtGrade(student.average)} (aprovação: ${fmt1(passing)})`,
    `- **Notas pendentes:** ${student.pendingGrades}`,
  ];
  if (status.length > 0) lines.push('', status.join(' · '));
  if (grades.length > 0) lines.push('', table(['Avaliação', 'Disciplina', 'Nota', 'Peso'], grades));

  return reply(
    lines.join('\n'),
    [{ name: 'consultar_aluno', label: 'Consultou o histórico do aluno', summary: student.fullName }],
    [
      `Registrar falta para ${student.fullName} hoje`,
      `Quais alunos do ${student.className} precisam de atenção?`,
      `Como estão as notas do ${student.className}?`,
    ],
  );
}

function attendance(data: DemoDashboard, cls: ClassInfo | null): DemoChatResponse {
  if (cls) {
    const students = data.students
      .filter((s) => s.classId === cls.id)
      .sort((a, b) => b.absences - a.absences || a.fullName.localeCompare(b.fullName));
    const minAtt = minAttendanceFor(cls.schoolId, data);
    const rows = students.map((s) => [
      s.fullName,
      String(s.absences),
      fmtPct(s.attendancePct),
      s.attendancePct !== null && s.attendancePct < minAtt ? '⚠️ abaixo' : 'ok',
    ]);
    return reply(
      `Frequência do **${cls.name}** (${cls.schoolName}): **${fmtPct(cls.attendancePct)}** em ${plural(cls.lessonsTaught, 'aula dada', 'aulas dadas')}. Mínimo exigido: ${fmt1(minAtt)}%.\n\n${table(['Aluno', 'Faltas', 'Frequência', 'Situação'], rows)}`,
      [{ name: 'consultar_frequencia_turma', label: `Consultou a frequência do ${cls.name}`, summary: plural(students.length, 'aluno', 'alunos') }],
      [`Quais alunos do ${cls.name} precisam de atenção?`, `Como estão as notas do ${cls.name}?`, 'Quais aulas tenho hoje?'],
    );
  }

  const rows = data.classes.map((c) => [c.name, c.schoolName, String(c.studentCount), String(c.lessonsTaught), fmtPct(c.attendancePct)]);
  const top = [...data.students].sort((a, b) => b.absences - a.absences).slice(0, 3);
  const topText = top.map((s) => `${s.fullName} (${s.className}, ${plural(s.absences, 'falta', 'faltas')})`).join(', ');
  return reply(
    `Frequência por turma (aulas já dadas):\n\n${table(['Turma', 'Escola', 'Alunos', 'Aulas', 'Frequência'], rows)}\n\nMais faltas no período: ${topText}.`,
    [{ name: 'consultar_frequencia', label: 'Consultou a frequência de todas as turmas', summary: plural(data.classes.length, 'turma', 'turmas') }],
    [`Faltas do ${data.classes[0]?.name ?? '7º A'}`, 'Quais alunos precisam de atenção?', 'Quais aulas tenho hoje?'],
  );
}

function grades(data: DemoDashboard, cls: ClassInfo | null): DemoChatResponse {
  const assessments = data.assessments.filter((a) => !cls || a.classId === cls.id);
  const tool = { name: 'consultar_notas', label: cls ? `Consultou as notas do ${cls.name}` : 'Consultou as avaliações', summary: plural(assessments.length, 'avaliação', 'avaliações') };
  if (assessments.length === 0) {
    return reply(`Ainda não há avaliações cadastradas${cls ? ` para o ${cls.name}` : ''}. Quer que eu crie uma?`, [tool], ['Criar uma prova de frações para o 7º A', ...DEFAULT_SUGGESTIONS.slice(0, 2)]);
  }

  const parts: string[] = [];
  const summaryRows = assessments.map((a) => [
    a.title,
    a.className,
    a.subject,
    a.date ? fmtDate(a.date) : '—',
    `${a.gradedCount}/${a.studentCount}`,
    fmtGrade(a.average),
  ]);
  parts.push(table(['Avaliação', 'Turma', 'Disciplina', 'Data', 'Lançadas', 'Média'], summaryRows));

  if (cls) {
    const students = data.students.filter((s) => s.classId === cls.id).sort((a, b) => (b.average ?? -1) - (a.average ?? -1));
    const headers = ['Aluno', ...assessments.map((a) => a.title), 'Média parcial'];
    const rows = students.map((s) => [
      s.fullName,
      ...assessments.map((a) => {
        const sc = a.scores.find((x) => x.studentId === s.id);
        return sc ? fmt1(sc.score) : '_pendente_';
      }),
      `**${fmtGrade(s.average)}**`,
    ]);
    parts.push('', `**Notas por aluno — ${cls.name}**`, '', table(headers, rows));
  }

  return reply(parts.join('\n'), [tool], ['Quais notas estão pendentes?', 'Quais alunos precisam de atenção?', 'Lançar nota 8 para Beatriz no Trabalho em grupo']);
}

function eventsReply(data: DemoDashboard): DemoChatResponse {
  const tool = { name: 'consultar_calendario', label: 'Consultou o calendário escolar', summary: plural(data.events.length, 'evento', 'eventos') };
  if (data.events.length === 0) return reply('Não há eventos ou feriados futuros cadastrados no calendário.', [tool]);
  const typeLabel = { holiday: 'Feriado', no_class: 'Sem aula', event: 'Evento' } as const;
  const rows = data.events.map((e) => [fmtDate(e.date), typeLabel[e.type], e.description, e.schoolName]);
  return reply(`Próximos eventos do calendário:\n\n${table(['Data', 'Tipo', 'Descrição', 'Escola'], rows)}`, [tool]);
}

function classList(data: DemoDashboard, cls: ClassInfo | null): DemoChatResponse {
  if (cls) {
    const students = data.students.filter((s) => s.classId === cls.id);
    const rows = students.map((s) => [s.fullName, s.registrationCode ?? '—', fmtPct(s.attendancePct), fmtGrade(s.average)]);
    return reply(
      `**${cls.name}** · ${cls.schoolName} · ${cls.subjects.join(', ') || 'sem disciplinas'}\n\n${table(['Aluno', 'Matrícula', 'Frequência', 'Média'], rows)}`,
      [{ name: 'listar_alunos_turma', label: `Listou os alunos do ${cls.name}`, summary: plural(students.length, 'aluno', 'alunos') }],
    );
  }
  const shiftLabel = { morning: 'Manhã', afternoon: 'Tarde', evening: 'Noite', full_time: 'Integral' } as const;
  const rows = data.classes.map((c) => [c.name, c.schoolName, c.shift ? shiftLabel[c.shift] : '—', c.subjects.join(', '), String(c.studentCount)]);
  return reply(
    `Você tem acesso a **${plural(data.classes.length, 'turma', 'turmas')}** em ${plural(data.schools.length, 'escola', 'escolas')}:\n\n${table(['Turma', 'Escola', 'Turno', 'Disciplinas', 'Alunos'], rows)}`,
    [{ name: 'listar_turmas', label: 'Listou as turmas', summary: plural(data.classes.length, 'turma', 'turmas') }],
    data.classes.slice(0, 3).map((c) => `Alunos do ${c.name}`),
  );
}

function overview(data: DemoDashboard): DemoChatResponse {
  const avgAtt = data.attendanceTrend.reduce((a, t) => a + t.records - t.absences, 0) / Math.max(1, data.attendanceTrend.reduce((a, t) => a + t.records, 0)) * 100;
  const pending = data.students.reduce((a, s) => a + s.pendingGrades, 0);
  return reply(
    [
      `Resumo de hoje (${fmtDate(data.today)}):`,
      '',
      `- **${plural(data.schools.length, 'escola', 'escolas')}**, ${plural(data.classes.length, 'turma', 'turmas')} e ${plural(data.students.length, 'aluno ativo', 'alunos ativos')}`,
      `- **${plural(data.todayLessons.length, 'aula prevista', 'aulas previstas')}** para hoje`,
      `- **Frequência geral:** ${fmtPct(Math.round(avgAtt * 10) / 10)} nas últimas semanas`,
      `- **${plural(pending, 'nota pendente', 'notas pendentes')}** de lançamento`,
      `- **Próximo evento:** ${data.events[0] ? `${data.events[0].description} em ${fmtDate(data.events[0].date)}` : 'nenhum'}`,
    ].join('\n'),
    [{ name: 'resumo_painel', label: 'Montou o resumo do painel', summary: 'escolas, turmas, frequência e notas' }],
  );
}

function help(): DemoChatResponse {
  return reply(
    [
      'Olá! Sou o **PlanejAI**, seu assistente pedagógico. Posso ajudar com:',
      '',
      '- **Agenda:** “Quais aulas tenho hoje?”',
      '- **Frequência:** “Faltas do 7º A”, “Como está a frequência por turma?”',
      '- **Notas:** “Como estão as notas do 7º A?”, “Quais notas estão pendentes?”',
      '- **Alunos:** “Como está a Maria Eduarda?”, “Quais alunos precisam de atenção?”',
      '- **Calendário:** “Quais os próximos feriados?”',
      '- **Registrar dados:** comandos `/cadastrar-aula`, `/cadastrar-falta`, `/lancar-nota` (digite `/` para ver todos)',
      '',
      '_Respostas geradas a partir dos seus dados, sem IA generativa._',
    ].join('\n'),
    [],
  );
}

function writeAction(text: string, data: DemoDashboard, cls: ClassInfo | null): DemoChatResponse {
  const n = normalize(text);
  const isGrade = /\bnota\b/.test(n);
  const match = findStudent(text, data, cls);
  if (match.kind === 'many') return ambiguity(match.students);
  if (match.kind === 'none') {
    return reply(
      `Para ${isGrade ? 'lançar a nota' : 'registrar a falta'}, preciso saber qual aluno. Pode me dizer o nome completo ou a matrícula?`,
      [],
      ['Registrar falta para Pedro Henrique hoje', 'Lançar nota 8 para Beatriz no Trabalho em grupo'],
    );
  }
  const student = match.student;

  if (isGrade) {
    const scoreMatch = /\bnota\s+(\d{1,2}(?:[.,]\d{1,2})?)/.exec(n) ?? /(\d{1,2}(?:[.,]\d{1,2})?)\s*(?:para|pro|pra)/.exec(n);
    const assessments = data.assessments.filter((a) => a.classId === student.classId);
    const assessment = assessments.find((a) => n.includes(normalize(a.title))) ??
      assessments.find((a) => normalize(a.title).split(/[^a-z0-9]+/).filter((w) => w.length >= 5).some((w) => n.includes(w)));
    if (!scoreMatch || !assessment) {
      const options = assessments.map((a) => `- ${a.title}`).join('\n') || '- (nenhuma avaliação cadastrada)';
      return reply(
        `Para lançar a nota de **${student.fullName}**, preciso ${!scoreMatch ? 'do valor da nota' : ''}${!scoreMatch && !assessment ? ' e ' : ''}${!assessment ? 'da avaliação' : ''}. Avaliações do ${student.className}:\n\n${options}`,
        [{ name: 'listar_avaliacoes', label: `Listou avaliações do ${student.className}`, summary: plural(assessments.length, 'avaliação', 'avaliações') }],
        assessments.slice(0, 2).map((a) => `Lançar nota 8 para ${student.fullName.split(' ')[0]} no ${a.title}`),
      );
    }
    const score = Number(scoreMatch[1]!.replace(',', '.'));
    if (score > assessment.maxScore) {
      return reply(`A nota ${fmt1(score)} é maior que a nota máxima de **${assessment.title}** (${fmt1(assessment.maxScore)}). Pode conferir o valor?`, []);
    }
    const existing = assessment.scores.find((s) => s.studentId === student.id);
    const summary = existing
      ? `Alterar a nota de ${student.fullName} (${student.className}) em “${assessment.title}” de ${fmt1(existing.score)} para ${fmt1(score)}`
      : `Lançar nota ${fmt1(score)} para ${student.fullName} (${student.className}) em “${assessment.title}”`;
    return reply(
      `Entendi. Antes de gravar, confirme a ação abaixo:`,
      [{ name: 'preparar_lancamento_nota', label: 'Preparou o lançamento de nota', summary: student.fullName }],
      DEFAULT_SUGGESTIONS,
      { toolName: 'lancar_nota', summary },
    );
  }

  // Faltas são gravadas pelo comando /cadastrar-falta (chamada completa da aula, com confirmação).
  const justified = /justific|atestado/.test(n);
  const lesson = data.todayLessons.find((l) => l.classId === student.classId);
  return reply(
    [
      `Para registrar a falta${justified ? ' justificada' : ''} de **${student.fullName}** (${student.className}), use o comando \`/cadastrar-falta\`: escolha a turma e o dia e envie quem faltou${justified ? ' (ex.: `' + student.fullName.split(' ')[0] + '; justificada`)' : ''}. Os demais alunos ficam presentes.`,
      lesson
        ? `Hoje (${fmtDate(data.today)}) há aula de **${lesson.subject}** no ${student.className}${lesson.startsAt ? ` às ${lesson.startsAt}` : ''}.`
        : `O ${student.className} não tem aula registrada hoje (${fmtDate(data.today)}); se a chamada for de hoje, a aula é registrada junto.`,
    ].join('\n\n'),
    [{ name: 'buscar_aluno', label: 'Identificou o aluno', summary: `${student.fullName} · ${student.className}` }],
    ['/cadastrar-falta', '/cadastrar-aula'],
  );
}

// ---------------------------------------------------------------------------

type Intent = 'write' | 'help' | 'today' | 'pending' | 'risk' | 'attendance' | 'grades' | 'events' | 'list' | 'overview' | 'plan';

function detectIntent(n: string): Intent | null {
  if (/\b(registr|lanc|marc|anot|coloc|atribu|da[r]?\s+(uma\s+)?falta)\w*/.test(n) && /\b(falta|nota|presenca)\b/.test(n)) return 'write';
  if (/^(oi|ola|bom dia|boa tarde|boa noite|e ai)\b|ajuda|o que (voce|vc) (faz|sabe)|como (voce|vc) funciona/.test(n)) return 'help';
  if (/plano de (aula|recuperacao)|planejamento|sequencia didatica|criar? (uma )?(prova|atividade|lista)/.test(n)) return 'plan';
  if (/pendente|faltando nota|sem nota|nao lancad/.test(n)) return 'pending';
  if (/risco|atencao|recuperacao|abaixo|dificuldade|reprova|preocup/.test(n)) return 'risk';
  if (/\bhoje\b|agenda|\baulas?\b|horario|grade horaria/.test(n)) return 'today';
  if (/falta|frequencia|presenca|ausen/.test(n)) return 'attendance';
  if (/nota|media|desempenho|prova|avaliac|boletim/.test(n)) return 'grades';
  if (/feriado|evento|calendario|conselho|recesso/.test(n)) return 'events';
  if (/turma|alunos|lista|matricul/.test(n)) return 'list';
  if (/resumo|visao geral|panorama|como (esta|estao) (as coisas|tudo)|painel/.test(n)) return 'overview';
  return null;
}

export function answerDemoChat(request: DemoChatRequest, data: DemoDashboard): DemoChatResponse {
  const userMessages = request.messages.filter((m) => m.role === 'user');
  const last = userMessages.at(-1)?.content ?? '';
  const n = normalize(last);

  let intent = detectIntent(n);
  let cls = findClass(last, data);

  // Pergunta de continuação ("e do 7º B?", "e a Maria?"): herda a intenção da pergunta anterior.
  const mentionsEntity = cls !== null || findStudent(last, data, null).kind !== 'none';
  if (!intent && mentionsEntity && userMessages.length > 1) {
    const previous = userMessages.at(-2)!.content;
    intent = detectIntent(normalize(previous));
    if (!cls && intent) cls = findClass(previous, data);
  }

  if (intent === 'write') return writeAction(last, data, cls);
  if (intent === 'help') return help();
  if (intent === 'plan') {
    return reply(
      'A geração de **planos de aula, atividades e provas** com a IA (alinhados à BNCC) entra na próxima etapa, com a integração ao Gemini. Por enquanto, no modo demonstração, consigo consultar agenda, frequência, notas e alunos.',
      [],
    );
  }
  if (intent === 'today') return todayLessons(data, cls);
  if (intent === 'pending') return pendingGrades(data, cls);
  if (intent === 'risk') return atRisk(data, cls);
  if (intent === 'events') return eventsReply(data);
  if (intent === 'overview') return overview(data);

  // Pergunta sobre um aluno específico tem prioridade sobre listagens genéricas.
  const student = findStudent(last, data, cls);
  if (student.kind === 'many' && intent !== 'list') return ambiguity(student.students);
  if (student.kind === 'one' && intent !== 'list') return studentProfile(student.student, data);

  if (intent === 'attendance') return attendance(data, cls);
  if (intent === 'grades') return grades(data, cls);
  if (intent === 'list' || cls) return classList(data, cls);

  return reply(
    'Não consegui entender bem a pergunta. 🤔 No modo demonstração eu consulto **agenda, frequência, notas, alunos e calendário**. Experimente uma das sugestões abaixo.',
    [],
  );
}
