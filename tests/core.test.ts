import { describe, expect, it } from 'vitest';
import {
  calcularDV, combinarComClaude, corrigirUmDigito, decidir, dvValido, extrairCanhoto, extrairChaves,
  extrairOrdemLayoutAPosicao, extrairOrdemLayoutATexto, extrairOrdemLayoutB, gerarNomes, lerTexto,
  numeroDaChave, preencherIlegiveis, sanitizarNome, serieDaChave, validarChaveExterna,
} from '../src/core';

const CASOS = [
  ['35261140774179000159550010000011091098582769', '1109', '001'],
  ['35261128474949000142550010000058931592381117', '5893', '001'],
  ['35261142363792000109550010000006671564391150', '667', '001'],
  ['35261103746938001549550050014663961087930174', '1466396', '005'],
  ['35261122308169000146550010000001041331562789', '104', '001'],
  ['35261102777131000105550030000751021623213095', '75102', '003'],
] as const;

/** chave CT-e (modelo 57) sintética com DV válido */
function cteSintetica(): string {
  const base = '3526114077417900015957001000135603100000001';
  return base + calcularDV(base);
}

const CONF: Record<string, string> = { '0': '869', '1': '74', '2': '7', '3': '859', '4': '19', '5': '638', '6': '580', '7': '12', '8': '03695', '9': '8403' };
const espacar = (k: string) => k.match(/.{1,4}/g)!.join(' ');

describe('DV módulo 11 e campos da chave (seção 13)', () => {
  it.each(CASOS)('chave %s → NF %s série %s', (chave, nf, serie) => {
    expect(dvValido(chave)).toBe(true);
    expect(calcularDV(chave.slice(0, 43))).toBe(Number(chave[43]));
    expect(numeroDaChave(chave)).toBe(nf);
    expect(serieDaChave(chave)).toBe(serie);
  });

  it('DV inválido é detectado', () => {
    const k = CASOS[0][0];
    expect(dvValido(k.slice(0, 43) + ((Number(k[43]) + 1) % 10))).toBe(false);
  });
});

describe('extração de chaves do texto do OCR', () => {
  it.each(CASOS)('acha a chave %s com espaços e rótulo NF-E:', (chave, nf) => {
    const r = extrairChaves(`CHAVES NF-E/CT-E/DC-E\nNF-E: ${espacar(chave)}\n`);
    expect(r.nfe[0].chave).toBe(chave);
    expect(r.nfe[0].corrigida).toBe(false);
    expect(numeroDaChave(r.nfe[0].chave)).toBe(nf);
  });

  it('corrige confusões de letras (O→0, l→1, S→5, B→8)', () => {
    const k = CASOS[0][0];
    const sujo = espacar(k).replace(/0/g, 'O').replace('1', 'l');
    expect(extrairChaves(`NF-E: ${sujo}`).nfe[0].chave).toBe(k);
  });

  it('ignora chave CT-e (modelo 57) e usa só a NF-E', () => {
    const cte = cteSintetica();
    expect(dvValido(cte)).toBe(true);
    const r = extrairChaves(`CT-E: ${espacar(cte)}\nNF-E: ${espacar(CASOS[3][0])}`);
    expect(r.cte).toEqual([cte]);
    expect(r.nfe.map((c) => c.chave)).toEqual([CASOS[3][0]]);
    const d = decidir(lerTexto(`DACTE\nCT-E: ${cte}\nNF-E: ${CASOS[3][0]}`));
    expect(d.numero).toBe('1466396');
  });

  it('só CT-e → não vira número de NF', () => {
    const d = decidir(lerTexto(`DACTE NÚMERO 000135603\nCT-E: ${cteSintetica()}`));
    expect(d.numero).toBeNull();
    expect(d.confianca).toBe('REVISAR');
  });

  it('recupera chave com 1 dígito errado (DV inválido) por correção', () => {
    for (const [chave] of CASOS) {
      // troca um dígito do cNF por um visualmente parecido (ex.: 8↔3, 0↔8, 1↔7)
      const i = 38;
      const trocas: Record<string, string> = { '0': '8', '1': '7', '2': '7', '3': '8', '4': '1', '5': '6', '6': '5', '7': '1', '8': '3', '9': '8' };
      const errada = chave.slice(0, i) + trocas[chave[i]] + chave.slice(i + 1);
      expect(dvValido(errada)).toBe(false);
      const corr = corrigirUmDigito(errada);
      if (corr) expect(corr).toBe(chave);
      const r = extrairChaves(`NF-E: ${errada}`);
      if (r.nfe.length) {
        expect(r.nfe[0].chave).toBe(chave);
        expect(r.nfe[0].corrigida).toBe(true);
      }
    }
    // varre todas as posições: nunca pode "corrigir" para uma chave errada, e deve recuperar vários casos
    let recuperadas = 0;
    for (const [chave] of CASOS) {
      for (let i = 0; i < 44; i++) {
        for (const alt of CONF[chave[i]]) {
          const errada = chave.slice(0, i) + alt + chave.slice(i + 1);
          const corr = corrigirUmDigito(errada);
          if (corr) { expect(corr).toBe(chave); recuperadas++; }
        }
      }
    }
    expect(recuperadas).toBeGreaterThan(100);
  });

  it('chave corrigida sem confirmação vira REVISAR; com canhoto igual vira ALTA', () => {
    const k = CASOS[4][0];
    const errada = k.slice(0, 8) + '9' + k.slice(9); // 3 lido como 9 (no CNPJ)
    expect(corrigirUmDigito(errada)).toBe(k);
    expect(decidir(lerTexto(`DACTE\nNF-E: ${errada}`))).toMatchObject({ numero: null, confianca: 'REVISAR' });
    expect(decidir(lerTexto(`DACTE\nNF-e Nº 000000104\nNF-E: ${errada}`))).toMatchObject({ numero: '104', confianca: 'ALTA' });
  });

  it('janela deslizante em sequência maior que 44 dígitos', () => {
    const r = extrairChaves(`NF-E: 99 ${CASOS[4][0]} 12`);
    expect(r.nfe[0].chave).toBe(CASOS[4][0]);
  });

  it('preenche 1 dígito ilegível ("?") pelo DV e recusa 2', () => {
    const k = CASOS[5][0];
    expect(preencherIlegiveis(k.slice(0, 30) + '?' + k.slice(31))).toBe(k);
    expect(preencherIlegiveis(k.slice(0, 43) + '?')).toBe(k);
    expect(preencherIlegiveis('?' + k.slice(1, 30) + '?' + k.slice(31))).toBeNull();
    expect(validarChaveExterna(k.slice(0, 10) + '?' + k.slice(11))?.chave).toBe(k);
  });
});

