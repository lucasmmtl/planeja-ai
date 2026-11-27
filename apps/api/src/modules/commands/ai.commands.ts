import type { AiService, EncryptedKey } from '../ai/ai-service';
import { GeminiError } from '../ai/gemini';
import { CommandAbortError, type CommandContext, type CommandDefinition, type Draft } from './engine';
import { cleanText } from './parsers';

/**
 * Comandos de IA. O professor usa a PRÓPRIA chave do Gemini (e a própria cota):
 * - `/configurar-ia`: passo a passo + validação + gravação cifrada da chave;
 * - `/pesquisar`: única porta de entrada para gastar tokens;
 * - `/remover-chave-ia`: apaga a chave.
 */

const NOT_CONFIGURED =
  'A IA ainda não está habilitada neste servidor: falta a variável `CREDENTIALS_ENCRYPTION_KEY` na API (usada para guardar as chaves criptografadas). Fale com o responsável pelo sistema.';

const masked = (last4: string) => `••••${last4}`;

function aiOf(ctx: CommandContext): AiService {
  if (!ctx.ai) throw new CommandAbortError(NOT_CONFIGURED);
  return ctx.ai;
}

/** Página do Google AI Studio onde a chave é criada (abre direto na lista de chaves). */
export const API_KEYS_URL = 'https://aistudio.google.com/apikey';
const API_KEY_DOCS_URL = 'https://ai.google.dev/gemini-api/docs/api-key';

export const KEY_GUIDE = [
  '### Como conseguir sua chave do Gemini',
  [
    `1. Abra direto a página de chaves: [${API_KEYS_URL.replace('https://', '')}](${API_KEYS_URL}) e entre com sua conta Google.`,
    '2. Clique em **Create API key**.',
    '3. Se pedir, escolha um projeto do Google Cloud ou crie um novo.',
    '4. Copie a chave que aparecer.',
    '5. Volte aqui, cole a chave na caixa de mensagem e envie.',
  ].join('\n'),
  `_Os nomes dos botões podem mudar. Em caso de dúvida, veja a [documentação oficial do Google](${API_KEY_DOCS_URL})._`,
  '🔒 **Segurança:** a chave é testada no Google antes de ser salva, fica guardada **criptografada** e nunca mais é exibida (só os 4 últimos caracteres). Ela é usada apenas quando você digita `/pesquisar`. Para apagá-la, use `/remover-chave-ia`.',
  '⚠️ **Privacidade:** não coloque dados pessoais de alunos nas pesquisas. No plano gratuito do Gemini, o Google pode usar o conteúdo enviado para melhorar os produtos dele (veja os termos da Gemini API).',
].join('\n\n');

/** Registra o erro do Gemini no log e, em desenvolvimento, mostra o detalhe técnico no chat. */
function explain(ctx: CommandContext, error: GeminiError, message: string): string {
  ctx.log?.warn({ kind: error.kind, detail: error.detail }, 'gemini error');
  if (!ctx.debug || !error.detail) return message;
  return `${message}\n\nDetalhe técnico (só em desenvolvimento): \`${error.detail.replaceAll('`', "'")}\``;
}

const describeError = (error: GeminiError): string => {
  switch (error.kind) {
    case 'invalid_key':
      return 'O Google recusou essa chave. Confira se copiou a chave inteira (sem espaços) e se ela não foi apagada no AI Studio.';
    case 'quota':
      return 'O Google informou que a cota dessa chave acabou por agora. Tente de novo mais tarde.';
    default:
      return 'Não consegui falar com o Google agora para testar a chave. Tente de novo em instantes.';
  }
};

export const configureAiCommand: CommandDefinition = {
  name: 'configurar-ia',
  confirm: false,
  async precheck(ctx) {
    return ctx.ai ? null : { message: NOT_CONFIGURED };
  },
  async intro(ctx) {
    const current = await aiOf(ctx).getCredential(ctx.db, ctx.actorId);
    return [
      current
        ? `Você já tem uma chave do Gemini cadastrada (final **${masked(current.last4)}**, modelo \`${current.model}\`). Se enviar uma nova, ela **substitui** a atual.`
        : 'Para pesquisar com IA, o PlanejAI usa a **sua** chave do Gemini (gratuita para começar). Só comandos `/pesquisar` gastam a cota dela.',
      KEY_GUIDE,
    ].join('\n\n');
  },
  fields: [
    {
      key: 'apiKey',
      secret: true,
      question: () => 'Cole aqui a sua **chave de API do Gemini** e envie (o texto fica oculto). Digite `/cancelar` para desistir.',
      placeholder: 'Cole a chave aqui (fica oculta)',
      async parse(raw, _draft, ctx) {
        const key = raw.trim();
        if (!/^[A-Za-z0-9_\-.]{20,200}$/.test(key)) {
          return { ok: false, error: 'Isso não parece uma chave de API: ela é um texto único, sem espaços, com letras, números e traços. Copie de novo no AI Studio.' };
        }
        try {
          // Só o texto CIFRADO vai para a sessão do comando (command_sessions.data).
          const encrypted = await aiOf(ctx).validateAndEncrypt(ctx.actorId, key);
          return { ok: true, value: encrypted };
        } catch (error) {
          if (error instanceof GeminiError) return { ok: false, error: explain(ctx, error, describeError(error)) };
          throw error;
        }
      },
    },
  ],
  async execute(draft: Draft, ctx) {
    const key = draft.apiKey as EncryptedKey;
    await aiOf(ctx).saveCredential(ctx.db, ctx.actorId, key);
    return {
      reply: [
        `🔑 Pronto! Sua chave do Gemini (final **${masked(key.last4)}**) foi validada no Google e salva criptografada.`,
        `Modelo escolhido: \`${key.model}\`.`,
        'Agora é só digitar `/pesquisar` seguido da sua pergunta. Exemplo: `/pesquisar ideias de atividade sobre frações para o 7º ano`.',
      ].join('\n\n'),
      tools: [{ name: 'salvar_chave_ia', label: 'Validou e salvou a chave', summary: `Gemini · ${masked(key.last4)}` }],
      suggestions: ['/pesquisar'],
      result: { provider: 'gemini', last4: key.last4, model: key.model },
    };
  },
};

