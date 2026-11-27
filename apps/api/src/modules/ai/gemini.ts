/**
 * Cliente mínimo da Gemini API (REST), sem SDK.
 * A chave vai sempre no cabeçalho `x-goog-api-key`, nunca na URL (que pode parar em logs).
 */

/** `exhausted`: o modelo gastou o limite de tokens raciocinando e não escreveu a resposta. */
/** `busy`: o modelo está sobrecarregado no Google (HTTP 5xx); costuma passar sozinho. */
export type GeminiErrorKind = 'invalid_key' | 'quota' | 'blocked' | 'exhausted' | 'busy' | 'unavailable';

export class GeminiError extends Error {
  constructor(
    public readonly kind: GeminiErrorKind,
    message: string,
    /** Detalhe técnico para logs/diagnóstico (status HTTP, motivo do Google). Nunca contém a chave. */
    public readonly detail = '',
    /** Estourou o tempo de espera: não vale repetir no mesmo modelo, só trocar de modelo. */
    public readonly timedOut = false,
  ) {
    super(message);
    this.name = 'GeminiError';
  }
}

export interface GeminiModel {
  /** Ex.: `gemini-3.5-flash` (sem o prefixo `models/`). */
  id: string;
  methods: string[];
}

export interface GeminiAnswer {
  text: string;
  inputTokens: number;
  outputTokens: number;
  /** A resposta parou no limite de tokens (veio incompleta). */
  truncated: boolean;
}

/**
 * Modelos Gemini 3+ "pensam" antes de responder, e o raciocínio divide o mesmo
 * `maxOutputTokens` com a resposta: no nível padrão (alto) ele pode consumir tudo
 * e a resposta volta vazia (`finishReason: MAX_TOKENS`). Pedimos raciocínio baixo,
 * que também deixa a resposta mais rápida e barata.
 */
const supportsThinkingLevel = (model: string) => /^gemini-([3-9]|\d{2,})/.test(model);

export interface GeminiClient {
  listModels(apiKey: string): Promise<GeminiModel[]>;
  generate(
    apiKey: string,
    model: string,
    input: { system: string; prompt: string; maxOutputTokens: number },
  ): Promise<GeminiAnswer>;
}

interface ErrorBody {
  error?: { status?: string; message?: string; details?: { reason?: string }[] };
}