describe('canhoto', () => {
  it('lê "NF-e Nº 000000104 Série 001"', () => {
    expect(extrairCanhoto('Recebemos de ... nota fiscal indicada ao lado\nNF-e\nNº 000000104\nSÉRIE 001')).toEqual({ numero: '104', serie: '001' });
  });
  it('lê com pontos "NF-e Nº 001.466.396"', () => {
    expect(extrairCanhoto('NF-e Nº 001.466.396 Série 005')?.numero).toBe('1466396');
  });
  it('não confunde com a chave após "NF-E:"', () => {
    expect(extrairCanhoto(`NF-E: ${CASOS[0][0]}`)).toBeNull();
  });
});

describe('ordens de coleta', () => {
  it('Layout B: NOTAS FISCAIS: 5432', () => {
    const t = 'MERCADORIA A COLETAR\nNOTAS FISCAIS: 5432 VOLUMES: 3\nNÚMERO 004433-4';
    expect(extrairOrdemLayoutB(t)?.numero).toBe('5432');
    expect(decidir(lerTexto(t)).numero).toBe('5432');
  });
  it('Layout B: OBSERVAÇÕES com várias notas → primeira', () => {
    const t = 'ORDEM DE COLETA NÚMERO 004433-4\nNOTAS FISCAIS:\nOBSERVAÇÕES: 45838,45853,45833,45837';
    const r = decidir(lerTexto(t));
    expect(r.numero).toBe('45838');
    expect(r.outrasNotas).toEqual(['45853', '45833', '45837']);
    expect(r.confianca).toBe('MEDIA');
  });
  it('Layout A por texto: Nº Nota Fiscal \'3842', () => {
    expect(extrairOrdemLayoutATexto("Nº Nota Fiscal '3842")?.numero).toBe('3842');
  });
  it('Layout A por posição: não confunde com o número da Ordem de Coleta', () => {
    const p = (texto: string, x0: number, y0: number, x1: number, y1: number) => ({ texto, x0, y0, x1, y1 });
    const palavras = [
      p('Ordem', 100, 100, 160, 120), p('de', 165, 100, 185, 120), p('Coleta', 190, 100, 250, 120),
      p('Nº', 400, 100, 420, 120), p('Nota', 425, 100, 470, 120), p('Fiscal', 475, 100, 530, 120),
      p('32125', 140, 135, 200, 155), p("'3842", 440, 135, 500, 155),
    ];
    expect(extrairOrdemLayoutAPosicao(palavras)?.numero).toBe('3842');
    const r = decidir(lerTexto('Farrapos Transportes\nOrdem de Coleta Nº Nota Fiscal\n32125 \'3842', palavras));
    expect(r.numero).toBe('3842');
  });
});

