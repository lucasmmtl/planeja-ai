import { mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { PGlite, type Extension } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { diskResources, type Resources } from '../runtime/resources';
import { migrate } from './migrate';
import * as schema from './schema';

export interface DatabaseOptions {
  /**
   * Pasta onde o banco grava seus arquivos (criada se não existir).
   * Omitida, o banco fica só em memória (usado nos testes).
   */
  dataDir?: string;
  /** De onde vêm as migrations e os binários do PGlite. Padrão: disco (repositório). */
  resources?: Resources;
}

function buildDrizzle(client: PGlite) {
  return drizzle({ client, schema, casing: 'snake_case' });
}

export type Database = ReturnType<typeof buildDrizzle>;

export interface DatabaseConnection {
  db: Database;
  /** `select 1` com timeout curto, usado pelo readiness check. */
  ping(timeoutMs?: number): Promise<void>;
  close(): Promise<void>;
}

/** API global do WebAssembly (os tipos do Node só declaram o namespace). */
const wasm = (globalThis as unknown as { WebAssembly: { compile(bytes: Uint8Array): Promise<WebAssembly.Module> } })
  .WebAssembly;

/** Extensão do PGlite carregada de um arquivo `.tar.gz` no disco. */
function extensionFrom(name: string, file: string): Extension {
  return { name, setup: async () => ({ bundlePath: pathToFileURL(file) }) };
}

/**
 * Abre o banco local (PGlite: Postgres compilado para WebAssembly, rodando
 * dentro do próprio processo) e aplica as migrations pendentes.
 *
 * Os binários são passados explicitamente (em vez de o PGlite procurá-los ao
 * lado do próprio módulo) para funcionar igual no executável empacotado.
 */
export async function createDatabase(options: DatabaseOptions = {}): Promise<DatabaseConnection> {
  const resources = options.resources ?? diskResources();
  const binary = (path: string) => {
    const content = resources.read(path);
    if (!content) throw new Error(`Arquivo do banco não encontrado: ${path}`);
    return content;
  };

  if (options.dataDir) mkdirSync(options.dataDir, { recursive: true });

  const [pgliteWasmModule, initdbWasmModule] = await Promise.all([
    wasm.compile(binary('pglite/pglite.wasm')),
    wasm.compile(binary('pglite/initdb.wasm')),
  ]);

  const client = await PGlite.create({
    ...(options.dataDir ? { dataDir: options.dataDir } : {}),
    pgliteWasmModule,
    initdbWasmModule,
    fsBundle: new Blob([new Uint8Array(binary('pglite/pglite.data'))]),
    extensions: {
      pg_trgm: extensionFrom('pg_trgm', resources.filePath('pglite/pg_trgm.tar.gz')),
      unaccent: extensionFrom('unaccent', resources.filePath('pglite/unaccent.tar.gz')),
    },
  });

  try {
    await migrate(client, resources);
    // Mesmo search_path que o papel da API usava no Supabase.
    await client.exec('set search_path = public, extensions');
    // `current_date` no fuso do professor (em UTC, depois das 21h "hoje" já seria amanhã).
    await client.exec(`set timezone = 'America/Sao_Paulo'`);
  } catch (error) {
    await client.close();
    throw error;
  }

  const db = buildDrizzle(client);

  return {
    db,
    async ping(timeoutMs = 2000) {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('database ping timeout')), timeoutMs);
      });
      try {
        await Promise.race([db.execute(sql`select 1`), timeout]);
      } finally {
        clearTimeout(timer);
      }
    },
    close: () => client.close(),
  };
}
