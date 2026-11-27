import { z } from 'zod';
import { chatToolCallSchema } from './demo';
import { ASSESSMENT_TYPES, CLASS_SHIFTS, COMMAND_SESSION_STATUSES, type ClassShift } from './domain';

/**
 * Comandos `/` do chat.
 *
 * - Comandos de AÇÃO (`usesAi: false`) são diálogos guiados executados pela API,
 *   sem LLM: perguntam campo a campo, pedem confirmação e gravam no banco.
 * - Comandos com `usesAi: true` consomem tokens do Gemini (ex.: `/pesquisar`).
 *
 * Este registro é a fonte única para o menu do frontend e para o roteamento da API.
 */
export interface CommandInfo {
  name: string;
  title: string;
  description: string;
  usesAi: boolean;
  /** `control` atua sobre o diálogo (cancelar, ajuda); `action` grava dados. */
  kind: 'action' | 'control';
}

export const COMMANDS = [
  {
    name: 'cadastrar-turma',
    title: 'Cadastrar turma',
    description: 'Cria uma turma e vincula você a uma disciplina nela.',
    usesAi: false,
    kind: 'action',
  },
  {
    name: 'cadastrar-alunos',
    title: 'Cadastrar alunos',
    description: 'Cadastra e matricula vários alunos de uma vez em uma turma sua.',
    usesAi: false,
    kind: 'action',
  },
  {
    name: 'cadastrar-aula',
    title: 'Cadastrar aula',
    description: 'Registra uma aula dada (data e conteúdo) numa turma sua. Todos ficam presentes até você lançar as faltas.',
    usesAi: false,
    kind: 'action',
  },
  {
    name: 'cadastrar-falta',
    title: 'Cadastrar faltas',
    description: 'Faz a chamada de uma aula: informe quem faltou (ou falta justificada); os demais ficam presentes.',
    usesAi: false,
    kind: 'action',
  },
  {
    name: 'cadastrar-avaliacao',
    title: 'Cadastrar avaliação',
    description: 'Cadastra uma prova, trabalho ou teste numa turma sua, com data e horário (opcional). Depois, lance as notas.',
    usesAi: false,
    kind: 'action',
  },
  {
    name: 'lancar-nota',
    title: 'Lançar notas',
    description: 'Lança ou corrige notas de uma avaliação, de um ou de vários alunos.',
    usesAi: false,
    kind: 'action',
  },
  {
    name: 'editar',
    title: 'Editar',
    description: 'Corrige uma escola, turma, aluno, aula ou avaliação já cadastrada (ex.: /editar turma).',
    usesAi: false,
    kind: 'action',
  },
  {
    name: 'excluir',
    title: 'Excluir',
    description: 'Apaga uma escola, turma, aula ou avaliação, ou tira um aluno da turma. Mostra o que sai junto e pede confirmação.',
    usesAi: false,
    kind: 'action',
  },
  {
    name: 'pesquisar',
    title: 'Pesquisar com IA',
    description: 'Pergunta ao Gemini usando a sua chave (ex.: /pesquisar ideias de aula sobre frações).',
    usesAi: true,
    kind: 'action',
  },
  {
    name: 'configurar-ia',
    title: 'Configurar IA',
    description: 'Passo a passo para cadastrar sua chave do Gemini, usada pelo /pesquisar.',
    usesAi: false,
    kind: 'action',
  },
  {
    name: 'remover-chave-ia',
    title: 'Remover chave da IA',
    description: 'Apaga a chave do Gemini que você cadastrou.',
    usesAi: false,
    kind: 'action',
  },
  {
    name: 'cancelar',
    title: 'Cancelar',
    description: 'Cancela o comando em andamento. Nada é gravado.',
    usesAi: false,
    kind: 'control',
  },
  {
    name: 'ajuda',
    title: 'Ajuda',
    description: 'Lista os comandos disponíveis.',
    usesAi: false,
    kind: 'control',
  },
] as const satisfies readonly CommandInfo[];

export type CommandName = (typeof COMMANDS)[number]['name'];
export type ActionCommandName = Extract<(typeof COMMANDS)[number], { kind: 'action' }>['name'];

export function findCommand(name: string): (typeof COMMANDS)[number] | undefined {
  return COMMANDS.find((c) => c.name === name.toLowerCase());
}

/** `"/cadastrar-turma  7º B"` → `{ name: 'cadastrar-turma', args: '7º B' }`. Texto comum → `null`. */
export function parseSlashCommand(text: string): { name: string; args: string } | null {
  const match = /^\/([a-z0-9][a-z0-9-]*)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  return { name: match[1]!.toLowerCase(), args: (match[2] ?? '').trim() };
}

