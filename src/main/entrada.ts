import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import iconv from 'iconv-lite';
import yauzl from 'yauzl';
import type { ResumoEntrada } from '../shared/ipc';

export const EXT_IMAGEM = new Set(['.jpg', '.jpeg', '.png', '.tif', '.tiff', '.bmp', '.webp']);

export interface ArquivoEntrada {
  caminho: string;
  nomeOriginal: string;
  origem: string;
}

export function ehImagem(nome: string): boolean {
  return EXT_IMAGEM.has(path.extname(nome).toLowerCase());
}

function ehZip(nome: string): boolean {
  return path.extname(nome).toLowerCase() === '.zip';
}

/** Entradas de zip que devem ser ignoradas (lixo do macOS/Windows, caminhos perigosos). */
function ignorarEntrada(nome: string): boolean {
  const partes = nome.split(/[\\/]/);
  const base = partes[partes.length - 1];
  if (partes.some((p) => p === '__MACOSX')) return true;
  if (base.startsWith('._') || /^thumbs\.db$/i.test(base) || /\.db$/i.test(base) || /^desktop\.ini$/i.test(base)) return true;
  return false;
}

/** Proteção contra zip slip: caminho absoluto, com unidade ou com "..". */
export function caminhoPerigoso(nome: string): boolean {
  return path.isAbsolute(nome) || /^[a-zA-Z]:/.test(nome) || nome.split(/[\\/]/).includes('..');
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

export function decodificarNome(buf: Buffer, utf8Flag: boolean): string {
  if (utf8Flag) return buf.toString('utf8');
  try {
    return utf8.decode(buf);
  } catch {
    return iconv.decode(buf, 'cp850'); // padrão do Windows em pt-BR para zips antigos
  }
}

function abrirZip(caminho: string): Promise<yauzl.ZipFile> {
  return new Promise((res, rej) =>
    yauzl.open(caminho, { lazyEntries: true, decodeStrings: false, autoClose: true, strictFileNames: false, validateEntrySizes: true }, (e, z) =>
      e || !z ? rej(e ?? new Error('zip inválido')) : res(z),
    ),
  );
}

/** Percorre o zip entrada a entrada (streaming), sem carregar tudo em memória. */
async function percorrerZip(
  caminho: string,
  cb: (nome: string, abrir: () => Promise<NodeJS.ReadableStream>) => Promise<void>,
): Promise<void> {
  const zip = await abrirZip(caminho);
  await new Promise<void>((resolve, reject) => {
    zip.on('error', reject);
    zip.on('end', () => resolve());
    zip.on('entry', (entry: yauzl.Entry) => {
      const nome = decodificarNome(entry.fileName as unknown as Buffer, (entry.generalPurposeBitFlag & 0x800) !== 0);
      if (/\/$/.test(nome)) return zip.readEntry();
      const abrir = () =>
        new Promise<NodeJS.ReadableStream>((r, j) => zip.openReadStream(entry, (e, s) => (e || !s ? j(e ?? new Error('falha ao ler')) : r(s))));
      cb(nome, abrir).then(() => zip.readEntry(), reject);
    });
    zip.readEntry();
  });
}

async function contarZip(caminho: string, r: ResumoEntrada, nivel = 0): Promise<void> {
  await percorrerZip(caminho, async (nome) => {
    if (ignorarEntrada(nome) || caminhoPerigoso(nome)) r.ignorados++;
    else if (ehImagem(nome)) r.totalImagens++;
    else if (ehZip(nome) && nivel === 0) r.totalImagens += 0; // zips internos são contados ao extrair
    else r.ignorados++;
  });
}

function listarPasta(dir: string, out: string[] = []): string[] {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) {
      if (d.name === '__MACOSX') continue;
      listarPasta(p, out);
    } else if (d.isFile()) out.push(p);
  }
  return out;
}

