import { calcularDV, cnpjValido, cpfValido, dvValido } from './dv';
import type { ChaveEncontrada } from './tipos';

export const UFS_VALIDAS = new Set([
  '11', '12', '13', '14', '15', '16', '17', '21', '22', '23', '24', '25', '26', '27', '28', '29',
  '31', '32', '33', '35', '41', '42', '43', '50', '51', '52', '53',
]);

export interface CamposChave {
  cUF: string;
  aamm: string;
  cnpj: string;
  modelo: string;
  serie: string;
  nNF: string;
  tpEmis: string;
  cNF: string;
  dv: string;
}

export function decomporChave(chave: string): CamposChave {
  return {
    cUF: chave.slice(0, 2),
    aamm: chave.slice(2, 6),
    cnpj: chave.slice(6, 20),
    modelo: chave.slice(20, 22),
    serie: chave.slice(22, 25),
    nNF: chave.slice(25, 34),
    tpEmis: chave.slice(34, 35),
    cNF: chave.slice(35, 43),
    dv: chave.slice(43, 44),
  };
}

export function semZerosEsquerda(n: string): string {
  const s = n.replace(/^0+/, '');
  return s === '' ? '0' : s;
}

/** Número da NF (sem zeros à esquerda) contido na chave. */
export function numeroDaChave(chave: string): string {
  return semZerosEsquerda(chave.slice(25, 34));
}

export function serieDaChave(chave: string): string {
  return chave.slice(22, 25);
}

export function ehModeloNFe(chave: string): boolean {
  return chave.slice(20, 22) === '55';
}

/** Checagens estruturais além do DV (usadas para aceitar correções). */
export function estruturaPlausivel(chave: string): boolean {
  const c = decomporChave(chave);
  if (!UFS_VALIDAS.has(c.cUF)) return false;
  const mes = Number(c.aamm.slice(2));
  if (mes < 1 || mes > 12) return false;
  if (!cnpjValido(c.cnpj) && !(c.cnpj.startsWith('000') && cpfValido(c.cnpj.slice(3)))) return false;
  if (c.nNF === '000000000') return false;
  return true;
}

export function chaveNFeValida(chave: string): boolean {
  return dvValido(chave) && ehModeloNFe(chave);
}

/** Pares de dígitos que o OCR costuma confundir visualmente. */
const CONFUSOES: Record<string, string> = {
  '0': '869',
  '1': '74',
  '2': '7',
  '3': '859',
  '4': '19',
  '5': '638',
  '6': '580',
  '7': '12',
  '8': '03695',
  '9': '8403',
};

/**
 * Tenta corrigir 1 dígito (substituição por confusão visual) para que a chave valide:
 * DV, modelo 55 e estrutura plausível. Só aceita se houver exatamente UMA correção possível.
 */
export function corrigirUmDigito(chave: string): string | null {
  if (!/^\d{44}$/.test(chave)) return null;
  const achadas = new Set<string>();
  for (let i = 0; i < 44; i++) {
    for (const alt of CONFUSOES[chave[i]]) {
      const c = chave.slice(0, i) + alt + chave.slice(i + 1);
      if (dvValido(c) && ehModeloNFe(c) && estruturaPlausivel(c)) achadas.add(c);
    }
  }
  return achadas.size === 1 ? [...achadas][0] : null;
}

/**
 * Preenche dígitos ilegíveis ("?") de uma chave. Com 1 "?", o DV módulo 11 determina no máximo
 * uma solução. Com mais de 1, não arrisca (retorna null).
 */
export function preencherIlegiveis(chave: string): string | null {
  if (chave.length !== 44 || !/^[\d?]{44}$/.test(chave)) return null;
  const pos = [...chave].map((ch, i) => (ch === '?' ? i : -1)).filter((i) => i >= 0);
  if (pos.length === 0) return dvValido(chave) ? chave : null;
  if (pos.length > 1) return null;
  const i = pos[0];
  if (i === 43) return chave.slice(0, 43) + String(calcularDV(chave.slice(0, 43)));
  const sols: string[] = [];
  for (let d = 0; d <= 9; d++) {
    const c = chave.slice(0, i) + d + chave.slice(i + 1);
    if (dvValido(c) && ehModeloNFe(c) && estruturaPlausivel(c)) sols.push(c);
  }
  return sols.length === 1 ? sols[0] : null;
}

/** Corrige confusões comuns do OCR (letras lidas no lugar de dígitos). Aplicar só em trechos numéricos. */
export function normalizarTrechoNumerico(s: string): string {
  return s
    .replace(/[Oo]/g, '0')
    .replace(/[Il|]/g, '1')
    .replace(/S/g, '5')
    .replace(/B/g, '8')
    .replace(/Z/g, '2')
    .replace(/G/g, '6');
}

