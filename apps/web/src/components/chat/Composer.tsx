import { filterCommands } from '@planejai/shared';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { IconSend } from '../icons';

export function Composer({
  onSend,
  disabled,
  autoFocus,
  secret = false,
  placeholder = 'Pergunte algo ou digite / para ver os comandos',
}: {
  onSend: (text: string) => void;
  disabled: boolean;
  autoFocus?: boolean;
  /** Pede um segredo (chave de API): campo de senha, sem corretor nem autocompletar. */
  secret?: boolean;
  placeholder?: string;
}) {
  const [text, setText] = useState('');
  const [highlight, setHighlight] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const secretRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  // Menu aberto enquanto o texto é só "/algo" (sem espaço).
  const query = /^\/\S*$/.test(text) ? text : null;
  const matches = useMemo(() => (query === null ? [] : filterCommands(query)), [query]);
  const menuOpen = query !== null && !dismissed && matches.length > 0;

  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);

  // Ao entrar ou sair do campo secreto, limpa o texto e foca o campo certo.
  useEffect(() => {
    setText('');
    (secret ? secretRef.current : ref.current)?.focus();
  }, [secret]);

  useEffect(() => {
    setHighlight(0);
    setDismissed(false);
  }, [query]);

  // Cresce com o conteúdo até ~8 linhas.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  const sendText = (value: string) => {
    if (!value.trim() || disabled) return;
    onSend(value);
    setText('');
  };

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    sendText(text);
  };

  const pick = (name: string) => {
    sendText(`/${name}`);
    ref.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (menuOpen) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        setHighlight((h) => (h + delta + matches.length) % matches.length);
        return;
      }
      if (event.key === 'Tab') {
        event.preventDefault();
        setText(`/${matches[highlight]!.name}`);
        return;
      }
      if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
        event.preventDefault();
        pick(matches[highlight]!.name);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setDismissed(true);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <form
      onSubmit={submit}
      className="relative rounded-2xl border border-stone-200 bg-white p-2 shadow-[0_2px_12px_rgba(0,0,0,0.06)] transition focus-within:border-stone-300 focus-within:shadow-[0_2px_16px_rgba(0,0,0,0.09)]"
    >
      {menuOpen && (
        <div className="absolute inset-x-0 bottom-full z-20 mb-2 overflow-hidden rounded-xl border border-stone-200 bg-white shadow-[0_8px_30px_rgba(0,0,0,0.12)]">
          <div className="border-b border-stone-100 px-3 py-2 text-[11px] font-medium uppercase tracking-wide text-stone-400">Comandos</div>
          <ul id={listId} role="listbox" aria-label="Comandos disponíveis" className="max-h-72 overflow-y-auto py-1">
            {matches.map((c, i) => (
              <li key={c.name} role="option" aria-selected={i === highlight}>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setHighlight(i)}
                  onClick={() => pick(c.name)}
                  className={`flex w-full items-start gap-3 px-3 py-2 text-left transition ${i === highlight ? 'bg-indigo-50' : 'hover:bg-stone-50'}`}
                >
                  <code className={`shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[13px] ${i === highlight ? 'bg-white text-indigo-700 ring-1 ring-indigo-200' : 'bg-stone-100 text-stone-700'}`}>
                    /{c.name}
                  </code>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-stone-800">{c.title}</span>
                    <span className="block text-xs text-stone-500">{c.description}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="border-t border-stone-100 px-3 py-1.5 text-[11px] text-stone-400">↑↓ navega · Enter executa · Tab completa · Esc fecha</div>
        </div>
      )}

      <label htmlFor="composer" className="sr-only">
        Mensagem para o assistente
      </label>
      {secret ? (
        <input
          id="composer"
          ref={secretRef}
          type="password"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={placeholder}
          maxLength={4000}
          autoComplete="off"
          spellCheck={false}
          className="block w-full bg-transparent px-2.5 py-2 font-mono text-[15px] text-stone-900 outline-none placeholder:font-sans placeholder:text-stone-400"
        />
      ) : (
        <textarea
          id="composer"
          ref={ref}
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          maxLength={4000}
          role="combobox"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? listId : undefined}
          aria-autocomplete="list"
          className="block max-h-[200px] w-full resize-none bg-transparent px-2.5 py-2 text-[15px] text-stone-900 outline-none placeholder:text-stone-400"
        />
      )}
      <div className="flex items-center justify-between px-1.5 pb-0.5">
        <span className="text-[11px] text-stone-400">
          <kbd className="font-sans">/</kbd> comandos · Enter envia · Shift+Enter quebra linha
        </span>
        <button
          type="submit"
          disabled={disabled || !text.trim()}
          className="grid h-8 w-8 place-items-center rounded-lg bg-indigo-600 text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-stone-200 disabled:text-stone-400"
          aria-label="Enviar mensagem"
        >
          <IconSend width={16} height={16} />
        </button>
      </div>
    </form>
  );
}
