import type { Conversation } from '../hooks/useConversations';
import { IconChat, IconDashboard, IconPlus, IconTrash, IconX, Logo } from './icons';
import { ThemeToggle } from './ThemeToggle';

export type View = 'chat' | 'dashboard';

export function Sidebar({
  view,
  onView,
  conversations,
  activeId,
  onNew,
  onSelect,
  onRemove,
  open,
  onClose,
  teacherName,
}: {
  teacherName: string;
  view: View;
  onView: (v: View) => void;
  conversations: Conversation[];
  activeId: string | null;
  onNew: () => void;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <>
      {open && <div className="fixed inset-0 z-30 bg-stone-900/30 md:hidden dark:bg-black/60" onClick={onClose} aria-hidden />}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-72 flex-col border-r border-stone-200 bg-sidebar transition-transform md:static md:z-auto md:w-64 md:translate-x-0 ${
          open ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center justify-between px-4 pb-2 pt-4">
          <div className="flex items-center gap-2.5">
            <Logo />
            <div>
              <div className="text-[15px] font-semibold leading-tight text-stone-900">PlanejAI</div>
              <div className="text-[11px] leading-tight text-stone-500">Assistente pedagógico</div>
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-stone-500 hover:bg-stone-200 md:hidden" aria-label="Fechar menu">
            <IconX width={16} height={16} />
          </button>
        </div>

        <div className="px-3 pt-3">
          <button
            type="button"
            onClick={onNew}
            className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium text-indigo-700 transition hover:bg-indigo-100/60"
          >
            <span className="grid h-6 w-6 place-items-center rounded-full bg-indigo-600 text-white">
              <IconPlus width={14} height={14} />
            </span>
            Nova conversa
          </button>
        </div>

        <nav className="space-y-0.5 px-3 pt-2" aria-label="Seções">
          <NavItem active={view === 'chat'} onClick={() => onView('chat')} icon={<IconChat width={17} height={17} />}>
            Assistente
          </NavItem>
          <NavItem active={view === 'dashboard'} onClick={() => onView('dashboard')} icon={<IconDashboard width={17} height={17} />}>
            Painel de controle
          </NavItem>
        </nav>

        <div className="mt-5 flex min-h-0 flex-1 flex-col px-3">
          <h2 className="px-3 pb-1.5 text-[11px] font-medium uppercase tracking-wide text-stone-500">Recentes</h2>
          <ul className="-mx-1 flex-1 space-y-0.5 overflow-y-auto px-1 pb-3">
            {conversations.length === 0 && <li className="px-3 py-2 text-xs text-stone-500">Suas conversas aparecem aqui.</li>}
            {conversations.map((c) => (
              <li key={c.id} className="group relative">
                <button
                  type="button"
                  onClick={() => onSelect(c.id)}
                  className={`block w-full truncate rounded-lg py-1.5 pl-3 pr-8 text-left text-sm transition ${
                    c.id === activeId && view === 'chat' ? 'bg-stone-200/80 text-stone-900' : 'text-stone-700 hover:bg-stone-200/50'
                  }`}
                  title={c.title}
                >
                  {c.title}
                </button>
                <button
                  type="button"
                  onClick={() => onRemove(c.id)}
                  className="absolute right-1 top-1/2 -translate-y-1/2 rounded-md p-1 text-stone-400 opacity-0 transition hover:bg-stone-300/60 hover:text-stone-700 focus:opacity-100 group-hover:opacity-100"
                  aria-label={`Excluir conversa ${c.title}`}
                >
                  <IconTrash width={14} height={14} />
                </button>
              </li>
            ))}
          </ul>
        </div>

        <div className="border-t border-stone-200 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span className="grid h-8 w-8 place-items-center rounded-full bg-stone-800 text-xs font-semibold text-white">{initials(teacherName)}</span>
            <div className="min-w-0">
              <div className="truncate text-sm font-medium text-stone-900">{teacherName}</div>
              <div className="flex items-center gap-1.5 text-[11px] text-stone-500">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> Dados salvos neste computador
              </div>
            </div>
          </div>
          <div className="mt-3">
            <ThemeToggle />
          </div>
        </div>
      </aside>
    </>
  );
}

function NavItem({ active, onClick, icon, children }: { active: boolean; onClick: () => void; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm transition ${
        active ? 'bg-white font-medium text-stone-900 shadow-sm ring-1 ring-stone-200' : 'text-stone-700 hover:bg-stone-200/50'
      }`}
    >
      <span className={active ? 'text-indigo-600' : 'text-stone-500'}>{icon}</span>
      {children}
    </button>
  );
}

/** "Maria Clara Souza" → "MS". */
function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? '?';
  const last = parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : '';
  return (first + last).toUpperCase();
}
