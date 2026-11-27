import type { ComponentType, SVGProps } from 'react';
import { useTheme, type ThemeChoice } from '../lib/theme';
import { IconMonitor, IconMoon, IconSun } from './icons';

const OPTIONS: { value: ThemeChoice; label: string; Icon: ComponentType<SVGProps<SVGSVGElement>> }[] = [
  { value: 'light', label: 'Claro', Icon: IconSun },
  { value: 'dark', label: 'Escuro', Icon: IconMoon },
  { value: 'system', label: 'Sistema', Icon: IconMonitor },
];

/** Tema claro, escuro ou igual ao do sistema. A escolha fica salva no navegador. */
export function ThemeToggle() {
  const { choice, change } = useTheme();

  return (
    <div role="radiogroup" aria-label="Tema" className="flex rounded-xl border border-stone-200 bg-stone-100/60 p-0.5">
      {OPTIONS.map(({ value, label, Icon }) => {
        const active = choice === value;
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => change(value)}
            title={value === 'system' ? 'Seguir o tema do sistema' : `Tema ${label.toLowerCase()}`}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-1 text-xs transition ${
              active ? 'bg-white font-medium text-stone-900 shadow-sm ring-1 ring-stone-200' : 'text-stone-500 hover:text-stone-800'
            }`}
          >
            <Icon width={14} height={14} />
            {label}
          </button>
        );
      })}
    </div>
  );
}
