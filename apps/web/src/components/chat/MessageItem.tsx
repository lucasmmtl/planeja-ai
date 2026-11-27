import type { ChatToolCall } from '@planejai/shared';
import { useEffect, useState } from 'react';
import type { ChatMessage, PendingAction } from '../../hooks/useConversations';
import { Markdown } from '../Markdown';
import { IconAlert, IconCheck, IconChevron, IconTool, IconX, Logo } from '../icons';

export function MessageItem({
  message,
  isLast,
  busy,
  onSuggestion,
  onResolve,
  onAnimationDone,
  onProgress,
}: {
  message: ChatMessage;
  isLast: boolean;
  busy: boolean;
  onSuggestion: (text: string) => void;
  onResolve: (id: string, decision: 'confirmed' | 'cancelled') => void;
  onAnimationDone: (id: string) => void;
  onProgress: () => void;
}) {
  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-stone-200/70 px-4 py-2.5 text-[15px] leading-relaxed text-stone-900">
          {message.content}
        </div>
      </div>
    );
  }

  return (
    <AssistantMessage
      message={message}
      isLast={isLast}
      busy={busy}
      onSuggestion={onSuggestion}
      onResolve={onResolve}
      onAnimationDone={onAnimationDone}
      onProgress={onProgress}
    />
  );
}

function AssistantMessage({
  message,
  isLast,
  busy,
  onSuggestion,
  onResolve,
  onAnimationDone,
  onProgress,
}: {
  message: ChatMessage;
  isLast: boolean;
  busy: boolean;
  onSuggestion: (text: string) => void;
  onResolve: (id: string, decision: 'confirmed' | 'cancelled') => void;
  onAnimationDone: (id: string) => void;
  onProgress: () => void;
}) {
  const text = useTypewriter(message.content, Boolean(message.animate), () => onAnimationDone(message.id), onProgress);
  const typing = Boolean(message.animate);

  return (
    <div className="flex gap-3">
      <Logo className="mt-0.5 h-7 w-7 shrink-0 rounded-lg" />
      <div className="min-w-0 flex-1 space-y-3">
        {message.tools && message.tools.length > 0 && <ToolCalls tools={message.tools} />}

        {message.error ? (
          <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-sm text-rose-800">
            <IconAlert width={16} height={16} className="mt-0.5 shrink-0" />
            {message.content}
          </div>
        ) : (
          <Markdown text={text} />
        )}

        {!typing && message.pendingAction && (
          <ActionCard
            action={message.pendingAction}
            // Confirmação de comando só vale enquanto for a última pergunta do diálogo.
            interactive={!message.command || (isLast && !busy)}
            onResolve={(d) => onResolve(message.id, d)}
          />
        )}

        {!typing && isLast && !busy && message.suggestions && message.suggestions.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-1">
            {message.suggestions.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => onSuggestion(s)}
                className="rounded-full border border-stone-200 bg-white px-3 py-1.5 text-xs text-stone-700 transition hover:border-indigo-200 hover:bg-indigo-50 hover:text-indigo-700"
              >
                {s}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function ToolCalls({ tools }: { tools: ChatToolCall[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-xl border border-stone-200 bg-stone-50/70 text-xs">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-stone-600"
        aria-expanded={open}
      >
        <IconTool width={14} height={14} className="text-stone-400" />
        <span className="flex-1 truncate">
          {tools.length === 1 ? tools[0]!.label : `Usou ${tools.length} ferramentas`}
          <span className="text-stone-400"> · {tools.map((t) => t.summary).join(' · ')}</span>
        </span>
        <IconChevron width={14} height={14} className={`text-stone-400 transition ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <ul className="space-y-1.5 border-t border-stone-200 px-3 py-2">
          {tools.map((t, i) => (
            <li key={i} className="flex items-center gap-2">
              <IconCheck width={13} height={13} className="text-emerald-600" />
              <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px] text-stone-700 ring-1 ring-stone-200">{t.name}</code>
              <span className="text-stone-600">{t.label}</span>
              <span className="text-stone-400">— {t.summary}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ActionCard({
  action,
  interactive,
  onResolve,
}: {
  action: PendingAction;
  interactive: boolean;
  onResolve: (d: 'confirmed' | 'cancelled') => void;
}) {
  const resolved = action.status !== 'pending' || !interactive;
  return (
    <div
      className={`rounded-xl border p-3.5 ${
        action.status === 'confirmed'
          ? 'border-emerald-200 bg-emerald-50/60'
          : action.status === 'cancelled'
            ? 'border-stone-200 bg-stone-50'
            : 'border-amber-200 bg-amber-50/60'
      }`}
    >
      <div className="flex items-start gap-2.5">
        <span
          className={`mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-md ${
            action.status === 'confirmed' ? 'bg-emerald-100 text-emerald-700' : action.status === 'cancelled' ? 'bg-stone-200 text-stone-500' : 'bg-amber-100 text-amber-700'
          }`}
        >
          {action.status === 'confirmed' ? <IconCheck width={14} height={14} /> : action.status === 'cancelled' ? <IconX width={14} height={14} /> : <IconAlert width={14} height={14} />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium uppercase tracking-wide text-stone-500">
            {action.status === 'pending' ? 'Confirmação necessária' : action.status === 'confirmed' ? 'Confirmado' : 'Cancelado'}
            <code className="ml-2 font-mono normal-case tracking-normal text-stone-400">{action.toolName}</code>
          </div>
          <p className={`mt-1 text-sm ${action.status === 'cancelled' ? 'text-stone-500 line-through' : 'text-stone-900'}`}>{action.summary}</p>
          {!resolved && (
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => onResolve('confirmed')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-stone-700"
              >
                <IconCheck width={14} height={14} /> Confirmar
              </button>
              <button
                type="button"
                onClick={() => onResolve('cancelled')}
                className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium text-stone-700 transition hover:bg-stone-50"
              >
                Cancelar
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Revela o texto aos poucos (simula streaming). Respeita "reduzir movimento". */
function useTypewriter(full: string, animate: boolean, onDone: () => void, onProgress: () => void) {
  const [count, setCount] = useState(animate ? 0 : full.length);

  useEffect(() => {
    if (!animate) {
      setCount(full.length);
      return;
    }
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      setCount(full.length);
      onDone();
      return;
    }
    const step = Math.max(3, Math.ceil(full.length / 90));
    let current = 0;
    const timer = window.setInterval(() => {
      current = Math.min(full.length, current + step);
      setCount(current);
      onProgress();
      if (current >= full.length) {
        window.clearInterval(timer);
        onDone();
      }
    }, 16);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animate, full]);

  if (!animate) return full;
  // Evita exibir linha de tabela pela metade: corta na última quebra de linha quando dentro de tabela.
  const partial = full.slice(0, count);
  const lastBreak = partial.lastIndexOf('\n');
  const tail = partial.slice(lastBreak + 1);
  return tail.trimStart().startsWith('|') ? partial.slice(0, lastBreak) : partial;
}
