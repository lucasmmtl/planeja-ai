import { and, eq, sql } from 'drizzle-orm';
import type { Database } from '../../db/client';
import { aiCredentials, aiUsage } from '../../db/schema';
import type { SecretBox } from '../../shared/secret-box';
import { GeminiError, pickModel, rankModels, type GeminiAnswer, type GeminiClient } from './gemini';

/**
 * Uso da IA com a chave do próprio professor.
 * A chave em texto puro só existe em memória durante a validação e a chamada ao Gemini.
 */

export interface StoredCredential {
  last4: string;
  model: string;
  updatedAt: Date;
}

export interface EncryptedKey {
  encryptedKey: string;
  last4: string;
  model: string;
}

const SYSTEM_INSTRUCTION = [
  'Você é o PlanejAI, assistente pedagógico de professores da educação básica no Brasil.',
  'Responda em português do Brasil, de forma objetiva e prática, pensando na sala de aula.',
  'Quando fizer sentido, relacione com a BNCC (cite o código da habilidade só se tiver certeza).',
  'Não invente fontes, leis, dados ou estatísticas; se não souber, diga que não sabe.',
  'Formatação: use apenas parágrafos, listas com "-", **negrito**, títulos "###" e tabelas simples em Markdown. Não use blocos de código, HTML nem imagens.',
].join(' ');

/** Ano-mês-dia no fuso de São Paulo (a quota diária vira à meia-noite local). */
function localDate(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(now);
}

export interface AiService {
  getCredential(db: Database, userId: string): Promise<StoredCredential | null>;
  /** Valida a chave no Google (sem gastar tokens: só lista modelos) e devolve ela já cifrada. */
  validateAndEncrypt(userId: string, apiKey: string): Promise<EncryptedKey>;
  saveCredential(db: Database, userId: string, key: EncryptedKey): Promise<void>;
  removeCredential(db: Database, userId: string): Promise<boolean>;
  ask(
    db: Database,
    userId: string,
    question: string,
    now: Date,
  ): Promise<AskResult>;
}

export interface AskResult extends GeminiAnswer {
  /** Modelo que respondeu. */
  model: string;
  /** Preenchido quando o modelo cadastrado estava sobrecarregado e outro respondeu no lugar. */
  fallbackFrom: string | null;
}

/** Quantos modelos alternativos tentar quando o principal está sobrecarregado. */
const MAX_FALLBACK_MODELS = 2;
/** Modelo que falhou por sobrecarga fica de fora por um tempo (evita esperar por ele a cada pergunta). */
export const BUSY_COOLDOWN_MS = 10 * 60 * 1000;

