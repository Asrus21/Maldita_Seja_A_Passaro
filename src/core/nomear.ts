const RESERVADOS = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** Mantém só letras, dígitos, espaço, ponto, sublinhado e hífen. */
export function sanitizarNome(nome: string): string {
  let s = nome.normalize('NFC').replace(/[^\p{L}\p{N} ._-]/gu, '_');
  s = s.replace(/_{2,}/g, '_').replace(/\s{2,}/g, ' ').trim().replace(/^[. ]+|[. ]+$/g, '');
  if (!s) s = 'arquivo';
  if (RESERVADOS.test(s)) s = `_${s}`;
  return s;
}

export function separarExtensao(arquivo: string): { base: string; ext: string } {
  const nome = arquivo.split(/[\\/]/).pop() ?? arquivo;
  const i = nome.lastIndexOf('.');
  if (i <= 0) return { base: nome, ext: '' };
  return { base: nome.slice(0, i), ext: nome.slice(i).toLowerCase() };
}

export interface ItemNomear {
  original: string;
  numero: string | null;
  /** Pasta de destino dentro do zip ('' = raiz, '_revisar' = subpasta). */
  pasta?: string;
}

/**
 * Gera os nomes finais: número da NF (sem zeros à esquerda) + extensão original em minúsculas.
 * Sem número → mantém o nome original (sanitizado). Duplicatas recebem _2, _3… Nunca sobrescreve.
 */
export function gerarNomes(itens: ItemNomear[]): string[] {
  const usados = new Set<string>();
  return itens.map((it) => {
    const { base, ext } = separarExtensao(it.original);
    const extOk = sanitizarNome(ext.replace(/^\./, '')).toLowerCase();
    const raiz = it.numero ? sanitizarNome(it.numero.replace(/^0+(?=\d)/, '')) : sanitizarNome(base);
    const pasta = it.pasta ?? '';
    let k = 1;
    let nome = '';
    for (;;) {
      nome = `${raiz}${k > 1 ? `_${k}` : ''}${ext ? `.${extOk}` : ''}`;
      const chave = `${pasta}/${nome}`.toLowerCase();
      if (!usados.has(chave)) { usados.add(chave); break; }
      k++;
    }
    return nome;
  });
}