/** Expande pastas e classifica os caminhos recebidos. */
export function classificar(caminhos: string[]): { zips: string[]; imagens: string[]; pastas: string[]; ignorados: string[] } {
  const zips: string[] = [];
  const imagens: string[] = [];
  const pastas: string[] = [];
  const ignorados: string[] = [];
  const vistos = new Set<string>();
  const add = (p: string) => {
    const k = path.resolve(p).toLowerCase();
    if (vistos.has(k)) return;
    vistos.add(k);
    if (ehZip(p)) zips.push(p);
    else if (ehImagem(p) && !ignorarEntrada(p)) imagens.push(p);
    else ignorados.push(p);
  };
  for (const c of caminhos) {
    let st: fs.Stats;
    try {
      st = fs.statSync(c);
    } catch {
      ignorados.push(c);
      continue;
    }
    if (st.isDirectory()) {
      pastas.push(c);
      for (const f of listarPasta(c)) add(f);
    } else add(c);
  }
  return { zips, imagens, pastas, ignorados };
}

export async function analisar(caminhos: string[]): Promise<ResumoEntrada> {
  const c = classificar(caminhos);
  const r: ResumoEntrada = { zips: c.zips.length, imagensSoltas: c.imagens.length, pastas: c.pastas.length, totalImagens: c.imagens.length, ignorados: c.ignorados.length, erros: [] };
  for (const z of c.zips) {
    try {
      await contarZip(z, r);
    } catch (e) {
      r.erros.push(`${path.basename(z)}: zip corrompido ou ilegível (${(e as Error).message})`);
    }
  }
  return r;
}

/**
 * Prepara a lista de imagens do lote. Imagens soltas são lidas no lugar (nunca alteradas);
 * zips são extraídos em streaming para a pasta temporária do lote.
 */
export async function prepararEntradas(
  caminhos: string[],
  dirLote: string,
  aoAvancar: (msg: string) => void,
  cancelado: () => boolean,
): Promise<{ arquivos: ArquivoEntrada[]; erros: string[] }> {
  const c = classificar(caminhos);
  const arquivos: ArquivoEntrada[] = c.imagens.map((p) => ({ caminho: p, nomeOriginal: path.basename(p), origem: 'imagens avulsas' }));
  const erros: string[] = [];
  let seq = 0;
  const extrair = async (zipPath: string, origem: string, nivel: number) => {
    const destino = path.join(dirLote, 'extraido', String(++seq));
    fs.mkdirSync(destino, { recursive: true });
    let n = 0;
    await percorrerZip(zipPath, async (nome, abrir) => {
      if (cancelado()) return;
      if (ignorarEntrada(nome) || caminhoPerigoso(nome)) return;
      const base = path.basename(nome.replace(/\\/g, '/'));
      if (ehImagem(base)) {
        // Nome em disco controlado por nós (sem usar o caminho do zip) → zip slip impossível.
        const alvo = path.join(destino, `${String(++n).padStart(5, '0')}${path.extname(base).toLowerCase()}`);
        await pipeline(await abrir(), fs.createWriteStream(alvo));
        arquivos.push({ caminho: alvo, nomeOriginal: base, origem });
        if (n % 20 === 0) aoAvancar(`Extraindo ${origem}: ${n} imagens`);
      } else if (ehZip(base) && nivel < 2) {
        const tmp = path.join(destino, `interno_${++n}.zip`);
        await pipeline(await abrir(), fs.createWriteStream(tmp));
        try {
          await extrair(tmp, `${origem}/${base}`, nivel + 1);
        } catch (e) {
          erros.push(`${base} (dentro de ${origem}): ${(e as Error).message}`);
        }
        fs.rmSync(tmp, { force: true });
      }
    });
  };
  for (const z of c.zips) {
    if (cancelado()) break;
    aoAvancar(`Extraindo ${path.basename(z)}…`);
    try {
      await extrair(z, path.basename(z), 0);
    } catch (e) {
      erros.push(`${path.basename(z)}: zip corrompido ou ilegível (${(e as Error).message})`);
    }
  }
  return { arquivos, erros };
}
