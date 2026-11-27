import {
  COMMANDS,
  findCommand,
  parseSlashCommand,
  type ChatToolCall,
  type CommandOption,
  type CommandRequest,
  type CommandResponse,
  type CommandSessionStatus,
} from '@planejai/shared';
import type { Database } from '../../db/client';
import type { AiService } from '../ai/ai-service';
import { isNo, isSkip, isYes } from './parsers';

/**
 * Motor dos comandos `/`: diálogo guiado, campo a campo, com confirmação antes
 * de gravar. Não usa LLM. Cada comando declara seus campos (pergunta, opções e
 * validação) e o que fazer ao confirmar; o motor cuida do resto.
 */

/** Por quanto tempo um comando fica aberto sem resposta. */
export const COMMAND_TTL_MS = 30 * 60 * 1000;

export interface CommandContext {
  db: Database;
  /** Professor cadastrado neste computador (instalação local, sem login). */
  actorId: string;
  /** Escola escolhida no topo da tela: restringe turmas e escolas oferecidas. `null` = todas. */
  schoolId?: string | null;
  now: Date;
  /** IA com a chave do professor; `null` quando o servidor não tem CREDENTIALS_ENCRYPTION_KEY. */
  ai?: AiService | null;
  /** Logger da requisição (nunca registre chaves nem dados de alunos). */
  log?: { warn(obj: object, msg: string): void };
  /** Desenvolvimento: mensagens de erro mostram o detalhe técnico. */
  debug?: boolean;
}

/** Respostas já validadas, por campo. Fica em `command_sessions.data` (jsonb). */
export type Draft = Record<string, unknown>;

export type ParseResult = { ok: true; value: unknown; note?: string } | { ok: false; error: string };

export interface CommandField {
  key: string;
  optional?: boolean;
  /** Resposta sensível (chave de API): o frontend oculta a digitação e não guarda o texto. */
  secret?: boolean;
  /** Pergunta em Markdown (pode consultar o banco, ex.: o que será apagado). */
  question(draft: Draft, ctx: CommandContext): string | Promise<string>;
  /** Opções clicáveis (também aceitas digitando o rótulo ou o número). */
  options?(draft: Draft, ctx: CommandContext): Promise<CommandOption[]>;
  placeholder?: string;
  /**
   * Preenche sem perguntar quando só há uma resposta possível (ex.: única escola),
   * ou encerra o comando (`abort`) quando não há nenhuma (ex.: sem avaliações).
   */
  autofill?(draft: Draft, ctx: CommandContext): Promise<{ value: unknown; note: string } | { abort: string; suggestions?: string[] } | null>;
  parse(raw: string, draft: Draft, ctx: CommandContext): Promise<ParseResult>;
}

export interface CommandExecution {
  reply: string;
  tools: ChatToolCall[];
  /** Próximos passos clicáveis (ex.: `/cadastrar-alunos`). */
  suggestions?: string[];
  /** Ids do que foi gravado (fica em `command_sessions.result`). */
  result: Record<string, unknown>;
}

export interface CommandDefinition {
  name: string;
  intro: string | ((ctx: CommandContext) => Promise<string>);
  fields: CommandField[];
  /** Pede confirmação antes de executar (padrão: sim). Desligue para consultas, como `/pesquisar`. */
  confirm?: boolean;
  /**
   * Modo contínuo: depois de gravar, o comando recomeça sozinho com esta frase
   * (ex.: "Vamos cadastrar **outra turma**.") até o professor cancelar.
   */
  again?: string;
  /** Campo preenchido pelo texto após o comando (ex.: `/pesquisar <pergunta>`). */
  argsField?: string;
  /** Impede o início do comando com uma explicação (ex.: sem chave de IA cadastrada). */
  precheck?(ctx: CommandContext): Promise<{ message: string; suggestions?: string[] } | null>;
  /** Pergunta final antes de executar (padrão: "Confira os dados. Posso gravar?"). */
  confirmQuestion?: string;
  /** `details`: Markdown com tudo o que foi coletado; `summary`: frase do card de confirmação. */
  confirmation?(draft: Draft, ctx: CommandContext): Promise<{ details: string; summary: string }>;
  execute(draft: Draft, ctx: CommandContext): Promise<CommandExecution>;
}

/** Lançado por `execute` para encerrar o comando com uma mensagem (ex.: chave recusada pelo Google). */
export class CommandAbortError extends Error {
  constructor(
    message: string,
    public readonly suggestions: string[] = [],
  ) {
    super(message);
    this.name = 'CommandAbortError';
  }
}

