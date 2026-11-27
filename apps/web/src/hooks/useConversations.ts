import {
  commandResponseSchema,
  demoChatResponseSchema,
  findCommand,
  parseSlashCommand,
  type ChatToolCall,
  type CommandResponse,
} from '@planejai/shared';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError, apiFetch } from '../lib/api';

export interface PendingAction {
  toolName: string;
  summary: string;
  status: 'pending' | 'confirmed' | 'cancelled';
}

/** Estado do comando `/` ao qual a mensagem pertence (diálogo guiado, sem IA). */
export interface CommandMeta {
  name: string | null;
  sessionId: string | null;
  status: CommandResponse['status'];
  /** Dica da pergunta atual (vira o placeholder da caixa de mensagem). */
  placeholder?: string | null;
  /** A pergunta atual pede um segredo (chave de API): digitação oculta e texto não guardado. */
  secret?: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  tools?: ChatToolCall[];
  pendingAction?: PendingAction | null;
  suggestions?: string[];
  command?: CommandMeta;
  error?: boolean;
  /** Só em memória: anima a resposta recém-chegada (efeito de digitação). */
  animate?: boolean;
  createdAt: string;
}

export interface Conversation {
  id: string;
  title: string;
  messages: ChatMessage[];
  updatedAt: string;
}

const STORAGE_KEY = 'planejai.conversations.v1';
const HISTORY_LIMIT = 20;

const uid = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

function load(): Conversation[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Conversation[]) : [];
  } catch {
    return [];
  }
}

function save(conversations: Conversation[]) {
  try {
    const clean = conversations.map((c) => ({
      ...c,
      messages: c.messages.map(({ animate: _animate, ...m }) => m),
    }));
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Armazenamento indisponível (aba anônima, cota): o histórico fica só em memória.
  }
}

/** Chaves de API do Google começam com "AIza". Nunca devem ir para o histórico (localStorage). */
const API_KEY_PATTERN = /AIza[0-9A-Za-z_-]{20,}/g;
const looksLikeApiKey = (text: string) => new RegExp(API_KEY_PATTERN.source).test(text);

const KEY_WARNING = [
  '🔒 Por segurança, **não enviei** essa mensagem: ela parece conter uma chave de API, e eu ocultei a chave aqui na conversa.',
  'Para cadastrar sua chave do Gemini, digite `/configurar-ia` e cole a chave **só quando eu pedir**: nesse passo o campo fica oculto e a chave é guardada criptografada.',
].join('\n\n');

const titleFrom = (text: string) => {
  const slash = parseSlashCommand(text);
  const title = (slash && findCommand(slash.name)?.title) || text;
  return title.length > 48 ? `${title.slice(0, 47).trimEnd()}…` : title;
};

/** Sessão de comando ainda aberta na conversa: respostas seguintes vão para ela. */
export function openCommand(conversation: Conversation | null): CommandMeta | null {
  const last = conversation?.messages.findLast((m) => m.role === 'assistant' && !m.error);
  const command = last?.command;
  return command?.sessionId && (command.status === 'collecting' || command.status === 'confirming') ? command : null;
}

function commandReply(response: CommandResponse): Omit<ChatMessage, 'id' | 'createdAt'> {
  return {
    role: 'assistant',
    content: response.reply,
    tools: response.tools,
    // Opções clicáveis: envia o rótulo (a API aceita rótulo, valor ou número).
    suggestions: response.prompt?.options.map((o) => o.label) ?? response.suggestions,
    pendingAction: response.confirmation
      ? { toolName: `/${response.command ?? ''}`, summary: response.confirmation.summary, status: 'pending' }
      : null,
    command: {
      name: response.command,
      sessionId: response.sessionId,
      status: response.status,
      placeholder: response.prompt?.placeholder ?? null,
      secret: response.prompt?.secret ?? false,
    },
  };
}

/**
 * Conversas do assistente. O histórico do chat fica no navegador (localStorage);
 * os dados escolares (turmas, alunos, notas) ficam no banco local.
 */
