import path from 'node:path';
import os from 'node:os';
import { createScheduler, createWorker, OEM, PSM, type Scheduler, type Worker, type Page } from 'tesseract.js';
import type { Palavra } from '../core/tipos';

export interface ResultadoOCR {
  texto: string;
  palavras: Palavra[];
  linhas: { texto: string; x0: number; y0: number; x1: number; y1: number }[];
}

function extrair(p: Page): ResultadoOCR {
  const palavras: Palavra[] = [];
  const linhas: ResultadoOCR['linhas'] = [];
  for (const b of p.blocks ?? [])
    for (const par of b.paragraphs)
      for (const l of par.lines) {
        linhas.push({ texto: l.text, ...l.bbox });
        for (const w of l.words) palavras.push({ texto: w.text, ...w.bbox });
      }
  return { texto: p.text ?? '', palavras, linhas };
}

export class MotorOCR {
  private texto: Scheduler | null = null;
  private digitos: Scheduler | null = null;
  private workers: Worker[] = [];

  constructor(private readonly tessdata: string) {}

  async iniciar(n: number): Promise<void> {
    // No app empacotado o worker do Tesseract precisa ser carregado de app.asar.unpacked.
    const workerPath = require
      .resolve('tesseract.js/src/worker-script/node/index.js')
      .replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
    const opcoes = { workerPath, langPath: this.tessdata, cachePath: path.join(os.tmpdir(), 'renomeador-nfs-tess'), cacheMethod: 'none', gzip: true };
    this.texto = createScheduler();
    this.digitos = createScheduler();
    const criarTexto = async () => {
      const w = await createWorker(['por', 'eng'], OEM.LSTM_ONLY, opcoes);
      await w.setParameters({ preserve_interword_spaces: '1', user_defined_dpi: '300', tessedit_pageseg_mode: PSM.AUTO });
      this.workers.push(w);
      this.texto!.addWorker(w);
    };
    const criarDigitos = async () => {
      const w = await createWorker('eng', OEM.LSTM_ONLY, opcoes);
      await w.setParameters({ tessedit_char_whitelist: '0123456789 ', tessedit_pageseg_mode: PSM.SINGLE_LINE, user_defined_dpi: '300' });
      this.workers.push(w);
      this.digitos!.addWorker(w);
    };
    await Promise.all([...Array.from({ length: n }, criarTexto), ...Array.from({ length: Math.max(1, Math.ceil(n / 2)) }, criarDigitos)]);
  }

  async reconhecer(img: Buffer): Promise<ResultadoOCR> {
    if (!this.texto) throw new Error('OCR não iniciado');
    const r = await this.texto.addJob('recognize', img, {}, { text: true, blocks: true });
    return extrair(r.data);
  }

  async reconhecerDigitos(img: Buffer): Promise<string> {
    if (!this.digitos) throw new Error('OCR não iniciado');
    const r = await this.digitos.addJob('recognize', img, {}, { text: true });
    return r.data.text ?? '';
  }

  async encerrar(): Promise<void> {
    const t = this.texto;
    const d = this.digitos;
    this.texto = this.digitos = null;
    this.workers = [];
    await Promise.allSettled([t?.terminate(), d?.terminate()]);
  }
}
