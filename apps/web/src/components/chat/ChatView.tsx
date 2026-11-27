import { findCommand, type DemoDashboard } from '@planejai/shared';
import { useCallback, useEffect, useRef } from 'react';
import { openCommand, type ConversationsApi } from '../../hooks/useConversations';
import { kpis } from '../../lib/dashboard';
import { formatPct, greeting, plural } from '../../lib/format';
import { IconAlert, IconCalendar, IconChart, IconSchool, Logo } from '../icons';
import { Composer } from './Composer';
import { MessageItem } from './MessageItem';

const STARTERS = [
  { icon: IconCalendar, title: 'Agenda do dia', prompt: 'Quais aulas tenho hoje?' },
  { icon: IconAlert, title: 'Alunos em atenção', prompt: 'Quais alunos precisam de atenção?' },
  { icon: IconChart, title: 'Frequência', prompt: 'Como está a frequência por turma?' },
  { icon: IconSchool, title: 'Cadastrar turma', prompt: '/cadastrar-turma' },
];

export function ChatView({ chat, data }: { chat: ConversationsApi; data: DemoDashboard | null }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const messages = chat.active?.messages ?? [];

  const scrollToBottom = useCallback((smooth = false) => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  }, []);

  useEffect(() => {
    stickToBottom.current = true;
    scrollToBottom(true);
  }, [messages.length, chat.sending, scrollToBottom]);

  useEffect(() => {
    stickToBottom.current = true;
    scrollToBottom();
  }, [chat.activeId, scrollToBottom]);

  // Opções e cards aparecem só depois da animação de digitação: rola para mostrá-los.
  const lastAnimating = Boolean(messages.at(-1)?.animate);
  useEffect(() => {
    if (!lastAnimating) scrollToBottom(true);
  }, [lastAnimating, scrollToBottom]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  if (messages.length === 0) {
    const k = data ? kpis(data) : null;
    return (
      <div className="flex h-full flex-col overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center px-4 py-10">
          <div className="mb-8 text-center">
            <Logo className="mx-auto mb-4 h-11 w-11 rounded-2xl" />
            <h1 className="font-serif text-3xl tracking-tight text-stone-900 sm:text-4xl">{greeting()}! Vamos planejar?</h1>
            <p className="mt-2 text-stone-500">
              {k
                ? `Hoje você tem ${plural(k.lessonsToday, 'aula', 'aulas')}, frequência geral de ${formatPct(k.attendancePct)} e ${plural(k.flagged, 'aluno', 'alunos')} pedindo atenção.`
                : 'Como posso ajudar no seu planejamento hoje?'}
            </p>
          </div>

          <Composer onSend={chat.send} disabled={chat.sending} autoFocus placeholder="Como posso ajudar hoje?" />

          <div className="mt-4 grid gap-2 sm:grid-cols-2">
            {STARTERS.map(({ icon: Icon, title, prompt }) => (
              <button
                key={prompt}
                type="button"
                onClick={() => chat.send(prompt)}
                className="group flex items-start gap-3 rounded-xl border border-stone-200 bg-white/70 px-3.5 py-3 text-left transition hover:border-stone-300 hover:bg-white"
              >
                <Icon width={17} height={17} className="mt-0.5 shrink-0 text-stone-400 group-hover:text-indigo-500" />
                <span>
                  <span className="block text-sm font-medium text-stone-800">{title}</span>
                  <span className="block text-xs text-stone-500">{prompt}</span>
                </span>
              </button>
            ))}
          </div>
          <p className="mt-6 text-center text-xs text-stone-400">
            Perguntas livres são respondidas a partir dos seus dados, sem IA. Comandos <code className="font-mono">/</code> gravam no banco deste computador.
          </p>
        </div>
      </div>
    );
  }

  const last = messages.at(-1);
  const pending = openCommand(chat.active);

  return (
    <div className="flex h-full flex-col">
      <div ref={scrollRef} onScroll={onScroll} className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-6 px-4 pb-6 pt-8">
          {messages.map((m) => (
            <MessageItem
              key={m.id}
              message={m}
              isLast={m.id === last?.id}
              busy={chat.sending}
              onSuggestion={chat.send}
              onResolve={chat.resolveAction}
              onAnimationDone={chat.finishAnimation}
              onProgress={scrollToBottom}
            />
          ))}
          {chat.sending && <Thinking />}
        </div>
      </div>
      <div className="bg-gradient-to-t from-page via-page to-transparent px-4 pb-4 pt-2">
        <div className="mx-auto max-w-3xl">
          {pending && (
            <div className="mb-2 flex items-center justify-between gap-3 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-sm" role="status">
              <span className="flex min-w-0 items-center gap-2 text-indigo-900">
                <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-indigo-500" aria-hidden />
                <span className="truncate">
                  Em andamento: <strong className="font-semibold">{findCommand(pending.name ?? '')?.title ?? `/${pending.name}`}</strong>
                </span>
              </span>
              <button
                type="button"
                onClick={() => void chat.send('/cancelar')}
                disabled={chat.sending}
                className="shrink-0 rounded-lg border border-indigo-200 bg-white px-3 py-1 text-xs font-medium text-indigo-700 transition hover:bg-indigo-100 disabled:opacity-50"
              >
                Cancelar
              </button>
            </div>
          )}
          <Composer
            onSend={chat.send}
            disabled={chat.sending}
            autoFocus
            secret={Boolean(pending?.secret)}
            placeholder={
              pending
                ? pending.placeholder
                  ? `${pending.placeholder} · /cancelar desiste`
                  : `Responda para continuar o /${pending.name} ou digite /cancelar`
                : undefined
            }
          />
          <p className="mt-2 text-center text-[11px] text-stone-400">O PlanejAI pode cometer erros. Confira informações importantes antes de lançar.</p>
        </div>
      </div>
    </div>
  );
}

function Thinking() {
  return (
    <div className="flex items-center gap-3" role="status" aria-live="polite">
      <Logo className="h-7 w-7 shrink-0 animate-pulse rounded-lg" />
      <span className="flex items-center gap-1 text-sm text-stone-500">
        Consultando os dados
        <span className="inline-flex gap-0.5">
          <Dot delay="0ms" />
          <Dot delay="150ms" />
          <Dot delay="300ms" />
        </span>
      </span>
    </div>
  );
}

const Dot = ({ delay }: { delay: string }) => (
  <span className="h-1 w-1 animate-bounce rounded-full bg-stone-400" style={{ animationDelay: delay }} />
);