export function useConversations({
  onDataChanged,
  schoolId = null,
}: {
  onDataChanged?: () => void;
  /** Escola escolhida no topo: o assistente e os comandos usam só os dados dela. */
  schoolId?: string | null;
} = {}) {
  const [conversations, setConversations] = useState<Conversation[]>(load);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => save(conversations), [conversations]);

  const active = useMemo(
    () => conversations.find((c) => c.id === activeId) ?? null,
    [conversations, activeId],
  );

  const updateConversation = useCallback((id: string, fn: (c: Conversation) => Conversation) => {
    setConversations((prev) => prev.map((c) => (c.id === id ? fn(c) : c)));
  }, []);

  const updateMessage = useCallback(
    (conversationId: string, messageId: string, fn: (m: ChatMessage) => ChatMessage) => {
      updateConversation(conversationId, (c) => ({
        ...c,
        messages: c.messages.map((m) => (m.id === messageId ? fn(m) : m)),
      }));
    },
    [updateConversation],
  );

  const send = useCallback(
    async (text: string, options: { fresh?: boolean } = {}) => {
      const content = text.trim();
      if (!content || sending) return;

      const now = new Date().toISOString();
      const pendingCommand = options.fresh ? null : openCommand(active);
      // Resposta a um campo secreto (chave de API): só o final aparece e é guardado.
      const secretAnswer = Boolean(pendingCommand?.secret && !parseSlashCommand(content));
      const leakedKey = !secretAnswer && looksLikeApiKey(content);
      const shown = secretAnswer
        ? `🔑 Chave enviada (••••${content.slice(-4)})`
        : leakedKey
          ? content.replace(API_KEY_PATTERN, '••••[chave ocultada]')
          : content;
      const userMessage: ChatMessage = { id: uid(), role: 'user', content: shown, createdAt: now };

      let conversationId = activeId;
      let history: ChatMessage[];
      if (options.fresh || !conversationId || !active) {
        conversationId = uid();
        history = [userMessage];
        const conversation: Conversation = { id: conversationId, title: titleFrom(shown), messages: history, updatedAt: now };
        setConversations((prev) => [conversation, ...prev]);
        setActiveId(conversationId);
      } else {
        history = [...active.messages, userMessage];
        // Atualização funcional: preserva mudanças feitas logo antes (ex.: card marcado como confirmado).
        updateConversation(conversationId, (c) => ({ ...c, messages: [...c.messages, userMessage], updatedAt: now }));
      }

      const id = conversationId;
      if (leakedKey) {
        const warning: ChatMessage = { id: uid(), role: 'assistant', content: KEY_WARNING, suggestions: ['/configurar-ia'], createdAt: now };
        updateConversation(id, (c) => ({ ...c, messages: [...c.messages, warning] }));
        return;
      }

      setSending(true);
      try {
        // Comandos `/` e respostas a um comando aberto vão para o motor de comandos (sem IA).
        if (parseSlashCommand(content) || pendingCommand) {
          const response = await apiFetch('/demo/commands', commandResponseSchema, {
            method: 'POST',
            body: JSON.stringify({ text: content, sessionId: pendingCommand?.sessionId ?? null, schoolId }),
          });
          const reply: ChatMessage = { ...commandReply(response), id: uid(), animate: true, createdAt: new Date().toISOString() };
          updateConversation(id, (c) => ({ ...c, messages: [...c.messages, reply], updatedAt: reply.createdAt }));
          // Modo contínuo: grava e já abre a próxima rodada (status "collecting"), então vale o `saved`.
          if (response.status === 'completed' || response.saved) onDataChanged?.();
          return;
        }

        const payload = {
          messages: history
            .filter((m) => !m.error && m.content.trim().length > 0)
            .slice(-HISTORY_LIMIT)
            .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) })),
          schoolId,
        };
        const response = await apiFetch('/demo/chat', demoChatResponseSchema, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        const reply: ChatMessage = {
          id: uid(),
          role: 'assistant',
          content: response.reply,
          tools: response.tools,
          pendingAction: response.pendingAction ? { ...response.pendingAction, status: 'pending' } : null,
          suggestions: response.suggestions,
          animate: true,
          createdAt: new Date().toISOString(),
        };
        updateConversation(id, (c) => ({ ...c, messages: [...c.messages, reply], updatedAt: reply.createdAt }));
      } catch (error) {
        const message =
          error instanceof ApiError
            ? `Não consegui responder agora: ${error.message}`
            : 'Não consegui responder agora. Tente novamente.';
        const reply: ChatMessage = { id: uid(), role: 'assistant', content: message, error: true, createdAt: new Date().toISOString() };
        updateConversation(id, (c) => ({ ...c, messages: [...c.messages, reply] }));
      } finally {
        setSending(false);
      }
    },
    [active, activeId, sending, updateConversation, onDataChanged, schoolId],
  );

  /**
   * Confirmação em duas fases. Comandos `/` gravam de verdade (a resposta vai ao motor);
   * as ações sugeridas pelo assistente sem IA ainda não gravam nada.
   */
  const resolveAction = useCallback(
    (messageId: string, decision: 'confirmed' | 'cancelled') => {
      if (!activeId) return;
      const target = active?.messages.find((m) => m.id === messageId);
      if (!target?.pendingAction || target.pendingAction.status !== 'pending') return;

      updateMessage(activeId, messageId, (m) => ({
        ...m,
        pendingAction: m.pendingAction ? { ...m.pendingAction, status: decision } : null,
      }));

      if (target.command) {
        void send(decision === 'confirmed' ? 'Confirmar' : 'Cancelar');
        return;
      }

      const follow: ChatMessage = {
        id: uid(),
        role: 'assistant',
        content:
          decision === 'confirmed'
            ? `Ação validada: ${target.pendingAction.summary}.\n\n_Atenção: esta ação ainda não é gravada no banco. Para registrar dados, use os comandos \`/\` (digite \`/\` para ver a lista)._`
            : 'Tudo bem, cancelei a ação. Nada foi alterado.',
        animate: true,
        createdAt: new Date().toISOString(),
      };
      updateConversation(activeId, (c) => ({ ...c, messages: [...c.messages, follow], updatedAt: follow.createdAt }));
    },
    [active, activeId, send, updateConversation, updateMessage],
  );

  const finishAnimation = useCallback(
    (messageId: string) => {
      if (activeId) updateMessage(activeId, messageId, (m) => ({ ...m, animate: false }));
    },
    [activeId, updateMessage],
  );

  const newConversation = useCallback(() => setActiveId(null), []);
  const select = useCallback((id: string) => setActiveId(id), []);
  const remove = useCallback(
    (id: string) => {
      setConversations((prev) => prev.filter((c) => c.id !== id));
      if (activeId === id) setActiveId(null);
    },
    [activeId],
  );

  const sorted = useMemo(
    () => [...conversations].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [conversations],
  );

  return { conversations: sorted, active, activeId, sending, send, resolveAction, finishAnimation, newConversation, select, remove };
}

export type ConversationsApi = ReturnType<typeof useConversations>;
