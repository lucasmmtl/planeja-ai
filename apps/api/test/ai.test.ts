import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createGeminiClient, GeminiError, pickModel, rankModels } from '../src/modules/ai/gemini';
import { createSecretBox } from '../src/shared/secret-box';

describe('secret box (AES-256-GCM)', () => {
  const box = createSecretBox(randomBytes(32));
  const KEY = 'AIzaFicticia_0123456789abcdefghijkLMNOP';

  it('cifra e decifra; o texto cifrado não contém a chave e muda a cada vez', () => {
    const a = box.encrypt(KEY, 'user-1');
    const b = box.encrypt(KEY, 'user-1');
    expect(a).not.toContain(KEY);
    expect(a).not.toBe(b);
    expect(box.decrypt(a, 'user-1')).toBe(KEY);
  });

  it('não decifra com outro usuário, com o texto adulterado ou com outra chave do servidor', () => {
    const token = box.encrypt(KEY, 'user-1');
    expect(() => box.decrypt(token, 'user-2')).toThrow();
    const parts = token.split('.');
    parts[3] = Buffer.from('outra coisa').toString('base64url');
    expect(() => box.decrypt(parts.join('.'), 'user-1')).toThrow();
    expect(() => createSecretBox(randomBytes(32)).decrypt(token, 'user-1')).toThrow();
  });
});

describe('pickModel', () => {
  const m = (id: string, methods = ['generateContent']) => ({ id, methods });

  it('usa o preferido quando disponível, senão o Flash estável mais recente', () => {
    const models = [m('gemini-3.5-flash'), m('gemini-3.7-flash'), m('gemini-3.8-flash-preview'), m('gemini-3.7-flash-lite'), m('text-embedding', ['embedContent'])];
    expect(pickModel(models)).toBe('gemini-3.7-flash');
    expect(pickModel(models, 'gemini-3.5-flash')).toBe('gemini-3.5-flash');
    expect(pickModel(models, 'gemini-9-pro')).toBe('gemini-3.7-flash');
    expect(pickModel([m('text-embedding', ['embedContent'])])).toBeNull();
  });

  it('ordena as reservas: preferido, Flash estáveis (mais novo primeiro) e Flash-Lite', () => {
    const models = [m('gemini-3.5-flash'), m('gemini-3.8-flash'), m('gemini-3.7-flash-lite'), m('gemini-3.9-flash-preview')];
    expect(rankModels(models)).toEqual(['gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-3.7-flash-lite']);
    expect(rankModels(models, 'gemini-3.5-flash')).toEqual(['gemini-3.5-flash', 'gemini-3.8-flash', 'gemini-3.7-flash-lite']);
  });
});

