import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import iconv from 'iconv-lite';
import { afterAll, describe, expect, it } from 'vitest';
import { analisar, caminhoPerigoso, decodificarNome, prepararEntradas } from '../src/main/entrada';
import { limitador } from '../src/main/limitador';
import { csv, montarLinhas } from '../src/main/saida';
import { decidir, lerTexto } from '../src/core';

/** Escreve um zip simples (sem compressão) com nomes arbitrários, inclusive perigosos. */
function zipManual(arquivos: { nome: string; dados: Buffer; utf8?: boolean }[]): Buffer {
  const partes: Buffer[] = [];
  const central: Buffer[] = [];
  let off = 0;
  for (const a of arquivos) {
    const nome = a.utf8 === false ? iconv.encode(a.nome, 'cp850') : Buffer.from(a.nome, 'utf8');
    const crc = zlib.crc32(a.dados);
    const flag = a.utf8 === false ? 0 : 0x800;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flag, 6); lh.writeUInt16LE(0, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(a.dados.length, 18); lh.writeUInt32LE(a.dados.length, 22); lh.writeUInt16LE(nome.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(flag, 8);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(a.dados.length, 20); ch.writeUInt32LE(a.dados.length, 24); ch.writeUInt16LE(nome.length, 28); ch.writeUInt32LE(off, 42);
    partes.push(lh, nome, a.dados);
    central.push(ch, nome);
    off += 30 + nome.length + a.dados.length;
  }
  const cd = Buffer.concat(central);
  const fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(arquivos.length, 8); fim.writeUInt16LE(arquivos.length, 10);
  fim.writeUInt32LE(cd.length, 12); fim.writeUInt32LE(off, 16);
  return Buffer.concat([...partes, cd, fim]);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rnf-teste-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('entrada: zips, pastas e imagens soltas', () => {
  const img = Buffer.from('não é uma imagem de verdade, só bytes');
  const zipPath = path.join(tmp, 'lote.zip');
  fs.writeFileSync(zipPath, zipManual([
    { nome: 'pasta/sub/FIN-_202612041151_0001.jpg', dados: img },
    { nome: 'pasta/FIN-_202612041151_0002.JPG', dados: img },
    { nome: 'Thumbs.db', dados: img },
    { nome: '__MACOSX/pasta/._FIN-_0001.jpg', dados: img },
    { nome: 'leia-me.txt', dados: img },
    { nome: '../../fora.jpg', dados: img },
    { nome: 'acentuação.png', dados: img },
    { nome: 'cópia.jpg', dados: img, utf8: false },
  ]));
  const pasta = path.join(tmp, 'pasta');
  fs.mkdirSync(path.join(pasta, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(pasta, 'a.png'), img);
  fs.writeFileSync(path.join(pasta, 'sub', 'b.tiff'), img);
  fs.writeFileSync(path.join(pasta, 'sub', 'c.pdf'), img);
  const solta = path.join(tmp, 'solta.webp');
  fs.writeFileSync(solta, img);

  it('conta imagens e ignora lixo', async () => {
    const r = await analisar([zipPath, pasta, solta]);
    expect(r).toMatchObject({ zips: 1, pastas: 1, imagensSoltas: 3, totalImagens: 7 });
    expect(r.ignorados).toBe(5);
  });

  it('extrai em streaming sem zip slip e com nomes decodificados', async () => {
    const dir = path.join(tmp, 'lote-x');
    const { arquivos, erros } = await prepararEntradas([zipPath, pasta, solta], dir, () => undefined, () => false);
    expect(erros).toEqual([]);
    const nomes = arquivos.map((a) => a.nomeOriginal).sort();
    expect(nomes).toEqual(['FIN-_202612041151_0001.jpg', 'FIN-_202612041151_0002.JPG', 'a.png', 'acentuação.png', 'b.tiff', 'cópia.jpg', 'solta.webp'].sort());
    for (const a of arquivos) expect(fs.existsSync(a.caminho)).toBe(true);
    expect(fs.existsSync(path.join(tmp, 'fora.jpg'))).toBe(false);
    expect(fs.existsSync(path.join(dir, '..', 'fora.jpg'))).toBe(false);
    // as imagens soltas não são copiadas nem alteradas
    expect(arquivos.find((a) => a.nomeOriginal === 'solta.webp')!.caminho).toBe(solta);
  });

  it('zip corrompido gera erro claro', async () => {
    const ruim = path.join(tmp, 'ruim.zip');
    fs.writeFileSync(ruim, Buffer.from('isto não é zip'));
    const r = await analisar([ruim]);
    expect(r.erros[0]).toMatch(/corrompido/);
  });

  it('detecta caminhos perigosos e decodifica CP850', () => {
    expect(caminhoPerigoso('../a.jpg')).toBe(true);
    expect(caminhoPerigoso('/etc/a.jpg')).toBe(true);
    expect(caminhoPerigoso('C:\\a.jpg')).toBe(true);
    expect(caminhoPerigoso('a/b.jpg')).toBe(false);
    expect(decodificarNome(Buffer.from([0x63, 0xa2, 0x70, 0x69, 0x61]), false)).toBe('cópia');
  });
});

describe('saída e utilitários', () => {
  it('limitador respeita a concorrência', async () => {
    const lim = limitador(2);
    let ativos = 0;
    let pico = 0;
    await Promise.all(Array.from({ length: 8 }, () => lim(async () => {
      ativos++; pico = Math.max(pico, ativos);
      await new Promise((r) => setTimeout(r, 5));
      ativos--;
    })));
    expect(pico).toBe(2);
  });

  it('monta linhas com duplicatas, _revisar e CSV com chave como texto', () => {
    const k = '35261140774179000159550010000011091098582769';
    const mk = (id: number, texto: string, nome: string) => {
      const leitura = lerTexto(texto);
      return { id, caminho: nome, nomeOriginal: nome, origem: 'x.zip', status: 'ok' as const, enviadoClaude: false, leitura, resultado: decidir(leitura) };
    };
    const itens = [mk(0, `NF-E: ${k}`, 'a.jpg'), mk(1, `NF-E: ${k}`, 'b.JPG'), mk(2, 'nada', 'c.jpg')];
    const l = montarLinhas(itens, { incluirRevisar: true });
    expect(l.map((x) => (x.pasta ? `${x.pasta}/` : '') + x.novoNome)).toEqual(['1109.jpg', '1109_2.jpg', '_revisar/c.jpg']);
    const texto = csv(l).toString('utf8');
    expect(texto.startsWith('\ufeffarquivo_original;novo_nome')).toBe(true);
    expect(texto).toContain(`="${k}"`);
  });
});
