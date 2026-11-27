/**
 * Valores fechados do domínio. São a fonte única da verdade para:
 * - CHECK constraints do banco (schema Drizzle);
 * - schemas Zod da API e das ferramentas da IA;
 * - selects e badges do frontend.
 *
 * Ao incluir um valor aqui, gere uma nova migration (o CHECK muda).
 */

export const SCHOOL_NETWORKS = ['municipal', 'estadual', 'privada', 'federal'] as const;
export type SchoolNetwork = (typeof SCHOOL_NETWORKS)[number];

export const MEMBERSHIP_ROLES = ['owner', 'admin', 'teacher'] as const;
export type MembershipRole = (typeof MEMBERSHIP_ROLES)[number];

export const MEMBERSHIP_STATUSES = ['active', 'inactive'] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

/** Um convite nunca cria outro `owner`: a posse da escola é transferida por fluxo próprio. */
export const INVITE_ROLES = ['admin', 'teacher'] as const;
export type InviteRole = (typeof INVITE_ROLES)[number];

export const CLASS_SHIFTS = ['morning', 'afternoon', 'evening', 'full_time'] as const;
export type ClassShift = (typeof CLASS_SHIFTS)[number];

export const GRADING_METHODS = ['arithmetic', 'weighted'] as const;
export type GradingMethod = (typeof GRADING_METHODS)[number];

export const RECOVERY_RULES = ['replace_if_higher', 'average', 'none'] as const;
export type RecoveryRule = (typeof RECOVERY_RULES)[number];

/** `one_decimal`: 6,75 → 6,8 · `half_point`: 6,75 → 7,0 (múltiplos de 0,5). */
export const ROUNDING_RULES = ['none', 'one_decimal', 'half_point'] as const;
export type RoundingRule = (typeof ROUNDING_RULES)[number];

export const CALENDAR_EVENT_TYPES = ['holiday', 'no_class', 'event'] as const;
export type CalendarEventType = (typeof CALENDAR_EVENT_TYPES)[number];

export const ENROLLMENT_STATUSES = ['active', 'transferred', 'dropped', 'completed'] as const;
export type EnrollmentStatus = (typeof ENROLLMENT_STATUSES)[number];

export const LESSON_STATUSES = ['scheduled', 'taught', 'cancelled'] as const;
export type LessonStatus = (typeof LESSON_STATUSES)[number];

export const ATTENDANCE_STATUSES = ['present', 'absent', 'justified'] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

export const ASSESSMENT_TYPES = [
  'exam',
  'quiz',
  'assignment',
  'project',
  'participation',
  'other',
] as const;
export type AssessmentType = (typeof ASSESSMENT_TYPES)[number];

export const LESSON_PLAN_TYPES = [
  'aula',
  'semanal',
  'mensal',
  'bimestral',
  'sequencia_didatica',
] as const;
export type LessonPlanType = (typeof LESSON_PLAN_TYPES)[number];

export const ACTIVITY_KINDS = [
  'atividade',
  'exercicio',
  'prova',
  'simulado',
  'questionario',
  'trabalho',
  'revisao',
  'material_apoio',
] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

export const MATERIAL_STATUSES = ['draft', 'saved', 'archived'] as const;
export type MaterialStatus = (typeof MATERIAL_STATUSES)[number];

export const MESSAGE_ROLES = ['user', 'model', 'tool'] as const;
export type MessageRole = (typeof MESSAGE_ROLES)[number];

export const PENDING_ACTION_STATUSES = [
  'pending',
  'executing',
  'executed',
  'cancelled',
  'expired',
  'failed',
] as const;
export type PendingActionStatus = (typeof PENDING_ACTION_STATUSES)[number];

export const TOOL_EXECUTION_STATUSES = ['success', 'error', 'confirmation_required'] as const;
export type ToolExecutionStatus = (typeof TOOL_EXECUTION_STATUSES)[number];

/** Ciclo de vida de um comando `/` no chat (diálogo guiado, sem IA). */
export const COMMAND_SESSION_STATUSES = [
  'collecting',
  'confirming',
  'completed',
  'cancelled',
  'expired',
] as const;
export type CommandSessionStatus = (typeof COMMAND_SESSION_STATUSES)[number];

/** Provedores de IA cuja chave o professor pode cadastrar. */
export const AI_PROVIDERS = ['gemini'] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export const AUDIT_ACTIONS = ['insert', 'update', 'delete'] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_SOURCES = ['chat', 'ui', 'system'] as const;
export type AuditSource = (typeof AUDIT_SOURCES)[number];
