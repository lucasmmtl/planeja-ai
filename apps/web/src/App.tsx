import { filterBySchool, type LocalProfile } from '@planejai/shared';
import { useCallback, useMemo, useState } from 'react';
import { AddSchoolDialog } from './components/AddSchoolDialog';
import { ChatView } from './components/chat/ChatView';
import { ContextPanel } from './components/ContextPanel';
import { DashboardView } from './components/dashboard/DashboardView';
import { IconAlert, IconMenu, IconPanel, IconPlus, IconRefresh } from './components/icons';
import { SetupView } from './components/SetupView';
import { SchoolSelect } from './components/SchoolSelect';
import { Sidebar, type View } from './components/Sidebar';
import { useConversations } from './hooks/useConversations';
import { useDashboard } from './hooks/useDashboard';
import { useLocalProfile } from './hooks/useLocalProfile';

const wideScreen = () => typeof window !== 'undefined' && window.innerWidth >= 1280;

/**
 * Layout principal: barra lateral (navegação + conversas), assistente em chat
 * e painel de controle. Rotas de demonstração, sem login (dados fictícios).
 */
export function App() {
  const { status, reload, refresh, setup, update } = useLocalProfile();

  if (status.state === 'loading') {
    return <div className="grid h-full place-items-center bg-page text-sm text-stone-500">Carregando…</div>;
  }
  if (status.state === 'error') {
    return (
      <div className="h-full bg-page">
        <ErrorState message={status.message} onRetry={reload} />
      </div>
    );
  }
  if (!status.profile.configured || !status.profile.teacher) {
    return <SetupView onSubmit={setup} />;
  }
  return <Workspace profile={status.profile} teacherName={status.profile.teacher.fullName} onProfileChange={update} onProfileRefresh={refresh} />;
}

const SCHOOL_KEY = 'planejai.school';

function readStoredSchool(): string | null {
  try {
    return window.localStorage.getItem(SCHOOL_KEY);
  } catch {
    return null;
  }
}

