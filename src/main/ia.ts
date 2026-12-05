import type { FonteIA, RespostaClaude } from '../core/tipos';
import { infoProvedor, type ProvedorIA } from '../shared/provedores';
import { ErroClaude, LeitorClaude, PROMPT_SISTEMA, SCHEMA_RESPOSTA, custoEstimadoPorImagem as custoClaude } from './claude';

export { ErroClaude as ErroIA };

export interface LeituraIA {
  resposta: RespostaClaude;
  custo: number;
}

export interface LeitorIA {
  readonly fonte: FonteIA;
  readonly rotulo: string;
  readonly descricao: string;
  ler(jpeg: Buffer, signal?: AbortSignal): Promise<LeituraIA>;
}

const INSTRUCAO = 'Extraia os dados deste documento conforme as regras. Responda só com o JSON.';

function extrairJson(texto: string): RespostaClaude {
  const json = /\{[\s\S]*\}/.exec(texto)?.[0];
  if (!json) throw new ErroClaude('Resposta da IA sem JSON.', 'outro');
  try {
    return JSON.parse(json) as RespostaClaude;
  } catch {
    throw new ErroClaude('JSON inválido na resposta da IA.', 'outro');
  }
}

async function requisitar(url: string, init: RequestInit, signal?: AbortSignal, tentativas = 4): Promise<unknown> {
  let espera = 2000;
  for (let t = 0; ; t++) {
    let r: Response;
    try {
      r = await fetch(url, { ...init, signal: signal ?? AbortSignal.timeout(120_000) });
    } catch (e) {
      if ((e as Error).name === 'AbortError' && signal?.aborted) throw new ErroClaude('cancelado', 'outro');
      if (t < tentativas) { await new Promise((ok) => setTimeout(ok, espera)); espera *= 2; continue; }
      throw new ErroClaude('Sem conexão com a API do provedor de IA.', 'rede');
    }
    if (r.ok) return r.json();
    const corpo = (await r.text().catch(() => '')).slice(0, 300);
    if (r.status === 401 || r.status === 403) throw new ErroClaude('Chave da API inválida ou sem permissão.', 'chave');
    if (r.status === 402 || /insufficient|quota|credit|balance/i.test(corpo)) throw new ErroClaude('Conta da API sem créditos/cota.', 'credito');
    if ((r.status === 429 || r.status >= 500) && t < tentativas) {
      const ra = Number(r.headers.get('retry-after'));
      await new Promise((ok) => setTimeout(ok, ra > 0 ? ra * 1000 : espera));
      espera *= 2;
      continue;
    }
    if (r.status === 404) throw new ErroClaude('Modelo ou endereço da API não encontrado — confira o modelo nas configurações.', 'chave');
    throw new ErroClaude(`Erro da API (${r.status}): ${corpo.replace(/\s+/g, ' ').slice(0, 160)}`, 'outro');
  }
}

/** APIs compatíveis com OpenAI (OpenAI, DeepSeek, OpenRouter, Groq, Ollama…). */
class LeitorOpenAICompat implements LeitorIA {
  constructor(
    private readonly urlBase: string,
    private readonly chave: string,
    private readonly modelo: string,
    readonly fonte: FonteIA,
    readonly rotulo: string,
    readonly descricao: string,
    private readonly usarJsonMode: boolean,
  ) {}

  async ler(jpeg: Buffer, signal?: AbortSignal): Promise<LeituraIA> {
    const corpo: Record<string, unknown> = {
      model: this.modelo,
      messages: [
        { role: 'system', content: PROMPT_SISTEMA },
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpeg.toString('base64')}` } },
            { type: 'text', text: INSTRUCAO },
          ],
        },
      ],
    };
    if (this.usarJsonMode) corpo.response_format = { type: 'json_object' };
    const r = (await requisitar(`${this.urlBase.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.chave}` },
      body: JSON.stringify(corpo),
    }, signal)) as { choices?: { message?: { content?: unknown; refusal?: string } }[] };
    const msg = r.choices?.[0]?.message;
    if (msg?.refusal) throw new ErroClaude('A IA recusou a leitura desta imagem.', 'outro');
    const c = msg?.content;
    const texto = typeof c === 'string' ? c : Array.isArray(c) ? c.map((p: { text?: string }) => p.text ?? '').join('') : '';
    return { resposta: extrairJson(texto), custo: 0 };
  }
}

class LeitorGemini implements LeitorIA {
  readonly fonte = 'gemini' as const;
  readonly rotulo = 'Gemini';
  readonly descricao: string;

  constructor(private readonly chave: string, private readonly modelo: string) {
    this.descricao = `Gemini (${modelo})`;
  }

  async ler(jpeg: Buffer, signal?: AbortSignal): Promise<LeituraIA> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.modelo)}:generateContent`;
    const r = (await requisitar(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': this.chave },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: PROMPT_SISTEMA }] },
        contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/jpeg', data: jpeg.toString('base64') } }, { text: INSTRUCAO }] }],
        generationConfig: { responseMimeType: 'application/json' },
      }),
    }, signal)) as { candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[] };
    const cand = r.candidates?.[0];
    if (!cand || cand.finishReason === 'SAFETY') throw new ErroClaude('A IA recusou a leitura desta imagem.', 'outro');
    return { resposta: extrairJson((cand.content?.parts ?? []).map((p) => p.text ?? '').join('')), custo: 0 };
  }
}

class LeitorAnthropic implements LeitorIA {
  readonly fonte = 'claude' as const;
  readonly rotulo = 'Claude';
  readonly descricao: string;
  private l: LeitorClaude;

  constructor(chave: string, modelo: string) {
    this.l = new LeitorClaude(chave, modelo);
    this.descricao = `Claude (${modelo})`;
  }

  ler(jpeg: Buffer, signal?: AbortSignal) {
    return this.l.ler(jpeg, signal);
  }
}

export interface ParamsLeitor {
  provedor: ProvedorIA;
  chave: string;
  modelo: string;
  urlPersonalizada?: string;
}

export function criarLeitor(p: ParamsLeitor): LeitorIA {
  const info = infoProvedor(p.provedor);
  const modelo = p.modelo.trim() || info.modeloPadrao;
  if (!modelo) throw new ErroClaude('Informe o modelo do provedor de IA nas configurações.', 'chave');
  switch (p.provedor) {
    case 'anthropic':
      return new LeitorAnthropic(p.chave, modelo);
    case 'gemini':
      return new LeitorGemini(p.chave, modelo);
    case 'personalizado': {
      const url = (p.urlPersonalizada ?? '').trim();
      if (!/^https?:\/\//i.test(url)) throw new ErroClaude('Informe a URL base da API do provedor personalizado.', 'chave');
      return new LeitorOpenAICompat(url, p.chave, modelo, info.fonte, info.rotulo, `${new URL(url).host} (${modelo})`, false);
    }
    default:
      return new LeitorOpenAICompat(info.urlBase!, p.chave, modelo, info.fonte, info.rotulo, `${info.nome} (${modelo})`, p.provedor !== 'openrouter');
  }
}

/** Custo estimado por imagem em US$ (só conhecido para os modelos Claude). */
export function custoEstimadoPorImagem(provedor: ProvedorIA, modelo: string): number | null {
  return provedor === 'anthropic' ? custoClaude(modelo) : null;
}

export { SCHEMA_RESPOSTA };
