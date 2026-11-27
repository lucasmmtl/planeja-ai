import { z } from 'zod';

const clientEnvSchema = z.object({
  VITE_API_URL: z.url().default('http://localhost:3333'),
});

/**
 * Build do executável (`vite build --mode desktop`): o frontend é servido pela
 * própria API, então as chamadas vão para a mesma origem.
 */
const sameOrigin = import.meta.env.MODE === 'desktop';

const parsed = clientEnvSchema.safeParse(sameOrigin ? {} : import.meta.env);

if (!parsed.success) {
  throw new Error(
    `Configuração inválida do frontend: ${parsed.error.issues.map((i) => i.message).join(', ')}`,
  );
}

export const clientEnv = {
  apiUrl: sameOrigin ? '' : parsed.data.VITE_API_URL.replace(/\/+$/, ''),
};
