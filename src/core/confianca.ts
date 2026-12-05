import { numeroDaChave, serieDaChave, validarChaveExterna } from './chave';
import { normalizarNumeroNF } from './extrair';
import type { ChaveEncontrada, FonteIA, LeituraOCR, RespostaClaude, Resultado, TipoDocumento } from './tipos';

function unicos(lista: (string | null | undefined)[], excluir: (string | null)[] = []): string[] {
  const out: string[] = [];
  for (const x of lista) if (x && !excluir.includes(x) && !out.includes(x)) out.push(x);
  return out;
}

function vazio(tipo: TipoDocumento): Resultado {
  return {
    numero: null, serie: null, fonte: 'nenhuma', confianca: 'REVISAR', dvValido: false, chave: null,
    numeroCanhoto: null, outrasNotas: [], observacoes: [], tipo,
  };
}

/** Decide o número da NF a partir da leitura do OCR (seção 6 da especificação). */
export function decidir(l: LeituraOCR): Resultado {
  const r = vazio(l.tipo);
  r.numeroCanhoto = l.canhoto?.numero ?? null;
  if (l.chaves.length) {
    const k = l.chaves[0];
    const n = numeroDaChave(k.chave);
    r.chave = k.chave;
    r.dvValido = true;
    r.serie = serieDaChave(k.chave);
    r.outrasNotas = unicos(l.chaves.slice(1).map((c) => numeroDaChave(c.chave)), [n]);
    if (k.corrigida) r.observacoes.push('chave corrigida (1 dígito) e validada pelo DV');
    if (l.canhoto) {
      if (l.canhoto.numero === n) {
        r.numero = n; r.fonte = 'chave+canhoto'; r.confianca = 'ALTA';
      } else if (!k.corrigida) {
        // A chave impressa com DV válido prevalece, mas a divergência é registrada para revisão.
        r.numero = n; r.fonte = 'chave'; r.confianca = 'REVISAR';
        r.observacoes.push(`divergência: chave indica ${n}, canhoto indica ${l.canhoto.numero}`);
      } else {
        r.fonte = 'nenhuma'; r.confianca = 'REVISAR';
        r.observacoes.push(`divergência: chave corrigida indica ${n}, canhoto indica ${l.canhoto.numero}`);
      }
    } else {
      r.confianca = k.corrigida ? 'REVISAR' : 'ALTA';
      if (k.corrigida) {
        // Correção sem confirmação independente não é aceita (nunca chutar).
        r.observacoes.push(`chave corrigida sugere NF ${n}, sem confirmação`);
      } else {
        r.numero = n; r.fonte = 'chave';
        r.observacoes.push('canhoto não conferido');
      }
    }
    return r;
  }
  if (l.canhoto) {
    r.numero = l.canhoto.numero; r.serie = l.canhoto.serie; r.fonte = 'canhoto'; r.confianca = 'MEDIA';
    r.observacoes.push('sem chave legível; número do canhoto');
    return r;
  }
  if (l.ordemColeta) {
    r.numero = l.ordemColeta.numero; r.fonte = 'ordem_coleta'; r.confianca = 'MEDIA';
    r.outrasNotas = unicos(l.ordemColeta.outras, [r.numero]);
    r.observacoes.push(`ordem de coleta (layout ${l.ordemColeta.layout})`);
    return r;
  }
  r.observacoes.push('nenhum número identificado');
  return r;
}

/** Deve enviar ao Claude? REVISAR sempre; MÉDIA conforme configuração. */
export function precisaClaude(r: Resultado, enviarMedia: boolean): boolean {
  if (r.confianca === 'REVISAR') return true;
  return r.confianca === 'MEDIA' && enviarMedia;
}

function tipoClaude(t: string | undefined, padrao: TipoDocumento): TipoDocumento {
  return t === 'dacte' || t === 'ordem_coleta' || t === 'canhoto' || t === 'outro' ? t : padrao;
}