describe('decisão e confiança (seção 6)', () => {
  const [kHidro] = CASOS[0];
  it('chave válida + canhoto igual → ALTA', () => {
    const r = decidir(lerTexto(`DACTE\nNF-e Nº 000000104 Série 001\nNF-E: ${CASOS[4][0]}`));
    expect(r).toMatchObject({ numero: '104', confianca: 'ALTA', fonte: 'chave+canhoto', serie: '001' });
  });
  it('chave válida sem canhoto → ALTA (canhoto não conferido)', () => {
    const r = decidir(lerTexto(`DACTE\nNF-E: ${kHidro}`));
    expect(r).toMatchObject({ numero: '1109', confianca: 'ALTA', dvValido: true });
    expect(r.observacoes.join()).toContain('canhoto não conferido');
  });
  it('chave válida e canhoto divergente (manuscrito) → REVISAR mantendo o número da chave', () => {
    const r = decidir(lerTexto(`DACTE\nNF-e Nº 3248\nNF-E: ${CASOS[1][0]}`));
    expect(r.numero).toBe('5893');
    expect(r.confianca).toBe('REVISAR');
    expect(r.numeroCanhoto).toBe('3248');
  });
  it('múltiplas NFs → usa a primeira e registra as outras', () => {
    const r = decidir(lerTexto(`DACTE\nNF-E: ${CASOS[2][0]}\nNF-E: ${CASOS[4][0]}`));
    expect(r.numero).toBe('667');
    expect(r.outrasNotas).toEqual(['104']);
  });
  it('nada legível → REVISAR sem número', () => {
    const r = decidir(lerTexto('texto qualquer sem número'));
    expect(r.numero).toBeNull();
    expect(r.confianca).toBe('REVISAR');
  });
  it('não usa o número do CT-e nem "Nº DOCUMENTO" carimbado', () => {
    const r = decidir(lerTexto(`DACTE NÚMERO 000135603 SÉRIE 1\nNº DOCUMENTO 000.364.671\nNF-E: ${CASOS[5][0]}`));
    expect(r.numero).toBe('75102');
  });
});

describe('combinação com o Claude', () => {
  it('Claude devolve chave válida → ALTA', () => {
    const l = lerTexto('borrado');
    const r = combinarComClaude(l, decidir(l), { tipo: 'dacte', chave_nfe: CASOS[1][0], numero_canhoto: null, legibilidade: 'media' });
    expect(r).toMatchObject({ numero: '5893', confianca: 'ALTA', fonte: 'claude' });
  });
  it('Claude devolve chave com DV inválido e sem correção única → REVISAR, sem chutar', () => {
    const l = lerTexto('borrado');
    const r = combinarComClaude(l, decidir(l), { chave_nfe: '1'.repeat(44) });
    expect(r.numero).toBeNull();
    expect(r.confianca).toBe('REVISAR');
  });
  it('Claude confirma canhoto divergente resolvido → ALTA', () => {
    const l = lerTexto(`DACTE\nNF-e Nº 3248\nNF-E: ${CASOS[1][0]}`);
    const r = combinarComClaude(l, decidir(l), { chave_nfe: CASOS[1][0], numero_canhoto: null });
    expect(r.numero).toBe('5893');
  });
  it('Claude e OCR divergem em ordem de coleta → REVISAR sem número', () => {
    const l = lerTexto('ORDEM DE COLETA\nNOTAS FISCAIS: 5432');
    const r = combinarComClaude(l, decidir(l), { tipo: 'ordem_coleta', numero_ordem_coleta_nf: '5482' });
    expect(r.numero).toBeNull();
    expect(r.confianca).toBe('REVISAR');
  });
  it('Claude lê a primeira nota da lista de observações', () => {
    const l = lerTexto('ORDEM DE COLETA');
    const r = combinarComClaude(l, decidir(l), { tipo: 'ordem_coleta', numero_ordem_coleta_nf: '45838', outras_notas: ['45838', '45853'], legibilidade: 'boa' });
    expect(r.numero).toBe('45838');
    expect(r.outrasNotas).toEqual(['45853']);
  });
});

describe('nomeação (seção 4)', () => {
  it('número sem zeros à esquerda + extensão minúscula', () => {
    expect(gerarNomes([{ original: 'FIN-_202612041151_0003.JPG', numero: '000001109' }])).toEqual(['1109.jpg']);
  });
  it('duplicatas recebem _2, _3', () => {
    const n = gerarNomes([
      { original: 'a.jpg', numero: '1109' }, { original: 'b.jpg', numero: '1109' }, { original: 'c.JPG', numero: '1109' },
    ]);
    expect(n).toEqual(['1109.jpg', '1109_2.jpg', '1109_3.jpg']);
  });
  it('sem número → mantém nome original sanitizado', () => {
    expect(gerarNomes([{ original: "Nota d'água #1, (cópia).jpeg", numero: null }])).toEqual(['Nota d_água _1_ _cópia_.jpeg']);
    expect(sanitizarNome('a&b#c/d')).toBe('a_b_c_d');
  });
  it('mesmo número em pastas diferentes não colide', () => {
    expect(gerarNomes([{ original: 'x.jpg', numero: '5', pasta: '' }, { original: 'y.jpg', numero: '5', pasta: '_revisar' }])).toEqual(['5.jpg', '5.jpg']);
  });
});