export function createAiService({
  secretBox,
  gemini,
  preferredModel,
  // Inclui o raciocínio dos modelos Gemini 3+; só os tokens usados são cobrados.
  maxOutputTokens = 8192,
}: {
  secretBox: SecretBox;
  gemini: GeminiClient;
  preferredModel?: string;
  maxOutputTokens?: number;
}): AiService {
  const byUser = (userId: string) => and(eq(aiCredentials.userId, userId), eq(aiCredentials.provider, 'gemini'));
  /** Sobrecarga é do modelo no Google (vale para todos os professores): memória do processo basta. */
  const busyUntil = new Map<string, number>();

  return {
    async getCredential(db, userId) {
      const [row] = await db
        .select({ last4: aiCredentials.keyLast4, model: aiCredentials.model, updatedAt: aiCredentials.updatedAt })
        .from(aiCredentials)
        .where(byUser(userId))
        .limit(1);
      return row ?? null;
    },

    async validateAndEncrypt(userId, apiKey) {
      const models = await gemini.listModels(apiKey);
      const model = pickModel(models, preferredModel);
      if (!model) throw new GeminiError('unavailable', 'A chave é válida, mas não tem nenhum modelo Gemini liberado.');
      return { encryptedKey: secretBox.encrypt(apiKey, userId), last4: apiKey.slice(-4), model };
    },

    async saveCredential(db, userId, key) {
      await db
        .insert(aiCredentials)
        .values({ userId, provider: 'gemini', encryptedKey: key.encryptedKey, keyLast4: key.last4, model: key.model })
        .onConflictDoUpdate({
          target: [aiCredentials.userId, aiCredentials.provider],
          set: { encryptedKey: key.encryptedKey, keyLast4: key.last4, model: key.model, lastUsedAt: null },
        });
    },

    async removeCredential(db, userId) {
      const removed = await db.delete(aiCredentials).where(byUser(userId)).returning({ userId: aiCredentials.userId });
      return removed.length > 0;
    },

    async ask(db, userId, question, now) {
      const [row] = await db
        .select({ encryptedKey: aiCredentials.encryptedKey, model: aiCredentials.model })
        .from(aiCredentials)
        .where(byUser(userId))
        .limit(1);
      if (!row) throw new GeminiError('invalid_key', 'Você ainda não cadastrou sua chave do Gemini.');

      const apiKey = secretBox.decrypt(row.encryptedKey, userId);
      const input = { system: SYSTEM_INSTRUCTION, prompt: question, maxOutputTokens };

      // Modelo sobrecarregado no Google (503 "high demand" ou lentidão): tenta os próximos
      // da lista de modelos liberados para a chave, sem mudar o modelo cadastrado.
      const cooling = (m: string) => (busyUntil.get(m) ?? 0) > now.getTime();
      const candidates = cooling(row.model) ? [] : [row.model];
      let expanded = false;
      let answer: GeminiAnswer | null = null;
      let model = row.model;
      let lastError: GeminiError | null = null;
      for (let i = 0; !answer; i++) {
        if (i >= candidates.length) {
          if (expanded) break;
          expanded = true;
          const alternatives = rankModels(await gemini.listModels(apiKey), preferredModel)
            .filter((m) => m !== row.model && !cooling(m))
            .slice(0, MAX_FALLBACK_MODELS);
          candidates.push(...alternatives);
          // Tudo em pausa: tenta o cadastrado mesmo assim (melhor que nem tentar).
          if (candidates.length === 0) candidates.push(row.model);
          if (i >= candidates.length) break;
        }
        const candidate = candidates[i]!;
        try {
          answer = await gemini.generate(apiKey, candidate, input);
          model = candidate;
          busyUntil.delete(candidate);
        } catch (error) {
          if (!(error instanceof GeminiError) || error.kind !== 'busy') throw error;
          busyUntil.set(candidate, now.getTime() + BUSY_COOLDOWN_MS);
          lastError = error;
        }
      }
      if (!answer) {
        const resting = [...busyUntil.keys()].filter((m) => cooling(m) && !candidates.includes(m));
        throw new GeminiError(
          'busy',
          lastError?.message ?? 'O Gemini está sobrecarregado agora.',
          [lastError?.detail, `modelos tentados: ${candidates.join(', ')}`, resting.length ? `em pausa: ${resting.join(', ')}` : null]
            .filter(Boolean)
            .join(' · '),
        );
      }
      const fallbackFrom = model !== row.model ? row.model : null;

      await db.update(aiCredentials).set({ lastUsedAt: now }).where(byUser(userId));
      await db
        .insert(aiUsage)
        .values({ userId, usageDate: localDate(now), requests: 1, inputTokens: answer.inputTokens, outputTokens: answer.outputTokens })
        .onConflictDoUpdate({
          target: [aiUsage.userId, aiUsage.usageDate],
          set: {
            requests: sql`${aiUsage.requests} + 1`,
            inputTokens: sql`${aiUsage.inputTokens} + excluded.input_tokens`,
            outputTokens: sql`${aiUsage.outputTokens} + excluded.output_tokens`,
          },
        });

      return { ...answer, model, fallbackFrom };
    },
  };
}