/** Filtro do menu: `"/cad"` → comandos cujo nome ou título contém "cad". */
export function filterCommands(query: string): (typeof COMMANDS)[number][] {
  const q = query.replace(/^\//, '').trim().toLowerCase();
  if (!q) return [...COMMANDS];
  const starts = COMMANDS.filter((c) => c.name.startsWith(q));
  const contains = COMMANDS.filter(
    (c) => !starts.includes(c) && (c.name.includes(q) || c.title.toLowerCase().includes(q)),
  );
  return [...starts, ...contains];
}

export const CLASS_SHIFT_LABELS: Record<ClassShift, string> = {
  morning: 'Manhã',
  afternoon: 'Tarde',
  evening: 'Noite',
  full_time: 'Integral',
};

// ---------------------------------------------------------------------------
// Contrato HTTP
// ---------------------------------------------------------------------------

export const commandRequestSchema = z.object({
  text: z.string().trim().min(1).max(4000),
  /** Sessão em andamento nesta conversa (respostas às perguntas do comando). */
  sessionId: z.uuid().nullish(),
  /** Escola escolhida no topo da tela: os comandos só oferecem turmas/escola dela. Nula = todas. */
  schoolId: z.uuid().nullish(),
});
export type CommandRequest = z.infer<typeof commandRequestSchema>;

export const commandOptionSchema = z.object({
  /** Texto enviado quando o professor clica na opção. */
  value: z.string(),
  label: z.string(),
});
export type CommandOption = z.infer<typeof commandOptionSchema>;

export const COMMAND_RESPONSE_STATUSES = [...COMMAND_SESSION_STATUSES, 'idle'] as const;

export const commandResponseSchema = z.object({
  /** Mensagem em Markdown. */
  reply: z.string(),
  /** `null` quando não há diálogo aberto (ajuda, comando desconhecido, encerrado). */
  sessionId: z.uuid().nullable(),
  /** `idle`: nenhum comando em andamento. */
  status: z.enum(COMMAND_RESPONSE_STATUSES),
  command: z.string().nullable(),
  /** Pergunta atual do diálogo (com opções clicáveis, se houver). */
  prompt: z
    .object({
      field: z.string(),
      options: z.array(commandOptionSchema).max(20),
      optional: z.boolean(),
      placeholder: z.string().nullable(),
      /** Resposta sensível (chave de API): o frontend oculta a digitação e não guarda o texto. */
      secret: z.boolean().default(false),
    })
    .nullable(),
  /** Resumo exibido no card de confirmação antes de gravar. */
  confirmation: z.object({ summary: z.string() }).nullable(),
  /** Próximos passos sugeridos ao concluir (ex.: `/cadastrar-alunos` depois de criar a turma). */
  suggestions: z.array(z.string()).max(4).default([]),
  tools: z.array(chatToolCallSchema),
  /** Algo foi gravado nesta resposta (no modo contínuo o status já é da próxima rodada). */
  saved: z.boolean().default(false),
  mode: z.literal('command'),
});
export type CommandResponse = z.infer<typeof commandResponseSchema>;

// ---------------------------------------------------------------------------
// Dados coletados por comando (validados de novo antes de gravar)
// ---------------------------------------------------------------------------

export const createClassCommandSchema = z.object({
  schoolId: z.uuid(),
  schoolYear: z.number().int().min(2000).max(2100),
  name: z.string().trim().min(1).max(60),
  gradeLevel: z.string().trim().min(1).max(60).nullable(),
  shift: z.enum(CLASS_SHIFTS).nullable(),
  /** Disciplina existente da escola ou uma nova, criada junto com a turma. */
  subject: z.union([
    z.object({ id: z.uuid() }),
    z.object({ newName: z.string().trim().min(2).max(80) }),
  ]),
});
export type CreateClassCommand = z.infer<typeof createClassCommandSchema>;

/** Limite por envio: listas maiores vão em mais de um comando. */
export const MAX_STUDENTS_PER_COMMAND = 60;

export const createStudentsCommandSchema = z.object({
  classId: z.uuid(),
  students: z
    .array(
      z.object({
        fullName: z.string().trim().min(2).max(120),
        registrationCode: z.string().trim().min(1).max(30).nullable(),
        /** Aluno já cadastrado na escola (encontrado pela matrícula): só é matriculado. */
        studentId: z.uuid().nullable(),
      }),
    )
    .min(1)
    .max(MAX_STUDENTS_PER_COMMAND),
});
export type CreateStudentsCommand = z.infer<typeof createStudentsCommandSchema>;

export const recordGradesCommandSchema = z.object({
  assessmentId: z.uuid(),
  grades: z
    .array(z.object({ studentId: z.uuid(), score: z.number().min(0).max(1000) }))
    .min(1)
    .max(MAX_STUDENTS_PER_COMMAND),
});
export type RecordGradesCommand = z.infer<typeof recordGradesCommandSchema>;

/** Data `AAAA-MM-DD`. */
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const createLessonCommandSchema = z.object({
  teachingAssignmentId: z.uuid(),
  lessonDate: isoDate,
  topic: z.string().trim().min(1).max(500).nullable(),
});
export type CreateLessonCommand = z.infer<typeof createLessonCommandSchema>;

export const recordAbsencesCommandSchema = z.object({
  teachingAssignmentId: z.uuid(),
  lessonDate: isoDate,
  /** Aula existente; `null` = registrar a aula junto com a chamada. */
  lessonId: z.uuid().nullable(),
  /** Quem faltou. Os demais alunos ativos da turma ficam presentes. */
  absences: z
    .array(z.object({ studentId: z.uuid(), status: z.enum(['absent', 'justified']) }))
    .max(MAX_STUDENTS_PER_COMMAND),
});
export type RecordAbsencesCommand = z.infer<typeof recordAbsencesCommandSchema>;

export const createAssessmentCommandSchema = z.object({
  teachingAssignmentId: z.uuid(),
  title: z.string().trim().min(2).max(120),
  type: z.enum(ASSESSMENT_TYPES),
  assessmentDate: isoDate,
  /** `HH:MM`, opcional. */
  assessmentTime: z.string().regex(/^\d{2}:\d{2}$/).nullable(),
  /** Bimestre (1 a 4…), deduzido pela data. */
  termOrdinal: z.number().int().min(1).max(12),
  maxScore: z.number().positive().max(1000),
  weight: z.number().positive().max(100),
});
export type CreateAssessmentCommand = z.infer<typeof createAssessmentCommandSchema>;
