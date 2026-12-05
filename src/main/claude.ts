import Anthropic from '@anthropic-ai/sdk';
import type { RespostaClaude } from '../core/tipos';

export const PROMPT_SISTEMA = `Você extrai dados de documentos de transporte brasileiros escaneados (DACTE/CT-e com canhoto de NF-e, e ordens de coleta).
Objetivo: achar o NÚMERO DA NOTA FISCAL (NF-e).
Regras:
1) Se houver chave de acesso de NF-e de 44 dígitos (campo "CHAVES NF-E/CT-E/DC-E", prefixo "NF-E:", modelo 55), transcreva os 44 dígitos exatamente. Não use a chave do CT-e (modelo 57).
2) Se houver canhoto, transcreva o número do quadro "NF-e Nº" e a série.
3) Em ordens de coleta, use "Nº Nota Fiscal" ou "NOTAS FISCAIS"/"OBSERVAÇÕES". Se houver várias notas, informe todas, na ordem em que aparecem; a primeira é a principal.
4) NUNCA use o número do CT-e, o número da ordem de coleta, o número do protocolo, CNPJ, telefone, nem números escritos à mão que não sejam o campo impresso.
5) Se um dígito estiver ilegível, use "?" no lugar. Não invente dígitos.
Responda APENAS com JSON:
{"tipo":"dacte|ordem_coleta|canhoto|outro","chave_nfe":"44 dígitos ou null","numero_canhoto":"string ou null","serie":"string ou null","numero_ordem_coleta_nf":"string ou null","outras_notas":["..."],"legibilidade":"boa|media|ruim","observacoes":"curto"}`;

/** Preço por milhão de tokens (US$): entrada, saída. */
export const PRECOS: Record<string, [number, number]> = {
  'claude-sonnet-5-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-opus-5-5': [4, 20],
};

/** Estimativa por imagem (~2.500 tokens de imagem + ~700 de prompt; ~1.000 de saída com raciocínio). */
export function custoEstimadoPorImagem(m: string): number | null {
  const p = PRECOS[m];
  if (!p) return null;
  const [i, o] = p;
  return (3200 * i + 1000 * o) / 1e6;
}

export const SCHEMA_RESPOSTA = {
  type: 'object',
  additionalProperties: false,
  required: ['tipo', 'chave_nfe', 'numero_canhoto', 'serie', 'numero_ordem_coleta_nf', 'outras_notas', 'legibilidade', 'observacoes'],
  properties: {
    tipo: { type: 'string', enum: ['dacte', 'ordem_coleta', 'canhoto', 'outro'] },
    chave_nfe: { type: ['string', 'null'] },
    numero_canhoto: { type: ['string', 'null'] },
    serie: { type: ['string', 'null'] },
    numero_ordem_coleta_nf: { type: ['string', 'null'] },
    outras_notas: { type: 'array', items: { type: 'string' } },
    legibilidade: { type: 'string', enum: ['boa', 'media', 'ruim'] },
    observacoes: { type: 'string' },
  },
} as const;

export class ErroClaude extends Error {
  constructor(
    message: string,
    /** 'chave' = chave inválida; 'rede' = sem internet; 'outro' = falha só desta imagem. */
    public readonly tipo: 'chave' | 'rede' | 'credito' | 'outro',
  ) {
    super(message);
  }
}

export interface LeituraClaude {
  resposta: RespostaClaude;
  custo: number;
}

export class LeitorClaude {
  private client: Anthropic;

  constructor(apiKey: string, private readonly modelo: string) {
    // O SDK já repete 408/409/429/5xx com backoff exponencial.
    this.client = new Anthropic({ apiKey, maxRetries: 4, timeout: 120_000 });
  }

  async ler(jpeg: Buffer, signal?: AbortSignal): Promise<LeituraClaude> {
    const params = {
      model: this.modelo,
      max_tokens: 4000,
      system: PROMPT_SISTEMA,
      output_config: { effort: 'medium' as const, format: { type: 'json_schema' as const, schema: SCHEMA_RESPOSTA } },
      messages: [
        {
          role: 'user' as const,
          content: [
            { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data: jpeg.toString('base64') } },
            { type: 'text' as const, text: 'Extraia os dados deste documento conforme as regras. Responda só com o JSON.' },
          ],
        },
      ],
    };
    let msg: Anthropic.Beta.BetaMessage | Anthropic.Message;
    try {
      // Sonnet/Opus 5.5: fallback do servidor em caso de recusa por classificador de segurança.
      msg =
        this.modelo === 'claude-haiku-5-5'
          ? await this.client.messages.create(params, { signal })
          : /^claude-(sonnet|opus)-5-5/.test(this.modelo)
            ? await this.client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, { signal })
            : await this.client.messages.create(params, { signal });
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw new ErroClaude('Chave da API inválida ou sem permissão.', 'chave');
      if (e instanceof Anthropic.APIUserAbortError) throw new ErroClaude('cancelado', 'outro');
      if (e instanceof Anthropic.APIConnectionError) throw new ErroClaude('Sem conexão com a API da Anthropic.', 'rede');
      if (e instanceof Anthropic.APIError && (e.status === 402 || /credit/i.test(e.message))) throw new ErroClaude('Conta da API sem créditos.', 'credito');
      if (e instanceof Anthropic.APIError) throw new ErroClaude(`Erro da API (${e.status ?? '?'})`, 'outro');
      throw new ErroClaude((e as Error).message, 'outro');
    }
    const [pi, po] = PRECOS[this.modelo] ?? [0, 0];
    const u = msg.usage;
    const custo = ((u.input_tokens + (u.cache_creation_input_tokens ?? 0)) * pi + u.output_tokens * po) / 1e6;
    if (msg.stop_reason === 'refusal') throw new ErroClaude('O Claude recusou a leitura desta imagem.', 'outro');
    let texto = '';
    for (const b of msg.content) if (b.type === 'text') texto += b.text;
    const json = /\{[\s\S]*\}/.exec(texto)?.[0];
    if (!json) throw new ErroClaude('Resposta do Claude sem JSON.', 'outro');
    try {
      return { resposta: JSON.parse(json) as RespostaClaude, custo };
    } catch {
      throw new ErroClaude('JSON inválido na resposta do Claude.', 'outro');
    }
  }
}