/** Combina o resultado do OCR com a resposta do Claude, aplicando as mesmas validações. Nunca inventa número. */
export function combinarComClaude(ocr: LeituraOCR, rOcr: Resultado, c: RespostaClaude, fonteIA: FonteIA = 'claude', nomeIA = 'Claude'): Resultado {
  const tipo = tipoClaude(c.tipo, rOcr.tipo);
  const r = vazio(tipo);
  const chaveC: ChaveEncontrada | null = validarChaveExterna(c.chave_nfe);
  const chaveO: ChaveEncontrada | null = ocr.chaves[0] ?? null;
  const canhC = normalizarNumeroNF(c.numero_canhoto ?? null);
  const canhO = ocr.canhoto?.numero ?? null;
  const ruim = (c.legibilidade ?? '').toLowerCase() === 'ruim';
  const outrasC = (c.outras_notas ?? []).map((x) => normalizarNumeroNF(x));
  r.numeroCanhoto = canhC ?? canhO;
  if (c.observacoes) r.observacoes.push(`${nomeIA}: ${String(c.observacoes).slice(0, 160)}`);
  if (c.chave_nfe && !chaveC) r.observacoes.push(`chave devolvida pela IA (${nomeIA}) não validou pelo DV`);

  const chave = chaveC ?? chaveO;
  if (chave) {
    const n = numeroDaChave(chave.chave);
    r.chave = chave.chave; r.dvValido = true; r.serie = serieDaChave(chave.chave);
    r.outrasNotas = unicos([...ocr.chaves.slice(1).map((x) => numeroDaChave(x.chave)), ...outrasC], [n]);
    if (chaveC && chaveO && chaveC.chave !== chaveO.chave) {
      const nO = numeroDaChave(chaveO.chave);
      if (nO !== n) {
        r.confianca = 'REVISAR'; r.fonte = 'nenhuma';
        r.observacoes.push(`divergência: OCR leu chave da NF ${nO}, ${nomeIA} leu ${n}`);
        return r;
      }
    }
    const confirmadaPorOutraLeitura = !!(chaveC && chaveO && chaveC.chave === chaveO.chave);
    const canhotos = unicos([canhC, canhO]);
    const canhotoConfere = canhotos.includes(n);
    const canhotoDiverge = canhotos.length > 0 && !canhotoConfere;
    const corrigida = (chaveC ?? chaveO)!.corrigida && !confirmadaPorOutraLeitura;
    r.numero = n;
    r.fonte = chaveC ? (canhotoConfere ? 'chave+canhoto' : fonteIA) : canhotoConfere ? 'chave+canhoto' : 'chave';
    if (canhotoConfere) r.confianca = 'ALTA';
    else if (canhotoDiverge) {
      if (corrigida) { r.numero = null; r.fonte = 'nenhuma'; }
      r.confianca = 'REVISAR';
      r.observacoes.push(`divergência: chave indica ${n}, canhoto indica ${canhotos.join('/')}`);
    } else if (corrigida) {
      r.numero = null; r.fonte = 'nenhuma'; r.confianca = 'REVISAR';
      r.observacoes.push(`chave corrigida sugere NF ${n}, sem confirmação`);
    } else r.confianca = 'ALTA';
    if (chaveC?.corrigida) r.observacoes.push(`chave do ${nomeIA} completada/corrigida pelo DV`);
    return r;
  }

  // Sem chave válida: canhoto ou ordem de coleta (sem DV para validar).
  const ordC = normalizarNumeroNF(c.numero_ordem_coleta_nf ?? null) ?? (tipo === 'ordem_coleta' ? outrasC.find(Boolean) ?? null : null);
  const ordO = ocr.ordemColeta?.numero ?? null;
  const candidatos: { n: string | null; o: string | null; fonte: 'canhoto' | 'ordem_coleta' }[] = [
    { n: canhC, o: canhO, fonte: 'canhoto' },
    { n: ordC, o: ordO, fonte: 'ordem_coleta' },
  ];
  for (const cand of candidatos) {
    if (!cand.n && !cand.o) continue;
    if (cand.n && cand.o && cand.n !== cand.o) {
      r.observacoes.push(`divergência: OCR leu ${cand.o}, ${nomeIA} leu ${cand.n}`);
      return r;
    }
    const n = (cand.n ?? cand.o)!;
    if (!cand.n && cand.o) {
      // Claude não confirmou o número que o OCR achou.
      r.numero = n; r.fonte = cand.fonte; r.confianca = rOcr.confianca === 'MEDIA' ? 'MEDIA' : 'REVISAR';
      r.observacoes.push(`${nomeIA} não confirmou o número do OCR`);
    } else {
      r.numero = n; r.fonte = cand.o ? cand.fonte : fonteIA;
      r.confianca = ruim && !cand.o ? 'REVISAR' : 'MEDIA';
      if (cand.o) r.observacoes.push(`confirmado pelo ${nomeIA}`);
      if (ruim && !cand.o) { r.numero = null; r.fonte = 'nenhuma'; r.observacoes.push(`${nomeIA} leu ${n} com legibilidade ruim`); }
    }
    if (cand.fonte === 'canhoto') r.serie = (c.serie ?? ocr.canhoto?.serie ?? null)?.toString().replace(/\D/g, '').padStart(3, '0') || null;
    r.outrasNotas = unicos([...(ocr.ordemColeta?.outras ?? []), ...outrasC], [r.numero]);
    return r;
  }
  r.observacoes.push(`nenhum número identificado (OCR + ${nomeIA})`);
  return r;
}
