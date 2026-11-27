import type { DemoDashboard } from '@planejai/shared';
import { kpis } from '../lib/dashboard';
import { formatDate, formatGrade, formatPct, formatWeekday } from '../lib/format';
import { AttentionList, TodaySchedule, type AskFn } from './dashboard/widgets';
import { IconArrowRight, IconX } from './icons';

/** Painel lateral do chat: resumo rápido dos dados que a IA consegue consultar. */
export function ContextPanel({
  data,
  onAsk,
  onOpenDashboard,
  onClose,
}: {
  data: DemoDashboard;
  onAsk: AskFn;
  onOpenDashboard: () => void;
  onClose: () => void;
}) {
  const k = kpis(data);
  const stats = [
    { label: 'Turmas', value: String(k.classes) },
    { label: 'Alunos', value: String(k.students) },
    { label: 'Frequência', value: formatPct(k.attendancePct) },
    { label: 'Média', value: formatGrade(k.average) },
  ];

  return (
    <aside className="flex h-full w-80 shrink-0 flex-col border-l border-stone-200 bg-white" aria-label="Resumo dos dados">
      <div className="flex items-center justify-between border-b border-stone-100 px-4 py-3">
        <div>
          <h2 className="text-sm font-semibold text-stone-900">Resumo</h2>
          <p className="text-xs text-stone-500 first-letter:uppercase">
            {formatWeekday(data.today)}, {formatDate(data.today)}
          </p>
        </div>
        <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700" aria-label="Fechar resumo">
          <IconX width={16} height={16} />
        </button>
      </div>

      <div className="flex-1 space-y-6 overflow-y-auto px-4 py-4">
        <div className="grid grid-cols-2 gap-2">
          {stats.map((s) => (
            <div key={s.label} className="rounded-xl bg-stone-50 px-3 py-2.5">
              <div className="text-[11px] text-stone-500">{s.label}</div>
              <div className="text-lg font-semibold tabular-nums text-stone-900">{s.value}</div>
            </div>
          ))}
        </div>

        <section>
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-stone-500">Aulas de hoje</h3>
          <TodaySchedule data={data} onAsk={onAsk} compact />
        </section>

        <section>
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500">Precisam de atenção</h3>
          <AttentionList data={data} onAsk={onAsk} limit={5} compact />
        </section>
      </div>

      <div className="border-t border-stone-100 p-3">
        <button
          type="button"
          onClick={onOpenDashboard}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-stone-900 px-3 py-2 text-sm font-medium text-white transition hover:bg-stone-700"
        >
          Abrir painel completo <IconArrowRight width={15} height={15} />
        </button>
      </div>
    </aside>
  );
}
