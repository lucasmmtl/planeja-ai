import { extname } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Resources } from '../../runtime/resources';

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

/** Prefixos da API: nunca caem no `index.html` do frontend. */
const API_PREFIXES = ['/health', '/demo/', '/local/'];

/**
 * Serve o frontend compilado (Vite) pela própria API, na mesma origem.
 * Usado pelo executável: o professor abre um único endereço no navegador.
 */
export async function webRoutes(app: FastifyInstance, options: { resources: Resources }): Promise<void> {
  const { resources } = options;
  const index = resources.read('web/index.html');
  if (!index) throw new Error('Frontend compilado não encontrado (web/index.html).');

  app.get('/*', { config: { rateLimit: false } }, async (request, reply) => {
    const path = decodeURIComponent(request.url.split('?')[0] ?? '/');
    if (API_PREFIXES.some((prefix) => path.startsWith(prefix))) {
      return reply.callNotFound();
    }

    // Caminhos com ".." não chegam aos assets: a busca é por chave exata.
    const key = `web${path}`;
    const file = path !== '/' && !path.includes('..') ? resources.read(key) : undefined;
    if (file) {
      const immutable = path.startsWith('/assets/');
      return reply
        .header('content-type', CONTENT_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream')
        .header('cache-control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache')
        .send(file);
    }

    // Rotas do frontend (SPA) e a raiz: sempre o index.html.
    return reply.header('content-type', CONTENT_TYPES['.html']).header('cache-control', 'no-cache').send(index);
  });
}