/** Lançado por `execute` quando um campo ficou inválido (ex.: turma criada por outra pessoa no meio do caminho). */
export class CommandFieldError extends Error {
  constructor(
    public readonly field: string,
    message: string,
  ) {
    super(message);
    this.name = 'CommandFieldError';
  }
}

export interface CommandSessionRecord {
  id: string;
  command: string;
  status: CommandSessionStatus;
  step: string | null;
  data: Draft;
  expiresAt: Date;
  result?: Record<string, unknown> | null;
}

/** Persistência das sessões, sempre restrita ao professor do contexto. */
export interface CommandSessionStore {
  create(command: string, expiresAt: Date): Promise<CommandSessionRecord>;
  find(id: string): Promise<CommandSessionRecord | null>;
  save(session: CommandSessionRecord): Promise<void>;
}

const OPEN: readonly CommandSessionStatus[] = ['collecting', 'confirming'];

export function helpText(): string {
  const lines = COMMANDS.map((c) => `- \`/${c.name}\` — ${c.description}${c.usesAi ? ' _(usa IA)_' : ''}`);
  return `**Comandos disponíveis**\n\n${lines.join('\n')}\n\nDigite \`/\` na caixa de mensagem para ver a lista.`;
}

function base(partial: Partial<CommandResponse> & Pick<CommandResponse, 'reply'>): CommandResponse {
  return {
    sessionId: null,
    status: 'idle',
    command: null,
    prompt: null,
    confirmation: null,
    suggestions: [],
    tools: [],
    mode: 'command',
    ...partial,
    saved: partial.saved ?? false,
  };
}

const join = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join('\n\n');

/** Chave interna do rascunho: quantos registros esta sequência do comando contínuo já gravou. */
const SAVED_KEY = '_gravados';
const savedCount = (session: CommandSessionRecord) => Number(session.data[SAVED_KEY] ?? 0);

/** Mensagem ao sair de um comando: em modo contínuo, o que já foi confirmado continua gravado. */
function exitMessage(session: CommandSessionRecord): string {
  const saved = savedCount(session);
  return saved > 0
    ? `Saí do \`/${session.command}\`. ${saved === 1 ? 'O registro já confirmado continua salvo' : `Os ${saved} registros já confirmados continuam salvos`}; só o que estava em andamento foi descartado.`
    : `Cancelei o \`/${session.command}\`. Nada foi gravado.`;
}

const EXIT_HINT = 'Para sair, clique em **Cancelar** ou digite `/cancelar`.';

export class CommandEngine {
  constructor(
    private readonly definitions: ReadonlyMap<string, CommandDefinition>,
    private readonly store: CommandSessionStore,
    private readonly ctx: CommandContext,
  ) {}

  async handle(input: CommandRequest): Promise<CommandResponse> {
    const slash = parseSlashCommand(input.text);
    const { session, expired } = await this.loadOpen(input.sessionId ?? null);

    if (slash) return this.handleSlash(slash.name, slash.args, session);

    if (!session) {
      return base({
        reply: expired
          ? 'Esse comando ficou muito tempo sem resposta e expirou. O que estava em andamento foi descartado (registros já confirmados continuam salvos). Digite o comando de novo para recomeçar.'
          : join('Não há nenhum comando em andamento.', helpText()),
      });
    }

    const definition = this.definitionOf(session);
    return session.status === 'confirming'
      ? this.answerConfirmation(session, definition, input.text)
      : this.answerField(session, definition, input.text);
  }

  // -------------------------------------------------------------------------

