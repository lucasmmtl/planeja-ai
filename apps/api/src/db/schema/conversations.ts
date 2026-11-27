import {
  AUDIT_ACTIONS,
  AI_PROVIDERS,
  AUDIT_SOURCES,
  COMMAND_SESSION_STATUSES,
  MESSAGE_ROLES,
  PENDING_ACTION_STATUSES,
  TOOL_EXECUTION_STATUSES,
} from '@planejai/shared';
import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { id, oneOf, softDelete, timestamps } from './_helpers';
import { profiles, schools } from './identity';

export const conversations = pgTable(
  'conversations',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    title: text(),
    /** Resumo contínuo das mensagens antigas (memória de conversas longas). */
    summary: text(),
    summaryUntil: timestamp({ withTimezone: true }),
    activeSchoolId: uuid().references(() => schools.id, { onDelete: 'set null' }),
    ...timestamps,
    ...softDelete,
  },
  (t) => [index('conversations_user_updated_idx').on(t.userId, t.updatedAt.desc())],
);

export const messages = pgTable(
  'messages',
  {
    id: id(),
    conversationId: uuid()
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    role: text({ enum: MESSAGE_ROLES }).notNull(),
    /** Texto exibido na UI. */
    content: text(),
    /** `parts` brutas do Gemini (functionCall, functionResponse, thoughtSignature). */
    parts: jsonb(),
    /** Idempotência do envio: o mesmo id do cliente nunca gera duas respostas. */
    clientMessageId: text(),
    /** Edição de mensagem cria um novo ramo da conversa. */
    parentId: uuid().references((): AnyPgColumn => messages.id, { onDelete: 'set null' }),
    editedAt: timestamp({ withTimezone: true }),
    inputTokens: integer(),
    outputTokens: integer(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    ...softDelete,
  },
  (t) => [
    unique('messages_client_message_id_unique').on(t.conversationId, t.clientMessageId),
    index('messages_conversation_created_idx').on(t.conversationId, t.createdAt),
    check('messages_role_check', oneOf(t.role, MESSAGE_ROLES)),
  ],
);

/** Ações sensíveis aguardando confirmação do professor (fluxo em duas fases). */
export const pendingActions = pgTable(
  'pending_actions',
  {
    id: id(),
    conversationId: uuid()
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    toolName: text().notNull(),
    args: jsonb().notNull(),
    argsHash: text().notNull(),
    /** Texto exibido no card de confirmação. */
    summary: text().notNull(),
    status: text({ enum: PENDING_ACTION_STATUSES }).notNull().default('pending'),
    createdInMessageId: uuid().references(() => messages.id, { onDelete: 'set null' }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    result: jsonb(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('pending_actions_open_unique')
      .on(t.conversationId, t.argsHash)
      .where(sql`${t.status} = 'pending'`),
    index('pending_actions_user_status_idx').on(t.userId, t.status),
    check('pending_actions_status_check', oneOf(t.status, PENDING_ACTION_STATUSES)),
  ],
);

/** Fonte da verdade dos cards "ação executada" na UI. */
export const toolExecutions = pgTable(
  'tool_executions',
  {
    id: id(),
    conversationId: uuid()
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    messageId: uuid().references(() => messages.id, { onDelete: 'set null' }),
    userId: uuid()
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    toolName: text().notNull(),
    args: jsonb().notNull(),
    status: text({ enum: TOOL_EXECUTION_STATUSES }).notNull(),
    resultSummary: text(),
    error: jsonb(),
    durationMs: integer(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('tool_executions_conversation_created_idx').on(t.conversationId, t.createdAt),
    check('tool_executions_status_check', oneOf(t.status, TOOL_EXECUTION_STATUSES)),
  ],
);

/**
 * Trilha de auditoria preenchida por TRIGGERS (ver migration de triggers).
 * Somente inserção: UPDATE/DELETE são bloqueados no banco.
 * `actor_id` e `school_id` não têm FK para que o log sobreviva a exclusões.
 */
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    actorId: uuid(),
    schoolId: uuid(),
    entity: text().notNull(),
    entityId: uuid().notNull(),
    action: text({ enum: AUDIT_ACTIONS }).notNull(),
    oldData: jsonb(),
    newData: jsonb(),
    source: text({ enum: AUDIT_SOURCES }).notNull().default('system'),
    conversationId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('audit_logs_entity_idx').on(t.entity, t.entityId),
    index('audit_logs_school_created_idx').on(t.schoolId, t.createdAt),
    index('audit_logs_actor_created_idx').on(t.actorId, t.createdAt),
    check('audit_logs_action_check', oneOf(t.action, AUDIT_ACTIONS)),
    check('audit_logs_source_check', oneOf(t.source, AUDIT_SOURCES)),
  ],
);

/**
 * Diálogo guiado de um comando `/` (sem IA). Guarda no servidor o passo atual
 * e as respostas já dadas, para o fluxo sobreviver a recarregar a página.
 */
export const commandSessions = pgTable(
  'command_sessions',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    command: text().notNull(),
    status: text({ enum: COMMAND_SESSION_STATUSES }).notNull().default('collecting'),
    /** Campo que está sendo perguntado; `null` na confirmação e depois de encerrado. */
    step: text(),
    /** Respostas já validadas, por campo. */
    data: jsonb().notNull().default({}),
    /** Ids do que foi gravado ao concluir. */
    result: jsonb(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    ...timestamps,
  },
  (t) => [
    index('command_sessions_user_status_idx').on(t.userId, t.status),
    check('command_sessions_status_check', oneOf(t.status, COMMAND_SESSION_STATUSES)),
  ],
);

/**
 * Chave de API de IA do professor (ele usa a própria cota no provedor).
 * Guardada criptografada (AES-256-GCM, ver shared/secret-box.ts) e nunca
 * devolvida ao frontend: só os 4 últimos caracteres, para identificação.
 */
export const aiCredentials = pgTable(
  'ai_credentials',
  {
    userId: uuid()
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    provider: text({ enum: AI_PROVIDERS }).notNull(),
    encryptedKey: text().notNull(),
    keyLast4: text().notNull(),
    /** Modelo escolhido entre os disponíveis para a chave no momento da validação. */
    model: text().notNull(),
    lastUsedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.provider] }),
    check('ai_credentials_provider_check', oneOf(t.provider, AI_PROVIDERS)),
  ],
);

/** Quota diária de uso da IA por professor. */
export const aiUsage = pgTable(
  'ai_usage',
  {
    userId: uuid()
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    usageDate: date().notNull(),
    requests: integer().notNull().default(0),
    inputTokens: bigint({ mode: 'number' }).notNull().default(0),
    outputTokens: bigint({ mode: 'number' }).notNull().default(0),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.userId, t.usageDate] })],
);