export const searchCommand: CommandDefinition = {
  name: 'pesquisar',
  confirm: false,
  argsField: 'question',
  intro: 'Pesquisa com IA (usa a cota da sua chave do Gemini).',
  async precheck(ctx) {
    if (!ctx.ai) return { message: NOT_CONFIGURED };
    const credential = await ctx.ai.getCredential(ctx.db, ctx.actorId);
    return credential
      ? null
      : {
          message: 'Para pesquisar com IA, primeiro cadastre a sua chave do Gemini. Digite `/configurar-ia` e eu mostro o passo a passo (leva uns 2 minutos).',
          suggestions: ['/configurar-ia'],
        };
  },
  fields: [
    {
      key: 'question',
      question: () => 'O que você quer pesquisar? Exemplo: _ideias de atividade sobre frações para o 7º ano_.',
      placeholder: 'Sua pergunta para a IA',
      async parse(raw) {
        const question = cleanText(raw);
        if (question.length < 3) return { ok: false, error: 'Escreva a pergunta com um pouco mais de detalhe.' };
        if (question.length > 2000) return { ok: false, error: 'A pergunta pode ter até 2.000 caracteres.' };
        return { ok: true, value: question };
      },
    },
  ],
  async execute(draft, ctx) {
    const question = String(draft.question);
    try {
      const answer = await aiOf(ctx).ask(ctx.db, ctx.actorId, question, ctx.now);
      const tokens = answer.inputTokens + answer.outputTokens;
      return {
        reply: [
          answer.text,
          answer.truncated ? '⚠️ _A resposta foi cortada por ser muito longa. Peça uma parte específica para continuar._' : null,
          answer.fallbackFrom
            ? `_Resposta gerada pelo Gemini (\`${answer.model}\`), porque o \`${answer.fallbackFrom}\` estava sobrecarregado no Google. Confira as informações antes de usar em aula._`
            : `_Resposta gerada pelo Gemini (\`${answer.model}\`). Confira as informações antes de usar em aula._`,
        ]
          .filter(Boolean)
          .join('\n\n'),
        tools: [{ name: 'gemini', label: 'Consultou o Gemini', summary: `${tokens.toLocaleString('pt-BR')} tokens` }],
        suggestions: ['/pesquisar'],
        result: { model: answer.model, inputTokens: answer.inputTokens, outputTokens: answer.outputTokens },
      };
    } catch (error) {
      if (!(error instanceof GeminiError)) throw error;
      if (error.kind === 'invalid_key') {
        throw new CommandAbortError(
          explain(ctx, error, 'O Google recusou a sua chave do Gemini (ela pode ter sido apagada ou desativada). Cadastre uma nova com `/configurar-ia`.'),
          ['/configurar-ia'],
        );
      }
      if (error.kind === 'quota') throw new CommandAbortError(explain(ctx, error, 'A cota da sua chave do Gemini acabou por agora. Tente de novo mais tarde.'));
      if (error.kind === 'blocked') throw new CommandAbortError(explain(ctx, error, 'O Gemini não respondeu a essa pergunta (filtro de segurança). Tente reformular.'));
      if (error.kind === 'busy') {
        throw new CommandAbortError(
          explain(
            ctx,
            error,
            'O Gemini está com muita demanda agora (sobrecarga do lado do Google, não é problema da sua chave). Já tentei de novo e com outros modelos. Tente daqui a alguns minutos.',
          ),
          ['/pesquisar'],
        );
      }
      if (error.kind === 'exhausted') {
        throw new CommandAbortError(
          explain(ctx, error, 'A IA gastou todo o limite pensando e não chegou a escrever a resposta. Tente de novo ou faça uma pergunta mais específica.'),
          ['/pesquisar'],
        );
      }
      throw new CommandAbortError(explain(ctx, error, 'Não consegui falar com o Gemini agora. Tente de novo em instantes.'), ['/pesquisar']);
    }
  },
};

export const removeAiKeyCommand: CommandDefinition = {
  name: 'remover-chave-ia',
  intro: 'Vamos remover a sua chave do Gemini.',
  async precheck(ctx) {
    if (!ctx.ai) return { message: NOT_CONFIGURED };
    const credential = await ctx.ai.getCredential(ctx.db, ctx.actorId);
    return credential ? null : { message: 'Você não tem nenhuma chave de IA cadastrada.' };
  },
  fields: [],
  async confirmation(_draft, ctx) {
    const credential = await aiOf(ctx).getCredential(ctx.db, ctx.actorId);
    return {
      details: `Depois disso, o \`/pesquisar\` deixa de funcionar até você cadastrar outra chave. A chave continua existindo no Google: para desativá-la de vez, apague-a em [aistudio.google.com/apikey](${API_KEYS_URL}).`,
      summary: `Remover a chave do Gemini (final ${masked(credential?.last4 ?? '????')})`,
    };
  },
  async execute(_draft, ctx) {
    const removed = await aiOf(ctx).removeCredential(ctx.db, ctx.actorId);
    return {
      reply: removed ? 'Chave removida. Para usar a IA de novo, cadastre outra com `/configurar-ia`.' : 'Não havia chave cadastrada.',
      tools: removed ? [{ name: 'remover_chave_ia', label: 'Removeu a chave', summary: 'Gemini' }] : [],
      result: { removed },
    };
  },
};
