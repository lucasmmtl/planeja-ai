import { useCallback, useEffect, useState } from 'react';

/** `system` segue o tema do Windows/navegador. */
export type ThemeChoice = 'light' | 'dark' | 'system';

const STORAGE_KEY = 'planejai.theme';
const media = () => window.matchMedia('(prefers-color-scheme: dark)');

function readChoice(): ThemeChoice {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch {
    return 'system';
  }
}

function apply(choice: ThemeChoice) {
  const dark = choice === 'dark' || (choice === 'system' && media().matches);
  document.documentElement.classList.toggle('dark', dark);
}

/**
 * Tema da interface. O valor inicial já foi aplicado por `public/theme-init.js`
 * antes da página aparecer; aqui ele é trocado e salvo no navegador.
 */
export function useTheme() {
  const [choice, setChoice] = useState<ThemeChoice>(readChoice);

  useEffect(() => {
    apply(choice);
    if (choice !== 'system') return;
    // Seguindo o sistema: acompanha a troca de tema do Windows sem recarregar.
    const query = media();
    const onChange = () => apply('system');
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, [choice]);

  const change = useCallback((next: ThemeChoice) => {
    setChoice(next);
    try {
      if (next === 'system') window.localStorage.removeItem(STORAGE_KEY);
      else window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Sem armazenamento: a escolha vale até fechar a aba.
    }
  }, []);

  return { choice, change };
}
