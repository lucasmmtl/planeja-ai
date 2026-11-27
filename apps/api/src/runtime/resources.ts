import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Arquivos de que a aplicação precisa em tempo de execução, endereçados por
 * caminhos lógicos com `/`:
 *
 * - `migrations/<arquivo>.sql`  migrations do banco
 * - `pglite/<arquivo>`          binários do PGlite (wasm, dados e extensões)
 * - `web/<arquivo>`             frontend compilado (só no executável)
 *
 * Em desenvolvimento e nos testes vêm do disco (repositório e node_modules);
 * no executável vêm dos assets embutidos (Node SEA). O resto do código não
 * sabe a diferença.
 */
export interface Resources {
  /** Caminhos lógicos que começam com `prefix`, em ordem alfabética. */
  list(prefix: string): string[];
  /** Conteúdo do arquivo, ou `undefined` se não existir. */
  read(path: string): Buffer | undefined;
  /** Caminho de um arquivo real no disco (o PGlite carrega extensões por caminho). */
  filePath(path: string): string;
}

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

/** Sobe a partir deste arquivo até achar a pasta do pacote da API (a que tem `migrations/`). */
function findApiRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, 'migrations', 'meta', '_journal.json'))) return dir;
    dir = dirname(dir);
  }
  throw new Error('Pasta de migrations da API não encontrada.');
}

/** Recursos lidos do repositório (desenvolvimento, testes e `npm start`). */
export function diskResources(options: { webDist?: string } = {}): Resources {
  const apiRoot = findApiRoot();
  const pgliteDist = dirname(createRequire(import.meta.url).resolve('@electric-sql/pglite'));
  const roots: Record<string, string> = {
    migrations: join(apiRoot, 'migrations'),
    pglite: pgliteDist,
    ...(options.webDist ? { web: options.webDist } : {}),
  };

  const resolve = (path: string): string | undefined => {
    const [root, ...rest] = path.split('/');
    const base = root ? roots[root] : undefined;
    return base ? join(base, ...rest) : undefined;
  };

  return {
    list(prefix) {
      const root = prefix.split('/')[0]!;
      const base = roots[root];
      if (!base) return [];
      return walk(base)
        .map((file) => `${root}/${relative(base, file).split(sep).join('/')}`)
        .filter((path) => path.startsWith(prefix))
        .sort();
    },
    read(path) {
      const file = resolve(path);
      return file && existsSync(file) && statSync(file).isFile() ? readFileSync(file) : undefined;
    },
    filePath(path) {
      const file = resolve(path);
      if (!file || !existsSync(file)) throw new Error(`Recurso não encontrado: ${path}`);
      return file;
    },
  };
}

/** Nome do arquivo com a lista de assets embutidos no executável. */
export const SEA_MANIFEST = 'manifest.json';

/**
 * Recursos embutidos no executável (Node Single Executable Application).
 * Arquivos que precisam existir no disco são extraídos uma vez para uma pasta
 * temporária identificada pelo hash do conteúdo.
 */
export function seaResources(): Resources {
  // `node:sea` só existe dentro do executável; o require é resolvido em tempo de execução.
  const sea = createRequire(import.meta.url)('node:sea') as {
    getAsset(key: string): ArrayBuffer;
  };
  const manifest = JSON.parse(Buffer.from(sea.getAsset(SEA_MANIFEST)).toString('utf8')) as string[];
  const keys = new Set(manifest);
  const extracted = new Map<string, string>();

  const read = (path: string) => (keys.has(path) ? Buffer.from(sea.getAsset(path)) : undefined);

  return {
    list: (prefix) => manifest.filter((key) => key.startsWith(prefix)).sort(),
    read,
    filePath(path) {
      const cached = extracted.get(path);
      if (cached) return cached;
      const content = read(path);
      if (!content) throw new Error(`Recurso não encontrado: ${path}`);
      const hash = createHash('sha256').update(content).digest('hex').slice(0, 16);
      const file = join(tmpdir(), 'planejai', hash, ...path.split('/'));
      if (!existsSync(file)) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, content);
      }
      extracted.set(path, file);
      return file;
    },
  };
}

/** `true` quando o processo é o executável empacotado. */
export function isSea(): boolean {
  try {
    const sea = createRequire(import.meta.url)('node:sea') as { isSea(): boolean };
    return sea.isSea();
  } catch {
    return false;
  }
}
