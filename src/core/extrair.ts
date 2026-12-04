import { extrairChaves, normalizarTrechoNumerico, semZerosEsquerda } from './chave';
import type { Canhoto, LeituraOCR, OrdemColeta, Palavra, TipoDocumento } from './tipos';

/** Normaliza um número lido (remove pontos/espaços, corrige confusões) e valida o formato (1 a 9 dígitos, não zero). */
export function normalizarNumeroNF(bruto: string | null | undefined): string | null {
  if (bruto == null) return null;
  const s = normalizarTrechoNumerico(String(bruto).trim()).replace(/[.\s\-'`´‘’"]/g, '');
  if (!/^\d+$/.test(s)) return null;
  if (s.length > 9) return null;
  const n = semZerosEsquerda(s);
  if (n === '0') return null;
  return n;
}

/** Junta grupos numéricos (ex.: "000.000.104" ou "000 000 104") enquanto couberem em 9 dígitos. */
function juntarGrupos(trecho: string): string | null {
  const grupos = trecho.trim().split(/\s+/);
  let acc = '';
  for (const g of grupos) {
    const d = normalizarTrechoNumerico(g).replace(/[.\-]/g, '');
    if (!/^\d+$/.test(d)) break;
    if ((acc + d).length > 9) {
      if (!acc) return null;
      break;
    }
    acc += d;
  }
  return acc || null;
}

/** Número do canhoto de NF-e: quadro "NF-e Nº 000000104 / Série 001". */
export function extrairCanhoto(texto: string): Canhoto | null {
  const re = /NF-?e\s*\n?\s*N\s*[º°o0.:ª?]{0,2}\s*[:.]?\s*((?:[0-9Oo][0-9Oo.]*)(?: [0-9Oo][0-9Oo.]*){0,3})/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(texto))) {
    const bruto = juntarGrupos(m[1]);
    // o número impresso no canhoto vem com zeros à esquerda; 1–2 dígitos soltos costumam ser ruído
    if (!bruto || bruto.length < 3) continue;
    const numero = normalizarNumeroNF(bruto);
    if (!numero) continue;
    const depois = texto.slice(m.index, m.index + m[0].length + 60);
    const s = /S[ÉEé]RIE\s*:?\s*([0-9Oo]{1,3})\b/i.exec(depois);
    const serie = s ? normalizarTrechoNumerico(s[1]).padStart(3, '0') : null;
    return { numero, serie };
  }
  return null;
}

function listaDeNotas(trecho: string): string[] {
  return trecho
    .split(/[,;/\s]+/)
    .map((t) => normalizarNumeroNF(t.replace(/[^0-9OoIl|SBZG]/g, '')))
    .filter((n): n is string => !!n && n.length >= 3);
}

/** Layout B (SSW): "NOTAS FISCAIS: 5432" e/ou "OBSERVAÇÕES: 45838,45853,...". */
export function extrairOrdemLayoutB(texto: string): OrdemColeta | null {
  const notas: string[] = [];
  const reNF = /NOTAS[ \t]+FISCA[I1l]S[ \t]*:?[ \t]*([^\n]*)/gi;
  let m: RegExpExecArray | null;
  while ((m = reNF.exec(texto))) {
    const linha = m[1].split(/[A-Za-zÀ-ú]{4,}/)[0]; // para no próximo rótulo
    notas.push(...listaDeNotas(linha));
  }
  const obs = /OBSERVA[ÇC][ÕO0]ES\s*:?\s*([\s\S]{0,240})/i.exec(texto);
  const daObs: string[] = [];
  if (obs) {
    const lista = /(\d{3,9}(?:\s*[,;]\s*\d{3,9})+)/.exec(obs[1]);
    if (lista) daObs.push(...listaDeNotas(lista[1]));
    else {
      const nf = /\bN\.?\s*F(?:S|s|\.|-?e)?\.?\s*:?\s*(\d{3,9})\b/i.exec(obs[1]);
      if (nf) daObs.push(nf[1].replace(/^0+/, ''));
    }
  }
  const todas = [...notas, ...daObs].filter((n, i, a) => a.indexOf(n) === i);
  if (!todas.length) return null;
  return { numero: todas[0], outras: todas.slice(1), layout: 'B' };
}

