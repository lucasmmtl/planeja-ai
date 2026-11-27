import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { buildApp } from './app';
import { loadEnv } from './config/env';
import { ensureHomeDir } from './runtime/paths';
import { diskResources, isSea, seaResources } from './runtime/resources';

/**
 * Ponto de entrada do executável (PlanejAI.exe).
 *
 * - Cria `C:\PlanejAI` (dados + chave de criptografia) na primeira execução.
 * - Sobe a API e o frontend no mesmo endereço, só para este computador (127.0.0.1).
 * - Abre o navegador padrão. Fechar a janela do console encerra o sistema.
 */

const PORT = Number(process.env.PLANEJAI_PORT ?? 3790);
const URL_LOCAL = `http://127.0.0.1:${PORT}`;

function openBrowser(url: string): void {
  if (process.env.PLANEJAI_NO_BROWSER === '1') return;
  const [command, args] =
    process.platform === 'win32'
      ? ['explorer.exe', [url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  spawn(command, args as string[], { detached: true, stdio: 'ignore' }).on('error', () => undefined).unref();
}

/** Chave que cifra as chaves de IA dos professores no banco. Gerada uma vez e guardada na pasta do PlanejAI. */
function loadOrCreateKey(file: string): string {
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  const key = randomBytes(32).toString('base64');
  writeFileSync(file, `${key}\n`, { mode: 0o600 });
  return key;
}

/** Já existe um PlanejAI aberto nesta porta? (evita dois processos no mesmo banco) */
async function alreadyRunning(): Promise<boolean> {
  try {
    const response = await fetch(`${URL_LOCAL}/health`, { signal: AbortSignal.timeout(1500) });
    const body = (await response.json()) as { service?: string };
    return body.service === 'planejai-api';
  } catch {
    return false;
  }
}

async function waitForEnter(): Promise<void> {
  if (!process.stdin.isTTY) return;
  console.log('\nPressione Enter para fechar.');
  await new Promise<void>((resolve) => process.stdin.once('data', () => resolve()));
}

async function main(): Promise<void> {
  console.log('PlanejAI — assistente pedagógico\n');

  if (await alreadyRunning()) {
    console.log(`O PlanejAI já está aberto. Abrindo ${URL_LOCAL} no navegador…`);
    openBrowser(URL_LOCAL);
    setTimeout(() => process.exit(0), 1500);
    return;
  }

  // `PlanejAI.exe --pasta=D:\Outra\Pasta` usa outra pasta de dados (padrão: C:\PlanejAI).
  const folderArg = process.argv.find((arg) => arg.startsWith('--pasta='))?.slice('--pasta='.length);
  const paths = ensureHomeDir(folderArg || undefined);
  console.log(`Pasta de dados: ${paths.home}`);
  if (paths.usedFallback) {
    console.log('  (sem permissão para criar C:\\PlanejAI; usando a pasta do usuário)');
  }

  const env = loadEnv({
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(PORT),
    LOG_LEVEL: process.env.PLANEJAI_LOG_LEVEL ?? 'warn',
    APP_VERSION: process.env.PLANEJAI_VERSION ?? '0.1.0',
    CORS_ORIGINS: URL_LOCAL,
    PLANEJAI_DATA_DIR: paths.dataDir,
    CREDENTIALS_ENCRYPTION_KEY: loadOrCreateKey(paths.keyFile),
    ...(process.env.GEMINI_MODEL ? { GEMINI_MODEL: process.env.GEMINI_MODEL } : {}),
  });

  console.log('Iniciando o banco de dados…');
  const resources = isSea() ? seaResources() : diskResources({ webDist: process.env.PLANEJAI_WEB_DIST });
  const app = await buildApp(env, { resources, serveWeb: true });

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    console.log('\nEncerrando e salvando os dados…');
    try {
      await app.close();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
  // Windows: fechar a janela do console envia SIGHUP (há alguns segundos para encerrar).
  process.on('SIGHUP', () => void shutdown());

  try {
    await app.listen({ host: env.HOST, port: env.PORT });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      throw new Error(`A porta ${PORT} está em uso por outro programa. Feche-o ou defina outra porta em PLANEJAI_PORT.`);
    }
    throw error;
  }

  console.log(`\nPronto! O PlanejAI está aberto em ${URL_LOCAL}`);
  console.log('Mantenha esta janela aberta enquanto usa o sistema. Para sair, feche-a.\n');
  openBrowser(URL_LOCAL);
}

main().catch(async (error: unknown) => {
  console.error('\nNão foi possível iniciar o PlanejAI:');
  console.error(error instanceof Error ? error.message : error);
  await waitForEnter();
  process.exit(1);
});