/** Um token "parece numérico" se pelo menos 60% dos seus caracteres alfanuméricos já são dígitos. */
function tokenNumerico(tok: string): boolean {
  const alnum = tok.replace(/[^0-9A-Za-z|]/g, '');
  if (alnum.length === 0) return false;
  const dig = alnum.replace(/\D/g, '').length;
  if (dig === 0) return false;
  if (/^[0-9OoIlSBZG|]+$/.test(alnum)) return true;
  return dig / alnum.length >= 0.6;
}

/** Extrai sequências de dígitos de uma linha, juntando grupos separados por espaço, ponto ou traço. */
export function sequenciasNumericas(linha: string): string[] {
  const limpa = linha.replace(/\b(NF-?E|CT-?E|DC-?E|NFE|CTE)\s*[:.]/gi, ' | ');
  const tokens = limpa.split(/\s+/).filter(Boolean);
  const runs: string[] = [];
  let atual = '';
  for (const tok of tokens) {
    if (tokenNumerico(tok)) {
      atual += normalizarTrechoNumerico(tok).replace(/\D/g, '');
    } else {
      if (atual) runs.push(atual);
      atual = '';
    }
  }
  if (atual) runs.push(atual);
  return runs;
}

export interface ResultadoChaves {
  nfe: ChaveEncontrada[];
  cte: string[];
}

function candidatasDaSequencia(seq: string): { chave: string; corrigida: boolean }[] {
  const out: { chave: string; corrigida: boolean }[] = [];
  if (seq.length < 44 || seq.length > 48 * 2) return out;
  // 1) janelas exatas com DV válido
  const exatas: string[] = [];
  for (let i = 0; i + 44 <= seq.length; i++) {
    const w = seq.slice(i, i + 44);
    if (dvValido(w)) exatas.push(w);
  }
  if (exatas.length) return exatas.map((chave) => ({ chave, corrigida: false }));
  // 2) sequência de 45 dígitos: um dígito "duplicado" no meio — tentar remover cada posição
  if (seq.length === 45) {
    const sols = new Set<string>();
    for (let i = 0; i < 45; i++) {
      const c = seq.slice(0, i) + seq.slice(i + 1);
      if (dvValido(c) && ehModeloNFe(c) && estruturaPlausivel(c)) sols.add(c);
    }
    if (sols.size === 1) return [{ chave: [...sols][0], corrigida: true }];
  }
  // 3) exatamente 44 dígitos: correção de 1 dígito por confusão visual
  if (seq.length === 44) {
    const c = corrigirUmDigito(seq);
    if (c) return [{ chave: c, corrigida: true }];
  }
  return out;
}

/** Procura chaves de acesso de 44 dígitos no texto do OCR. Retorna NF-e (modelo 55) e CT-e (57) na ordem em que aparecem. */
export function extrairChaves(texto: string): ResultadoChaves {
  const nfe: ChaveEncontrada[] = [];
  const cte: string[] = [];
  const vistas = new Set<string>();
  const linhas = texto.split(/\r?\n/);
  const seqs: string[] = [];
  for (const l of linhas) seqs.push(...sequenciasNumericas(l));
  // chave quebrada em duas linhas consecutivas
  for (let i = 0; i + 1 < linhas.length; i++) {
    const a = sequenciasNumericas(linhas[i]);
    const b = sequenciasNumericas(linhas[i + 1]);
    if (a.length && b.length) {
      const j = a[a.length - 1] + b[0];
      if (j.length >= 44 && j.length <= 48 && a[a.length - 1].length < 44) seqs.push(j);
    }
  }
  for (const s of seqs) {
    for (const c of candidatasDaSequencia(s)) {
      if (vistas.has(c.chave)) continue;
      vistas.add(c.chave);
      const modelo = c.chave.slice(20, 22);
      if (modelo === '55') nfe.push(c);
      else if (modelo === '57') cte.push(c.chave);
    }
  }
  // chaves exatas antes das corrigidas, preservando a ordem de leitura
  const ordenadas = [...nfe.filter((c) => !c.corrigida), ...nfe.filter((c) => c.corrigida)];
  return { nfe: ordenadas, cte };
}

/** Limpa uma chave devolvida pelo Claude e tenta validá-la (com "?" ou 1 dígito errado). */
export function validarChaveExterna(bruta: string | null | undefined): ChaveEncontrada | null {
  if (!bruta) return null;
  const s = bruta.replace(/[^\d?]/g, '');
  if (s.length !== 44) return null;
  if (!s.includes('?')) {
    if (chaveNFeValida(s)) return { chave: s, corrigida: false };
    const c = corrigirUmDigito(s);
    return c ? { chave: c, corrigida: true } : null;
  }
  const p = preencherIlegiveis(s);
  return p && chaveNFeValida(p) ? { chave: p, corrigida: true } : null;
}
