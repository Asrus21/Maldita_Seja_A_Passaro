import { afterEach, describe, expect, it, vi } from 'vitest';
import { combinarComClaude, decidir } from '../src/core/confianca';
import type { LeituraOCR } from '../src/core/tipos';
import { criarLeitor, ErroIA } from '../src/main/ia';
import { PROVEDORES } from '../src/shared/provedores';

const RESPOSTA = { tipo: 'dacte', chave_nfe: null, numero_canhoto: '123', serie: '1', numero_ordem_coleta_nf: null, outras_notas: [], legibilidade: 'boa', observacoes: '' };

afterEach(() => vi.unstubAllGlobals());

function mockFetch(corpo: unknown, status = 200) {
  const f = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(corpo), { status }));
  vi.stubGlobal('fetch', f);
  return f;
}

describe('provedores de IA', () => {
  it('lista claude, gpt, deepseek, gemini e outros', () => {
    const ids = PROVEDORES.map((p) => p.id);
    for (const id of ['anthropic', 'openai', 'deepseek', 'gemini', 'openrouter', 'personalizado']) expect(ids).toContain(id);
  });

  it('OpenAI: envia a imagem como data URL e lê o JSON', async () => {
    const f = mockFetch({ choices: [{ message: { content: JSON.stringify(RESPOSTA) } }] });
    const l = criarLeitor({ provedor: 'openai', chave: 'sk-teste', modelo: 'gpt-5-mini' });
    const r = await l.ler(Buffer.from('jpeg'));
    expect(r.resposta.numero_canhoto).toBe('123');
    expect(l.fonte).toBe('gpt');
    const [url, init] = f.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect((init!.headers as Record<string, string>).authorization).toBe('Bearer sk-teste');
    const body = JSON.parse(init!.body as string);
    expect(body.model).toBe('gpt-5-mini');
    expect(body.messages[1].content[0].image_url.url).toMatch(/^data:image\/jpeg;base64,/);
  });

  it('DeepSeek e personalizado usam a URL certa', async () => {
    const f = mockFetch({ choices: [{ message: { content: `texto ${JSON.stringify(RESPOSTA)} fim` } }] });
    await criarLeitor({ provedor: 'deepseek', chave: 'k', modelo: '' }).ler(Buffer.from('x'));
    expect(f.mock.calls[0][0]).toBe('https://api.deepseek.com/v1/chat/completions');
    await criarLeitor({ provedor: 'personalizado', chave: 'k', modelo: 'llava', urlPersonalizada: 'http://localhost:11434/v1/' }).ler(Buffer.from('x'));
    expect(f.mock.calls[1][0]).toBe('http://localhost:11434/v1/chat/completions');
    expect(() => criarLeitor({ provedor: 'personalizado', chave: 'k', modelo: 'm' })).toThrow(ErroIA);
  });

  it('Gemini: inlineData + chave no cabeçalho', async () => {
    const f = mockFetch({ candidates: [{ content: { parts: [{ text: JSON.stringify(RESPOSTA) }] } }] });
    const r = await criarLeitor({ provedor: 'gemini', chave: 'AIza', modelo: 'gemini-2.5-flash' }).ler(Buffer.from('x'));
    expect(r.resposta.serie).toBe('1');
    const [url, init] = f.mock.calls[0];
    expect(url).toContain('/models/gemini-2.5-flash:generateContent');
    expect(url).not.toContain('AIza');
    expect((init!.headers as Record<string, string>)['x-goog-api-key']).toBe('AIza');
  });

  it('chave inválida vira erro do tipo "chave"', async () => {
    mockFetch({ error: 'bad key' }, 401);
    await expect(criarLeitor({ provedor: 'openai', chave: 'x', modelo: 'gpt-5-mini' }).ler(Buffer.from('x'))).rejects.toMatchObject({ tipo: 'chave' });
  });

  it('combinarComClaude marca a fonte do provedor usado', () => {
    const ocr: LeituraOCR = { tipo: 'dacte', chaves: [], chavesCte: [], canhoto: null, ordemColeta: null };
    const r = combinarComClaude(ocr, decidir(ocr), { ...RESPOSTA, numero_canhoto: '4567' }, 'gemini', 'Gemini');
    expect(r.numero).toBe('4567');
    expect(r.fonte).toBe('gemini');
  });
});
