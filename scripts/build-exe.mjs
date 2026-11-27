/**
 * Gera o executável do PlanejAI para Windows: `release/PlanejAI.exe`.
 *
 * Usa o Node Single Executable Application (SEA): uma cópia do node.exe com
 * o código da API, o frontend compilado, as migrations e os binários do banco
 * (PGlite) embutidos. O professor não precisa instalar Node, Docker nem banco.
 *
 * Uso: npm run build:exe
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import { build } from 'esbuild';

const root = join(import.meta.dirname, '..');
const work = join(root, 'build', 'exe');
const release = join(root, 'release');
// `PLANEJAI_EXE_NAME=PlanejAI-teste.exe npm run build:exe` gera com outro nome (ex.: com o PlanejAI aberto).
const exe = join(release, process.env.PLANEJAI_EXE_NAME ?? (process.platform === 'win32' ? 'PlanejAI.exe' : 'PlanejAI'));
const webDist = join(root, 'apps', 'web', 'dist-desktop');
const migrationsDir = join(root, 'apps', 'api', 'migrations');
const require = createRequire(join(root, 'apps', 'api', 'package.json'));
const pgliteDist = dirname(require.resolve('@electric-sql/pglite'));
const version = JSON.parse((await import('node:fs')).readFileSync(join(root, 'package.json'), 'utf8')).version;

const step = (message) => console.log(`\n▸ ${message}`);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', cwd: root, shell: process.platform === 'win32', ...options });
  if (result.status !== 0) {
    console.error(`\nFalhou: ${command} ${args.join(' ')}`);
    process.exit(result.status ?? 1);
  }
}

function walk(dir) {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

// Executável aberto não pode ser sobrescrito no Windows: avisa antes de gastar tempo compilando.
try {
  rmSync(exe, { force: true });
} catch (error) {
  if (error.code !== 'EPERM' && error.code !== 'EBUSY') throw error;
  console.error(`\n${relative(root, exe)} está aberto. Feche o PlanejAI (a janela preta) e rode de novo.`);
  console.error('Ou gere com outro nome: PLANEJAI_EXE_NAME=PlanejAI-teste.exe npm run build:exe');
  process.exit(1);
}

rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
mkdirSync(release, { recursive: true });

step('Compilando o frontend (modo desktop)');
run('npm', ['run', 'build:desktop', '-w', '@planejai/web']);

step('Empacotando a API em um único arquivo');
const mainFile = join(work, 'planejai.cjs');
await build({
  entryPoints: [join(root, 'apps', 'api', 'src', 'desktop.ts')],
  outfile: mainFile,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  // O código é ESM; no executável roda como CommonJS, então `import.meta` é recriado.
  define: {
    'import.meta.url': '__planejai_import_meta_url',
    'import.meta.dirname': '__dirname',
    'process.env.PLANEJAI_VERSION': JSON.stringify(version),
  },
  banner: { js: 'const __planejai_import_meta_url = require("node:url").pathToFileURL(__filename).href;' },
  legalComments: 'none',
  logLevel: 'warning',
});

step('Reunindo os arquivos embutidos');
const assets = {};
const add = (key, file) => {
  if (!existsSync(file)) throw new Error(`Arquivo não encontrado: ${file}`);
  assets[key] = file;
};
for (const name of ['pglite.wasm', 'initdb.wasm', 'pglite.data', 'pg_trgm.tar.gz', 'unaccent.tar.gz']) {
  add(`pglite/${name}`, join(pgliteDist, name));
}
for (const name of readdirSync(migrationsDir).filter((f) => f.endsWith('.sql'))) {
  add(`migrations/${name}`, join(migrationsDir, name));
}
for (const file of walk(webDist)) {
  add(`web/${relative(webDist, file).split(sep).join('/')}`, file);
}
const manifestFile = join(work, 'manifest.json');
writeFileSync(manifestFile, JSON.stringify(Object.keys(assets).sort()));
assets['manifest.json'] = manifestFile;
console.log(`  ${Object.keys(assets).length} arquivos`);

step('Gerando o blob do executável (Node SEA)');
const blob = join(work, 'sea-prep.blob');
const seaConfig = join(work, 'sea-config.json');
writeFileSync(
  seaConfig,
  JSON.stringify(
    { main: mainFile, output: blob, disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false, assets },
    null,
    2,
  ),
);
run(process.execPath, ['--experimental-sea-config', seaConfig], { shell: false });

step(`Criando ${relative(root, exe)}`);
rmSync(exe, { force: true });
copyFileSync(process.execPath, exe);
if (process.platform === 'win32') {
  // Ícone e nome no Explorer, na barra de tarefas e no Gerenciador de Tarefas (antes de embutir o blob).
  const rcedit = createRequire(import.meta.url)('rcedit');
  const fileVersion = `${version}.0`;
  await rcedit(exe, {
    icon: join(root, 'scripts', 'assets', 'planejai.ico'),
    'file-version': fileVersion,
    'product-version': fileVersion,
    'version-string': {
      FileDescription: 'PlanejAI — assistente pedagógico',
      ProductName: 'PlanejAI',
      CompanyName: 'PlanejAI',
      InternalName: 'PlanejAI',
      OriginalFilename: 'PlanejAI.exe',
    },
  });
}
run(process.execPath, [
  require.resolve('postject/dist/cli.js', { paths: [root] }),
  exe,
  'NODE_SEA_BLOB',
  blob,
  '--sentinel-fuse',
  'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
  '--overwrite',
], { shell: false });

writeFileSync(
  join(release, 'LEIA-ME.txt'),
  [
    'PlanejAI — assistente pedagógico',
    '',
    'COMO USAR',
    '1. Dê dois cliques em PlanejAI.exe.',
    '2. Uma janela preta (console) abre e, em seguida, o navegador com o sistema.',
    '   Se o navegador não abrir, acesse http://127.0.0.1:3790',
    '3. No primeiro acesso, informe seu nome e sua escola.',
    '4. Mantenha a janela preta aberta enquanto usa o sistema. Para sair, feche-a.',
    '',
    'ONDE FICAM OS DADOS',
    'Tudo é salvo neste computador, na pasta C:\\PlanejAI',
    '  C:\\PlanejAI\\dados          banco de dados (escolas, turmas, alunos, notas)',
    '  C:\\PlanejAI\\planejai.key   chave que protege a chave de IA cadastrada',
    'Para fazer backup, feche o PlanejAI e copie a pasta C:\\PlanejAI inteira.',
    'O histórico das conversas do chat fica no navegador.',
    '',
    'AVISO DO WINDOWS',
    'Por não ser um programa assinado digitalmente, o Windows pode exibir',
    '"O Windows protegeu o computador". Clique em "Mais informações" > "Executar assim mesmo".',
    '',
  ].join('\r\n'),
);

const sizeMb = (statSync(exe).size / 1024 / 1024).toFixed(0);
console.log(`\n✔ Pronto: ${exe} (${sizeMb} MB)`);
