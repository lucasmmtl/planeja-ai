import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Pasta do PlanejAI no computador: `C:\PlanejAI` no Windows (ou
 * `~/PlanejAI` nos demais sistemas). Tudo o que o sistema grava fica nela:
 *
 *   C:\PlanejAI\
 *     dados\        banco de dados (PGlite) com escolas, turmas, alunos, notas…
 *     planejai.key  chave que cifra as chaves de IA guardadas no banco
 */
export function defaultHomeDir(): string {
  return process.platform === 'win32' ? 'C:\\PlanejAI' : join(homedir(), 'PlanejAI');
}

/** Pasta alternativa quando não há permissão para criar a padrão (ex.: `C:\` bloqueado pela TI). */
function fallbackHomeDir(): string {
  const base = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
  return join(base, 'PlanejAI');
}

export interface HomePaths {
  home: string;
  dataDir: string;
  keyFile: string;
  /** `true` quando a pasta padrão não pôde ser criada e foi usada a alternativa. */
  usedFallback: boolean;
}

/** Garante que a pasta do PlanejAI existe e devolve os caminhos usados. */
export function ensureHomeDir(preferred = process.env.PLANEJAI_HOME ?? defaultHomeDir()): HomePaths {
  const paths = (home: string, usedFallback: boolean): HomePaths => ({
    home,
    dataDir: join(home, 'dados'),
    keyFile: join(home, 'planejai.key'),
    usedFallback,
  });

  try {
    mkdirSync(preferred, { recursive: true });
    return paths(preferred, false);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EACCES' && code !== 'EPERM') throw error;
    const fallback = fallbackHomeDir();
    mkdirSync(fallback, { recursive: true });
    return paths(fallback, true);
  }
}