  private async handleSlash(name: string, args: string, session: CommandSessionRecord | null): Promise<CommandResponse> {
    if (name === 'cancelar') {
      if (!session) return base({ reply: 'Não há nenhum comando em andamento para cancelar.' });
      await this.close(session, 'cancelled');
      return base({ reply: exitMessage(session), status: 'cancelled', command: session.command });
    }

    if (name === 'ajuda') {
      if (!session) return base({ reply: helpText() });
      return this.resume(session, helpText());
    }

    const info = findCommand(name);
    const definition = info ? this.definitions.get(info.name) : undefined;
    if (!definition) {
      const unknown = info
        ? `O comando \`/${name}\` ainda não está disponível.`
        : `Não conheço o comando \`/${name}\`.`;
      return session ? this.resume(session, join(unknown, helpText())) : base({ reply: join(unknown, helpText()) });
    }

    const blocked = await definition.precheck?.(this.ctx);
    if (blocked) {
      return session
        ? this.resume(session, blocked.message)
        : base({ reply: blocked.message, command: definition.name, suggestions: blocked.suggestions ?? [] });
    }

    let preface: string | null = null;
    if (session) {
      await this.close(session, 'cancelled');
      preface = savedCount(session)
        ? `Saí do \`/${session.command}\` (o que já foi confirmado continua salvo).`
        : `O \`/${session.command}\` anterior foi cancelado.`;
    }
    const created = await this.store.create(definition.name, this.expiry());
    const intro = join(
      typeof definition.intro === 'string' ? definition.intro : await definition.intro(this.ctx),
      definition.again ? '_Depois de confirmar, o comando continua aberto para o próximo registro._' : null,
    );

    // `/pesquisar como ensinar frações?` já responde ao primeiro campo.
    const argsField = args && definition.argsField ? definition.fields.find((f) => f.key === definition.argsField) : undefined;
    if (argsField) {
      const parsed = await argsField.parse(args, created.data, this.ctx);
      if (parsed.ok) {
        created.data = { ...created.data, [argsField.key]: parsed.value };
        return this.advance(created, definition, [preface, parsed.note]);
      }
      return this.advance(created, definition, [preface, intro, `⚠️ ${parsed.error}`]);
    }
    return this.advance(created, definition, [preface, intro]);
  }

  private async answerField(
    session: CommandSessionRecord,
    definition: CommandDefinition,
    text: string,
  ): Promise<CommandResponse> {
    const field = definition.fields.find((f) => f.key === session.step);
    if (!field) return this.advance(session, definition, []);

    if (field.optional && isSkip(text)) {
      session.data = { ...session.data, [field.key]: null };
      return this.advance(session, definition, []);
    }

    const parsed = await field.parse(text, session.data, this.ctx);
    if (!parsed.ok) return this.ask(session, definition, field, [`⚠️ ${parsed.error}`]);

    session.data = { ...session.data, [field.key]: parsed.value };
    return this.advance(session, definition, [parsed.note]);
  }

  private async answerConfirmation(
    session: CommandSessionRecord,
    definition: CommandDefinition,
    text: string,
  ): Promise<CommandResponse> {
    if (isNo(text)) {
      await this.close(session, 'cancelled');
      return base({
        reply: savedCount(session) ? exitMessage(session) : 'Tudo bem, cancelei. Nada foi gravado.',
        status: 'cancelled',
        command: session.command,
      });
    }
    if (!isYes(text)) {
      return this.confirm(session, definition, ['Responda **Confirmar** para gravar ou **Cancelar** para desistir.']);
    }
    return this.finish(session, definition, []);
  }

  /** Executa o comando com os dados coletados e encerra a sessão. */
  private async finish(
    session: CommandSessionRecord,
    definition: CommandDefinition,
    preface: (string | null | undefined)[],
  ): Promise<CommandResponse> {
    try {
      // A contagem do modo contínuo é interna do motor: não vai para o comando.
      const { [SAVED_KEY]: _saved, ...fields } = session.data;
      const execution = await definition.execute(fields, this.ctx);
      session.result = execution.result;
      await this.close(session, 'completed');

      if (definition.again) {
        // Modo contínuo: a próxima rodada começa já nesta resposta, numa sessão nova.
        const next = await this.store.create(definition.name, this.expiry());
        next.data = { [SAVED_KEY]: savedCount(session) + 1 };
        const response = await this.advance(next, definition, [...preface, execution.reply, '---', definition.again, EXIT_HINT]);
        return {
          ...response,
          tools: execution.tools,
          saved: true,
          // Com pergunta aberta, os botões são as opções dela; sem (ex.: próxima rodada sem dados), as sugestões do registro.
          suggestions: response.prompt ? response.suggestions : response.suggestions.length ? response.suggestions : (execution.suggestions ?? []),
        };
      }

      return base({
        reply: join(...preface, execution.reply),
        status: 'completed',
        command: session.command,
        tools: execution.tools,
        suggestions: execution.suggestions ?? [],
        saved: true,
      });
    } catch (error) {
      if (error instanceof CommandAbortError) {
        await this.close(session, 'cancelled');
        return base({ reply: error.message, status: 'cancelled', command: session.command, suggestions: error.suggestions });
      }
      if (!(error instanceof CommandFieldError)) throw error;
      const index = definition.fields.findIndex((f) => f.key === error.field);
      if (index < 0) throw error;
      // Descarta o campo inválido e os seguintes, que podem depender dele (ex.: disciplina da escola).
      const data = { ...session.data };
      for (const f of definition.fields.slice(index)) delete data[f.key];
      session.data = data;
      return this.ask(session, definition, definition.fields[index]!, [`⚠️ ${error.message}`]);
    }
  }