function Workspace({
  profile,
  teacherName,
  onProfileChange,
  onProfileRefresh,
}: {
  profile: LocalProfile;
  teacherName: string;
  onProfileChange: (profile: LocalProfile) => void;
  /** Relê as escolas (um comando pode ter editado ou excluído uma). */
  onProfileRefresh: () => void;
}) {
  const { status, reload } = useDashboard();
  const [storedSchool, setStoredSchool] = useState<string | null>(readStoredSchool);
  const [addingSchool, setAddingSchool] = useState(false);

  // Escola em foco: a escolhida (se ainda existir); com uma escola só, ela; senão, todas.
  const schools = profile.schools;
  const schoolId = schools.some((s) => s.id === storedSchool)
    ? storedSchool
    : schools.length === 1
      ? schools[0]!.id
      : null;

  const selectSchool = useCallback((id: string | null) => {
    setStoredSchool(id);
    try {
      if (id) window.localStorage.setItem(SCHOOL_KEY, id);
      else window.localStorage.removeItem(SCHOOL_KEY);
    } catch {
      // Sem armazenamento: a escolha vale só nesta aba.
    }
  }, []);

  const onDataChanged = useCallback(() => {
    reload();
    onProfileRefresh();
  }, [reload, onProfileRefresh]);
  const chat = useConversations({ onDataChanged, schoolId });
  const [view, setView] = useState<View>('chat');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(wideScreen);

  const rawData = status.state === 'ready' ? status.data : null;
  const data = useMemo(() => (rawData ? filterBySchool(rawData, schoolId) : null), [rawData, schoolId]);

  const ask = useCallback(
    (prompt: string) => {
      setView('chat');
      void chat.send(prompt, { fresh: true });
    },
    [chat],
  );

  const goTo = (v: View) => {
    setView(v);
    setSidebarOpen(false);
  };

  const title = view === 'dashboard' ? 'Painel de controle' : (chat.active?.title ?? 'Nova conversa');

  return (
    <div className="flex h-full bg-page text-stone-800">
      <Sidebar
        teacherName={teacherName}
        view={view}
        onView={goTo}
        conversations={chat.conversations}
        activeId={chat.activeId}
        onNew={() => {
          chat.newConversation();
          goTo('chat');
        }}
        onSelect={(id) => {
          chat.select(id);
          goTo('chat');
        }}
        onRemove={chat.remove}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-stone-200/70 px-3 sm:px-4">
          <button type="button" onClick={() => setSidebarOpen(true)} className="rounded-lg p-2 text-stone-600 hover:bg-stone-200/60 md:hidden" aria-label="Abrir menu">
            <IconMenu width={18} height={18} />
          </button>
          <h1 className="min-w-0 flex-1 truncate text-sm font-medium text-stone-800">{title}</h1>

          <SchoolSelect schools={schools} value={schoolId} onChange={selectSchool} onAdd={() => setAddingSchool(true)} />

          {view === 'chat' && chat.active && (
            <button type="button" onClick={chat.newConversation} className="rounded-lg p-2 text-stone-600 hover:bg-stone-200/60" aria-label="Nova conversa" title="Nova conversa">
              <IconPlus width={18} height={18} />
            </button>
          )}
          {view === 'chat' && data && (
            <button
              type="button"
              onClick={() => setPanelOpen((v) => !v)}
              className={`hidden rounded-lg p-2 transition lg:block ${panelOpen ? 'bg-stone-200/70 text-stone-900' : 'text-stone-600 hover:bg-stone-200/60'}`}
              aria-label={panelOpen ? 'Ocultar resumo' : 'Mostrar resumo'}
              aria-pressed={panelOpen}
              title="Resumo dos dados"
            >
              <IconPanel width={18} height={18} />
            </button>
          )}
        </header>

        <main className="flex min-h-0 flex-1">
          {view === 'chat' ? (
            <>
              <div className="min-w-0 flex-1">
                <ChatView chat={chat} data={data} />
              </div>
              {panelOpen && data && (
                <div className="hidden lg:flex">
                  <ContextPanel data={data} onAsk={ask} onOpenDashboard={() => goTo('dashboard')} onClose={() => setPanelOpen(false)} />
                </div>
              )}
            </>
          ) : (
            <div className="min-w-0 flex-1">
              {status.state === 'loading' && <DashboardSkeleton />}
              {status.state === 'error' && <ErrorState message={status.message} onRetry={reload} />}
              {status.state === 'ready' && data && <DashboardView data={data} refreshing={status.refreshing} onReload={reload} onAsk={ask} />}
            </div>
          )}
        </main>
      </div>

      {addingSchool && (
        <AddSchoolDialog
          onClose={() => setAddingSchool(false)}
          onCreated={(result) => {
            onProfileChange(result.profile);
            selectSchool(result.schoolId);
            setAddingSchool(false);
            reload();
          }}
        />
      )}
    </div>
  );
}

function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="grid h-full place-items-center px-4">
      <div className="max-w-md rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-sm">
        <span className="mx-auto grid h-10 w-10 place-items-center rounded-xl bg-rose-50 text-rose-600">
          <IconAlert width={20} height={20} />
        </span>
        <h2 className="mt-3 font-semibold text-stone-900">Não foi possível carregar os dados</h2>
        <p className="mt-1 text-sm text-stone-600">
          {message} Verifique se a janela do PlanejAI continua aberta e tente novamente.
        </p>
        <button type="button" onClick={onRetry} className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-stone-900 px-4 py-2 text-sm font-medium text-white hover:bg-stone-700">
          <IconRefresh width={15} height={15} /> Tentar novamente
        </button>
      </div>
    </div>
  );
}

function DashboardSkeleton() {
  return (
    <div className="mx-auto max-w-7xl animate-pulse px-4 py-6 sm:px-6 lg:px-8" aria-busy="true" aria-label="Carregando painel">
      <div className="mb-6 h-8 w-64 rounded-lg bg-stone-200" />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="h-24 rounded-2xl bg-stone-200/70" />
        ))}
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <div className="h-72 rounded-2xl bg-stone-200/70 lg:col-span-2" />
        <div className="h-72 rounded-2xl bg-stone-200/70" />
      </div>
    </div>
  );
}
