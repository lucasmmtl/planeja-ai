import type { LocalProfile } from '@planejai/shared';
import { IconSchool } from './icons';

const ALL = '';
const ADD = '__adicionar__';

/**
 * Escola em foco, no topo da tela. Painel, resumo, assistente e comandos `/`
 * passam a mostrar e gravar só dados dela. "Todas as escolas" só aparece com mais de uma.
 */
export function SchoolSelect({
  schools,
  value,
  onChange,
  onAdd,
}: {
  schools: LocalProfile['schools'];
  value: string | null;
  onChange: (schoolId: string | null) => void;
  onAdd: () => void;
}) {
  return (
    <label className="relative flex min-w-0 max-w-[16rem] items-center sm:max-w-xs">
      <span className="sr-only">Escola</span>
      <IconSchool width={15} height={15} className="pointer-events-none absolute left-2.5 text-stone-500" aria-hidden />
      <select
        value={value ?? ALL}
        onChange={(e) => {
          if (e.target.value === ADD) {
            onAdd();
            return;
          }
          onChange(e.target.value || null);
        }}
        className="w-full min-w-0 cursor-pointer appearance-none truncate rounded-xl border border-stone-200 bg-white py-1.5 pl-8 pr-8 text-sm font-medium text-stone-800 outline-none transition hover:border-stone-300 focus:border-stone-500 focus:ring-2 focus:ring-stone-200"
        title="Escolher a escola"
      >
        {schools.length > 1 && <option value={ALL}>Todas as escolas</option>}
        {schools.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
        <option value={ADD}>+ Adicionar escola…</option>
      </select>
      <svg viewBox="0 0 20 20" width="14" height="14" fill="currentColor" className="pointer-events-none absolute right-2.5 text-stone-500" aria-hidden>
        <path d="M5.3 7.3a1 1 0 0 1 1.4 0L10 10.6l3.3-3.3a1 1 0 1 1 1.4 1.4l-4 4a1 1 0 0 1-1.4 0l-4-4a1 1 0 0 1 0-1.4Z" />
      </svg>
    </label>
  );
}