  /** Repete a pergunta pendente (ex.: depois de `/ajuda`). */
  private async resume(session: CommandSessionRecord, preface: string): Promise<CommandResponse> {
    const definition = this.definitionOf(session);
    if (session.status === 'confirming') return this.confirm(session, definition, [preface]);
    const field = definition.fields.find((f) => f.key === session.step);
    return field ? this.ask(session, definition, field, [preface]) : this.advance(session, definition, [preface]);
  }

  /** Vai para o próximo campo ainda sem resposta (preenchendo automáticos) ou para a confirmação. */
  private async advance(
    session: CommandSessionRecord,
    definition: CommandDefinition,
    preface: (string | null | undefined)[],
  ): Promise<CommandResponse> {
    const notes = [...preface];
    for (const field of definition.fields) {
      if (field.key in session.data) continue;
      const auto = await field.autofill?.(session.data, this.ctx);
      if (auto && 'abort' in auto) {
        await this.close(session, 'cancelled');
        return base({ reply: join(...notes, auto.abort), status: 'cancelled', command: definition.name, suggestions: auto.suggestions ?? [] });
      }
      if (auto) {
        session.data = { ...session.data, [field.key]: auto.value };
        notes.push(auto.note);
        continue;
      }
      return this.ask(session, definition, field, notes);
    }
    return definition.confirm === false ? this.finish(session, definition, notes) : this.confirm(session, definition, notes);
  }

  private async ask(
    session: CommandSessionRecord,
    definition: CommandDefinition,
    field: CommandField,
    preface: (string | null | undefined)[],
  ): Promise<CommandResponse> {
    session.status = 'collecting';
    session.step = field.key;
    session.expiresAt = this.expiry();
    await this.store.save(session);

    const options = (await field.options?.(session.data, this.ctx)) ?? [];
    if (field.optional) options.push({ value: 'Pular', label: 'Pular' });

    return base({
      reply: join(...preface, await field.question(session.data, this.ctx)),
      sessionId: session.id,
      status: 'collecting',
      command: definition.name,
      prompt: {
        field: field.key,
        options: options.slice(0, 20),
        optional: Boolean(field.optional),
        placeholder: field.placeholder ?? null,
        secret: Boolean(field.secret),
      },
    });
  }

  private async confirm(
    session: CommandSessionRecord,
    definition: CommandDefinition,
    preface: (string | null | undefined)[],
  ): Promise<CommandResponse> {
    session.status = 'confirming';
    session.step = null;
    session.expiresAt = this.expiry();
    await this.store.save(session);

    const { details, summary } = (await definition.confirmation?.(session.data, this.ctx)) ?? { details: '', summary: `/${definition.name}` };
    return base({
      reply: join(...preface, details, definition.confirmQuestion ?? 'Confira os dados. Posso gravar?'),
      sessionId: session.id,
      status: 'confirming',
      command: definition.name,
      confirmation: { summary },
    });
  }

  private async close(session: CommandSessionRecord, status: 'completed' | 'cancelled' | 'expired') {
    session.status = status;
    session.step = null;
    await this.store.save(session);
  }

  private async loadOpen(
    sessionId: string | null,
  ): Promise<{ session: CommandSessionRecord | null; expired: boolean }> {
    if (!sessionId) return { session: null, expired: false };
    const session = await this.store.find(sessionId);
    if (!session || !OPEN.includes(session.status) || !this.definitions.has(session.command)) {
      return { session: null, expired: session?.status === 'expired' };
    }
    if (session.expiresAt.getTime() <= this.ctx.now.getTime()) {
      await this.close(session, 'expired');
      return { session: null, expired: true };
    }
    return { session, expired: false };
  }

  private definitionOf(session: CommandSessionRecord): CommandDefinition {
    const definition = this.definitions.get(session.command);
    if (!definition) throw new Error(`Comando sem definição: ${session.command}`);
    return definition;
  }

  private expiry(): Date {
    return new Date(this.ctx.now.getTime() + COMMAND_TTL_MS);
  }
}