describe('cliente Gemini', () => {
  function fakeFetch(status: number, body: unknown, calls: { url: string; init: RequestInit }[] = []) {
    const impl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    return { impl, calls };
  }

  it('envia a chave no cabeçalho (nunca na URL) e lê texto e tokens, sem os "pensamentos"', async () => {
    const { impl, calls } = fakeFetch(200, {
      candidates: [{ content: { parts: [{ text: 'rascunho', thought: true }, { text: 'Resposta ' }, { text: 'final.' }] } }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20, thoughtsTokenCount: 5 },
    });
    const client = createGeminiClient({ baseUrl: 'https://gemini.test/v1beta', fetchImpl: impl });
    const answer = await client.generate('AIzaSECRETA', 'gemini-3.7-flash', { system: 'sys', prompt: 'oi', maxOutputTokens: 100 });

    expect(answer).toEqual({ text: 'Resposta final.', inputTokens: 10, outputTokens: 25, truncated: false });
    expect(calls[0]!.url).toBe('https://gemini.test/v1beta/models/gemini-3.7-flash:generateContent');
    expect(calls[0]!.url).not.toContain('AIzaSECRETA');
    expect((calls[0]!.init.headers as Record<string, string>)['x-goog-api-key']).toBe('AIzaSECRETA');
  });

  it('pede raciocínio baixo nos modelos Gemini 3+ e não nos anteriores', async () => {
    const ok = { candidates: [{ content: { parts: [{ text: 'ok' }] } }] };
    const g3 = fakeFetch(200, ok);
    await createGeminiClient({ baseUrl: 'x', fetchImpl: g3.impl }).generate('k', 'gemini-3.8-flash', { system: '', prompt: 'p', maxOutputTokens: 8192 });
    expect(JSON.parse(String(g3.calls[0]!.init.body)).generationConfig).toEqual({ maxOutputTokens: 8192, thinkingConfig: { thinkingLevel: 'low' } });

    const g2 = fakeFetch(200, ok);
    await createGeminiClient({ baseUrl: 'x', fetchImpl: g2.impl }).generate('k', 'gemini-2.5-flash', { system: '', prompt: 'p', maxOutputTokens: 8192 });
    expect(JSON.parse(String(g2.calls[0]!.init.body)).generationConfig).toEqual({ maxOutputTokens: 8192 });
  });

  it('repete sem o parâmetro quando o modelo não aceita thinkingLevel', async () => {
    const calls: RequestInit[] = [];
    const impl = (async (_url: string | URL | Request, init?: RequestInit) => {
      calls.push(init ?? {});
      const first = calls.length === 1;
      return new Response(
        JSON.stringify(first ? { error: { status: 'INVALID_ARGUMENT', message: 'Unknown name "thinkingLevel" at generation_config.thinking_config' } } : { candidates: [{ content: { parts: [{ text: 'ok' }] } }] }),
        { status: first ? 400 : 200 },
      );
    }) as typeof fetch;
    const answer = await createGeminiClient({ baseUrl: 'x', fetchImpl: impl }).generate('k', 'gemini-3.8-flash', { system: '', prompt: 'p', maxOutputTokens: 10 });
    expect(answer.text).toBe('ok');
    expect(calls).toHaveLength(2);
    expect(JSON.parse(String(calls[1]!.body)).generationConfig.thinkingConfig).toBeUndefined();
  });

  it('distingue resposta vazia por limite de tokens de resposta cortada', async () => {
    const empty = fakeFetch(200, { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [] } }], usageMetadata: { thoughtsTokenCount: 8000 } });
    await expect(
      createGeminiClient({ baseUrl: 'x', fetchImpl: empty.impl }).generate('k', 'gemini-3.8-flash', { system: '', prompt: 'p', maxOutputTokens: 10 }),
    ).rejects.toMatchObject({ kind: 'exhausted', detail: expect.stringContaining('thoughtsTokens=8000') });

    const cut = fakeFetch(200, { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: 'Começo da resposta' }] } }] });
    const answer = await createGeminiClient({ baseUrl: 'x', fetchImpl: cut.impl }).generate('k', 'gemini-3.8-flash', { system: '', prompt: 'p', maxOutputTokens: 10 });
    expect(answer).toMatchObject({ text: 'Começo da resposta', truncated: true });
  });

  it('repete após sobrecarga (503) e desiste depois das tentativas', async () => {
    let attempts = 0;
    const flaky = (async () => {
      attempts += 1;
      return attempts === 1
        ? new Response(JSON.stringify({ error: { status: 'UNAVAILABLE', message: 'This model is currently experiencing high demand.' } }), { status: 503 })
        : new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }), { status: 200 });
    }) as typeof fetch;
    const client = createGeminiClient({ baseUrl: 'x', fetchImpl: flaky, busyRetryDelaysMs: [0] });
    expect((await client.generate('k', 'gemini-3.8-flash', { system: '', prompt: 'p', maxOutputTokens: 10 })).text).toBe('ok');
    expect(attempts).toBe(2);

    const down = fakeFetch(503, { error: { status: 'UNAVAILABLE', message: 'high demand' } });
    const failing = createGeminiClient({ baseUrl: 'x', fetchImpl: down.impl, busyRetryDelaysMs: [0] });
    await expect(failing.generate('k', 'gemini-3.8-flash', { system: '', prompt: 'p', maxOutputTokens: 10 })).rejects.toMatchObject({
      kind: 'busy',
      detail: expect.stringContaining('HTTP 503 · UNAVAILABLE'),
    });
    expect(down.calls).toHaveLength(2);
  });

  it('tempo esgotado conta como sobrecarga, sem repetir no mesmo modelo', async () => {
    let attempts = 0;
    const slow = (async () => {
      attempts += 1;
      throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
    }) as typeof fetch;
    const client = createGeminiClient({ baseUrl: 'x', fetchImpl: slow, timeoutMs: 25_000, busyRetryDelaysMs: [0] });
    await expect(client.generate('k', 'gemini-3.8-flash', { system: '', prompt: 'p', maxOutputTokens: 10 })).rejects.toMatchObject({
      kind: 'busy',
      timedOut: true,
      detail: 'tempo esgotado (25s)',
    });
    expect(attempts).toBe(1);
  });

  it('traduz os erros do Google', async () => {
    const invalid = fakeFetch(400, { error: { status: 'INVALID_ARGUMENT', message: 'API key not valid.', details: [{ reason: 'API_KEY_INVALID' }] } });
    await expect(createGeminiClient({ baseUrl: 'x', fetchImpl: invalid.impl }).listModels('k')).rejects.toMatchObject({ kind: 'invalid_key' });

    const quota = fakeFetch(429, { error: { status: 'RESOURCE_EXHAUSTED' } });
    await expect(createGeminiClient({ baseUrl: 'x', fetchImpl: quota.impl }).listModels('k')).rejects.toMatchObject({ kind: 'quota' });

    const blocked = fakeFetch(200, { promptFeedback: { blockReason: 'SAFETY' } });
    await expect(
      createGeminiClient({ baseUrl: 'x', fetchImpl: blocked.impl }).generate('k', 'm', { system: '', prompt: '', maxOutputTokens: 1 }),
    ).rejects.toBeInstanceOf(GeminiError);

    const offline = createGeminiClient({ baseUrl: 'x', fetchImpl: (async () => { throw new TypeError('fetch failed'); }) as typeof fetch });
    await expect(offline.listModels('k')).rejects.toMatchObject({ kind: 'unavailable', detail: 'falha de rede (TypeError)' });
  });
});