/** Layout A (Farrapos): quadro "Nº Nota Fiscal" — versão por texto (número na mesma linha, logo após o rótulo). */
export function extrairOrdemLayoutATexto(texto: string): OrdemColeta | null {
  const re = /N\s*[º°o0.ª]{0,2}\s*\.?\s*Nota\s+Fiscal\s*:?\s*['`´‘’"]*\s*([0-9OoIl|SBZG][0-9OoIl|SBZG.]{2,11})\b/i;
  const m = re.exec(texto);
  if (!m) return null;
  const n = normalizarNumeroNF(m[1]);
  return n && n.length >= 3 ? { numero: n, outras: [], layout: 'A' } : null;
}

/**
 * Layout A por posição: procura o rótulo "Nota Fiscal" (singular) e escolhe o número que está
 * na mesma coluna, logo abaixo (ou à direita na mesma linha). Evita o número da "Ordem de Coleta".
 */
export function extrairOrdemLayoutAPosicao(palavras: Palavra[]): OrdemColeta | null {
  for (let i = 0; i + 1 < palavras.length; i++) {
    if (!/^nota$/i.test(palavras[i].texto) || !/^fiscal:?$/i.test(palavras[i + 1].texto)) continue;
    const rot = [palavras[i], palavras[i + 1]];
    if (i > 0 && /^N\W{0,2}$|^N[º°o]\.?$/i.test(palavras[i - 1].texto)) rot.unshift(palavras[i - 1]);
    const x0 = Math.min(...rot.map((p) => p.x0));
    const x1 = Math.max(...rot.map((p) => p.x1));
    const y0 = Math.min(...rot.map((p) => p.y0));
    const y1 = Math.max(...rot.map((p) => p.y1));
    const h = Math.max(1, y1 - y0);
    const w = x1 - x0;
    let melhor: { n: string; d: number } | null = null;
    for (const p of palavras) {
      if (rot.includes(p)) continue;
      const limpo = p.texto.replace(/^['`´‘’"]+/, '');
      if (!/^[0-9OoIl|SBZG.]{3,12}$/.test(limpo) || !/\d/.test(limpo)) continue;
      const n = normalizarNumeroNF(limpo);
      if (!n || n.length < 3) continue;
      const cx = (p.x0 + p.x1) / 2;
      const cy = (p.y0 + p.y1) / 2;
      const abaixo = cy > y1 && cy < y1 + 4 * h && cx >= x0 - 0.4 * w && cx <= x1 + 0.4 * w;
      const direita = cy >= y0 - 0.5 * h && cy <= y1 + 0.5 * h && p.x0 >= x1 && p.x0 < x1 + 3 * w;
      if (!abaixo && !direita) continue;
      const d = abaixo ? cy - y1 : (p.x0 - x1) / 2;
      if (!melhor || d < melhor.d) melhor = { n, d };
    }
    if (melhor) return { numero: melhor.n, outras: [], layout: 'A' };
  }
  return null;
}

export function detectarTipo(texto: string, temChave: boolean, temCanhoto: boolean): TipoDocumento {
  if (/DACTE|CONHECIMENTO\s+DE\s+TRANSPORTE/i.test(texto) || temChave) return 'dacte';
  if (/ORDEM\s+DE\s+COLETA|MERCADORIA\s+A\s+COLETAR|COLETA\s+PROGRAMADA|SOLICITA[ÇC][ÃA]O\s+DE\s+COLETA/i.test(texto)) return 'ordem_coleta';
  if (temCanhoto) return 'canhoto';
  return 'outro';
}

/** Junta todas as regras de extração sobre o texto (e palavras com posição, se houver) de um OCR. */
export function lerTexto(texto: string, palavras: Palavra[] = []): LeituraOCR {
  const { nfe, cte } = extrairChaves(texto);
  const canhoto = extrairCanhoto(texto);
  const tipo = detectarTipo(texto, nfe.length > 0, !!canhoto);
  let ordemColeta: OrdemColeta | null = null;
  if (!nfe.length && !canhoto) {
    ordemColeta =
      extrairOrdemLayoutB(texto) ?? extrairOrdemLayoutAPosicao(palavras) ?? extrairOrdemLayoutATexto(texto);
  }
  return { tipo: ordemColeta && tipo === 'outro' ? 'ordem_coleta' : tipo, chaves: nfe, chavesCte: cte, canhoto, ordemColeta };
}

/** Combina várias leituras (variantes de imagem / regiões) numa só, preservando a primeira de cada coisa. */
export function mesclarLeituras(leituras: LeituraOCR[]): LeituraOCR {
  const out: LeituraOCR = { tipo: 'outro', chaves: [], chavesCte: [], canhoto: null, ordemColeta: null };
  for (const l of leituras) {
    for (const c of l.chaves) {
      const existente = out.chaves.find((x) => x.chave === c.chave);
      if (!existente) out.chaves.push(c);
      else if (!c.corrigida) existente.corrigida = false;
    }
    for (const c of l.chavesCte) if (!out.chavesCte.includes(c)) out.chavesCte.push(c);
    out.canhoto ??= l.canhoto;
    out.ordemColeta ??= l.ordemColeta;
    if (out.tipo === 'outro') out.tipo = l.tipo;
  }
  out.chaves = [...out.chaves.filter((c) => !c.corrigida), ...out.chaves.filter((c) => c.corrigida)];
  if (out.chaves.length) out.tipo = 'dacte';
  return out;
}
