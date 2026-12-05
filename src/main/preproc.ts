import fs from 'node:fs';
import sharp from 'sharp';

sharp.cache(false);

export interface Regiao {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ImagemPreparada {
  /** Imagem em tons de cinza, normalizada, desentortada e ampliada (PNG). */
  normal: Buffer;
  largura: number;
  altura: number;
  angulo: number;
}

const LARG_ANALISE = 900;

/** Estima a inclinação (graus) pela variância da projeção horizontal dos pixels escuros. */
export function estimarInclinacao(px: Uint8Array, w: number, h: number): number {
  const xs: number[] = [];
  const ys: number[] = [];
  const passo = Math.max(1, Math.floor((w * h) / 400_000));
  for (let i = 0; i < w * h; i += passo) {
    if (px[i] < 140) {
      xs.push(i % w);
      ys.push(Math.floor(i / w));
    }
  }
  if (xs.length < 200) return 0;
  let melhor = 0;
  let melhorVar = -1;
  const hist = new Float64Array(h * 2 + 10);
  for (let a = -5; a <= 5.0001; a += 0.25) {
    const rad = (a * Math.PI) / 180;
    const s = Math.sin(rad);
    const c = Math.cos(rad);
    hist.fill(0);
    for (let k = 0; k < xs.length; k++) {
      const y = Math.round(ys[k] * c - xs[k] * s + h * 0.5);
      if (y >= 0 && y < hist.length) hist[y]++;
    }
    let soma = 0;
    let soma2 = 0;
    for (let k = 0; k < hist.length; k++) {
      soma += hist[k];
      soma2 += hist[k] * hist[k];
    }
    const v = soma2 / hist.length - (soma / hist.length) ** 2;
    if (v > melhorVar) {
      melhorVar = v;
      melhor = a;
    }
  }
  return melhor;
}

/**
 * Apaga linhas longas (bordas de quadros e tabelas), que confundem o OCR e escondem campos
 * como o quadro "NF-e Nº" do canhoto. Traços de texto são curtos e não são afetados.
 */
export function removerLinhas(px: Uint8Array, w: number, h: number): Buffer {
  const out = Buffer.from(px);
  const escuro = (v: number) => v < 150;
  const minH = Math.max(60, Math.round(w * 0.06));
  const minV = Math.max(60, Math.round(h * 0.07));
  for (let y = 0; y < h; y++) {
    let ini = -1;
    for (let x = 0; x <= w; x++) {
      const e = x < w && escuro(px[y * w + x]);
      if (e && ini < 0) ini = x;
      else if (!e && ini >= 0) {
        if (x - ini >= minH) out.fill(255, y * w + ini, y * w + x);
        ini = -1;
      }
    }
  }
  for (let x = 0; x < w; x++) {
    let ini = -1;
    for (let y = 0; y <= h; y++) {
      const e = y < h && escuro(px[y * w + x]);
      if (e && ini < 0) ini = y;
      else if (!e && ini >= 0) {
        if (y - ini >= minV) for (let k = ini; k < y; k++) out[k * w + x] = 255;
        ini = -1;
      }
    }
  }
  return out;
}

/** Acha a região útil: faixa vertical com tinta (o documento ocupa só parte da página) e corta bordas pretas laterais. */
export function regiaoUtil(px: Uint8Array, w: number, h: number): { x0: number; x1: number; y0: number; y1: number } {
  const colEscura = (x: number) => {
    let n = 0;
    for (let y = 0; y < h; y++) if (px[y * w + x] < 80) n++;
    return n / h;
  };
  let x0 = 0;
  while (x0 < w * 0.15 && colEscura(x0) > 0.5) x0++;
  let x1 = w - 1;
  while (x1 > w * 0.85 && colEscura(x1) > 0.5) x1--;
  const linhaTinta = (y: number) => {
    let n = 0;
    for (let x = x0; x <= x1; x++) if (px[y * w + x] < 150) n++;
    return n / (x1 - x0 + 1);
  };
  const tem = (y: number) => linhaTinta(y) > 0.004;
  // primeira e última linhas com tinta, ignorando sujeira isolada (exige 3 linhas seguidas)
  let y0 = 0;
  while (y0 < h - 3 && !(tem(y0) && tem(y0 + 1) && tem(y0 + 2))) y0++;
  let y1 = h - 1;
  while (y1 > y0 + 3 && !(tem(y1) && tem(y1 - 1) && tem(y1 - 2))) y1--;
  if (y1 - y0 < h * 0.2) {
    y0 = 0;
    y1 = Math.round(h * 0.6);
  }
  return { x0, x1, y0, y1 };
}

export async function preparar(caminho: string): Promise<ImagemPreparada> {
  const base = sharp(caminho, { failOn: 'none', limitInputPixels: 200_000_000 }).rotate();
  const { data: orig, info: io } = await base.clone().grayscale().raw().toBuffer({ resolveWithObject: true });
  const W = io.width;
  const H = io.height;
  const escala = Math.min(1, LARG_ANALISE / W);
  const { data: an, info: ia } = await sharp(orig, { raw: { width: W, height: H, channels: 1 } })
    .resize({ width: Math.round(W * escala) })
    .extractChannel(0)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const r = regiaoUtil(an, ia.width, ia.height);
  const margemY = Math.round(ia.height * 0.02);
  const cy0 = Math.max(0, r.y0 - margemY);
  const cy1 = Math.min(ia.height - 1, r.y1 + margemY);
  const rec = {
    left: Math.floor(r.x0 / escala),
    top: Math.floor(cy0 / escala),
    width: Math.min(W - Math.floor(r.x0 / escala), Math.ceil((r.x1 - r.x0 + 1) / escala)),
    height: Math.min(H - Math.floor(cy0 / escala), Math.ceil((cy1 - cy0 + 1) / escala)),
  };
  // inclinação estimada na região recortada (em baixa resolução)
  const sub = await sharp(an, { raw: { width: ia.width, height: ia.height, channels: 1 } })
    .extract({ left: r.x0, top: cy0, width: r.x1 - r.x0 + 1, height: cy1 - cy0 + 1 })
    .extractChannel(0)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const angulo = estimarInclinacao(sub.data, sub.info.width, sub.info.height);
  // ~300 dpi: página A4 de 1656 px de largura (~200 dpi) → ampliar ~1,5x
  const alvoLarg = Math.max(1200, Math.min(2600, Math.round(rec.width * 1.5)));
  let img = sharp(orig, { raw: { width: W, height: H, channels: 1 } }).extract(rec);
  if (Math.abs(angulo) >= 0.25) img = img.rotate(-angulo, { background: { r: 255, g: 255, b: 255 } });
  const { data: px, info } = await img
    .resize({ width: alvoLarg, kernel: 'lanczos3' })
    .normalise({ lower: 1, upper: 99 })
    .median(3)
    .extractChannel(0)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const limpo = removerLinhas(px, info.width, info.height);
  const normal = await sharp(limpo, { raw: { width: info.width, height: info.height, channels: 1 } }).png({ compressionLevel: 1 }).toBuffer();
  return { normal, largura: info.width, altura: info.height, angulo };
}

/** Segunda variante: equalização local (CLAHE) + binarização. */
export async function binarizar(png: Buffer): Promise<Buffer> {
  return sharp(png).clahe({ width: 96, height: 96, maxSlope: 3 }).threshold(150).png({ compressionLevel: 1 }).toBuffer();
}

export async function girar180(png: Buffer): Promise<Buffer> {
  return sharp(png).rotate(180).png({ compressionLevel: 1 }).toBuffer();
}

/** Recorte de uma região (para OCR só de dígitos), ampliado 2x. */
export async function recortar(png: Buffer, r: Regiao, largTotal: number, altTotal: number): Promise<Buffer> {
  const left = Math.max(0, Math.floor(r.left));
  const top = Math.max(0, Math.floor(r.top));
  const width = Math.max(1, Math.min(largTotal - left, Math.ceil(r.width)));
  const height = Math.max(1, Math.min(altTotal - top, Math.ceil(r.height)));
  return sharp(png).extract({ left, top, width, height }).resize({ width: width * 2 }).extend({ top: 20, bottom: 20, left: 20, right: 20, background: '#ffffff' }).png().toBuffer();
}

/** Imagem para o Claude: região útil, lado maior ≈ 1600 px, JPEG ~85. */
export async function imagemParaClaude(caminho: string): Promise<Buffer> {
  const base = sharp(caminho, { failOn: 'none', limitInputPixels: 200_000_000 }).rotate();
  const { data, info } = await base.clone().grayscale().resize({ width: LARG_ANALISE }).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
  const r = regiaoUtil(data, info.width, info.height);
  const meta = await base.clone().toBuffer({ resolveWithObject: true });
  const W = meta.info.width;
  const H = meta.info.height;
  const e = W / info.width;
  const m = Math.round(info.height * 0.02);
  const left = Math.floor(r.x0 * e);
  const top = Math.floor(Math.max(0, r.y0 - m) * e);
  const rec = {
    left,
    top,
    width: Math.min(W - left, Math.ceil((r.x1 - r.x0 + 1) * e)),
    height: Math.min(H - top, Math.ceil((Math.min(info.height - 1, r.y1 + m) - Math.max(0, r.y0 - m) + 1) * e)),
  };
  return sharp(meta.data)
    .extract(rec)
    .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer();
}

export async function miniatura(caminho: string, tamanho: number): Promise<string> {
  const b = await sharp(caminho, { failOn: 'none' }).rotate().resize({ width: tamanho, height: tamanho, fit: 'inside' }).jpeg({ quality: 75 }).toBuffer();
  return `data:image/jpeg;base64,${b.toString('base64')}`;
}

/** Imagem original em qualidade total para o visualizador (JPEG/PNG/WEBP sem recompressão; TIFF/BMP → PNG sem perdas). */
export async function imagemOriginal(caminho: string): Promise<{ url: string; largura: number; altura: number }> {
  const meta = await sharp(caminho, { failOn: 'none' }).metadata();
  const orientado = (meta.orientation ?? 1) >= 5;
  const largura = (orientado ? meta.height : meta.width) ?? 0;
  const altura = (orientado ? meta.width : meta.height) ?? 0;
  const diretos: Record<string, string> = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
  const mime = diretos[meta.format ?? ''];
  if (mime) {
    const b = await fs.promises.readFile(caminho);
    return { url: `data:${mime};base64,${b.toString('base64')}`, largura, altura };
  }
  const b = await sharp(caminho, { failOn: 'none' }).rotate().png({ compressionLevel: 3 }).toBuffer();
  return { url: `data:image/png;base64,${b.toString('base64')}`, largura, altura };
}