function toError(status: number, body: ErrorBody): GeminiError {
  const reason = body.error?.details?.find((d) => d.reason)?.reason ?? '';
  const apiStatus = body.error?.status ?? '';
  const detail = [`HTTP ${status}`, apiStatus, reason, (body.error?.message ?? '').slice(0, 300)].filter(Boolean).join(' · ');
  if (status === 401 || status === 403 || reason === 'API_KEY_INVALID' || /api key/i.test(body.error?.message ?? '')) {
    return new GeminiError('invalid_key', 'A chave foi recusada pelo Google.', detail);
  }
  if (status === 429 || apiStatus === 'RESOURCE_EXHAUSTED') {
    return new GeminiError('quota', 'A cota da sua chave no Gemini acabou por agora.', detail);
  }
  if (status >= 500) {
    return new GeminiError('busy', 'O Gemini está sobrecarregado agora.', detail);
  }
  return new GeminiError('unavailable', `O Gemini respondeu com erro (${status}).`, detail);
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function createGeminiClient({
  baseUrl,
  // Sob alta demanda o modelo fica lento: melhor desistir cedo e tentar outro modelo.
  timeoutMs = 25_000,
  fetchImpl = fetch,
  busyRetryDelaysMs = [1500],
}: {
  baseUrl: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** Pausas antes de repetir uma geração que falhou por sobrecarga (5xx). */
  busyRetryDelaysMs?: number[];
}): GeminiClient {
  async function call<T>(apiKey: string, path: string, init: RequestInit = {}): Promise<T> {
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        ...init,
        headers: { 'x-goog-api-key': apiKey, 'content-type': 'application/json', ...init.headers },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : 'erro';
      if (name === 'TimeoutError') {
        throw new GeminiError('busy', 'O Gemini demorou demais para responder.', `tempo esgotado (${timeoutMs / 1000}s)`, true);
      }
      throw new GeminiError('unavailable', 'Não foi possível falar com o Gemini agora.', `falha de rede (${name})`);
    }
    const body = (await response.json().catch(() => ({}))) as T & ErrorBody;
    if (!response.ok) throw toError(response.status, body);
    return body;
  }

  return {
    async listModels(apiKey) {
      const body = await call<{ models?: { name?: string; supportedGenerationMethods?: string[] }[] }>(
        apiKey,
        '/models?pageSize=1000',
      );
      return (body.models ?? [])
        .filter((m) => typeof m.name === 'string')
        .map((m) => ({ id: m.name!.replace(/^models\//, ''), methods: m.supportedGenerationMethods ?? [] }));
    },

    async generate(apiKey, model, { system, prompt, maxOutputTokens }) {
      type Body = {
        candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
        promptFeedback?: { blockReason?: string };
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
      };
      const once = (thinkingLevel: boolean) =>
        call<Body>(apiKey, `/models/${encodeURIComponent(model)}:generateContent`, {
          method: 'POST',
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: system }] },
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: { maxOutputTokens, ...(thinkingLevel ? { thinkingConfig: { thinkingLevel: 'low' } } : {}) },
          }),
        });
      // Sobrecarga (503 "high demand") costuma ser passageira: tenta de novo após uma pausa.
      const request = async (thinkingLevel: boolean): Promise<Body> => {
        for (const delay of busyRetryDelaysMs) {
          try {
            return await once(thinkingLevel);
          } catch (error) {
            if (!(error instanceof GeminiError) || error.kind !== 'busy' || error.timedOut) throw error;
            await wait(delay);
          }
        }
        return once(thinkingLevel);
      };

      let body: Body;
      try {
        body = await request(supportsThinkingLevel(model));
      } catch (error) {
        // Modelo que não aceita o parâmetro: repete sem ele (uma vez só).
        const rejectedThinking =
          error instanceof GeminiError && error.kind === 'unavailable' && /HTTP 400/.test(error.detail) && /thinking/i.test(error.detail);
        if (!rejectedThinking || !supportsThinkingLevel(model)) throw error;
        body = await request(false);
      }

      const candidate = body.candidates?.[0];
      const text = (candidate?.content?.parts ?? [])
        .filter((p) => !p.thought && typeof p.text === 'string')
        .map((p) => p.text)
        .join('')
        .trim();
      if (!text) {
        if (body.promptFeedback?.blockReason || candidate?.finishReason === 'SAFETY') {
          throw new GeminiError('blocked', 'O Gemini não respondeu a essa pergunta (filtro de segurança).');
        }
        const usage = body.usageMetadata ?? {};
        throw new GeminiError(
          candidate?.finishReason === 'MAX_TOKENS' ? 'exhausted' : 'unavailable',
          'O Gemini não devolveu resposta.',
          `sem texto · finishReason=${candidate?.finishReason ?? '—'} · thoughtsTokens=${usage.thoughtsTokenCount ?? 0}`,
        );
      }
      const usage = body.usageMetadata ?? {};
      return {
        text,
        inputTokens: usage.promptTokenCount ?? 0,
        outputTokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
        truncated: candidate?.finishReason === 'MAX_TOKENS',
      };
    },
  };
}

const version = (id: string) => {
  const match = /^gemini-(\d+(?:\.\d+)?)-flash$/.exec(id);
  return match ? Number(match[1]) : null;
};

/**
 * Escolhe o modelo entre os liberados para a chave: o preferido (se disponível) ou
 * o Flash estável mais recente (`gemini-X.Y-flash`, sem preview/lite/experimental).
 * Assim o sistema não depende de um nome de modelo fixo que o Google pode aposentar.
 */
export function pickModel(models: GeminiModel[], preferred?: string): string | null {
  return rankModels(models, preferred)[0] ?? null;
}

const liteVersion = (id: string) => {
  const match = /^gemini-(\d+(?:\.\d+)?)-flash-lite$/.exec(id);
  return match ? Number(match[1]) : null;
};

/**
 * Modelos em ordem de preferência: o preferido, os Flash estáveis (mais novo primeiro)
 * e, por último, os Flash-Lite estáveis. Usado também como lista de reserva quando o
 * modelo principal está sobrecarregado. Nunca inclui preview/experimental.
 */
export function rankModels(models: GeminiModel[], preferred?: string): string[] {
  const usable = models.filter((m) => m.methods.includes('generateContent'));
  const byVersion = (fn: (id: string) => number | null) =>
    usable
      .map((m) => ({ id: m.id, v: fn(m.id) }))
      .filter((m): m is { id: string; v: number } => m.v !== null)
      .sort((a, b) => b.v - a.v)
      .map((m) => m.id);

  const ranked = [
    ...(preferred && usable.some((m) => m.id === preferred) ? [preferred] : []),
    ...byVersion(version),
    ...byVersion(liteVersion),
  ];
  if (ranked.length === 0) {
    const anyFlash = usable.find((m) => /^gemini-.*flash/.test(m.id) && !/(lite|preview|exp|tts|image|audio|live)/.test(m.id));
    const fallback = anyFlash?.id ?? usable.find((m) => m.id.startsWith('gemini-'))?.id;
    if (fallback) ranked.push(fallback);
  }
  return [...new Set(ranked)];
}
