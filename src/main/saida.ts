import fs from 'node:fs';
import path from 'node:path';
import archiver from 'archiver';
import ExcelJS from 'exceljs';
import { gerarNomes } from '../core/nomear';
import type { Config, ItemProcessado, Linha } from '../shared/ipc';

const COLUNAS = [
  'arquivo_original', 'novo_nome', 'numero_nf', 'serie', 'fonte', 'confianca', 'dv_valido',
  'chave_nfe', 'numero_canhoto', 'outras_notas', 'observacao', 'lote_origem',
] as const;

export function montarLinhas(itens: ItemProcessado[], cfg: Pick<Config, 'incluirRevisar'>): Linha[] {
  const ok = itens.filter((i) => i.resultado);
  const pastas = ok.map((i) => (cfg.incluirRevisar && i.resultado!.confianca === 'REVISAR' && !i.resultado!.numero ? '_revisar' : ''));
  const nomes = gerarNomes(ok.map((i, k) => ({ original: i.nomeOriginal, numero: i.resultado!.numero, pasta: pastas[k] })));
  return ok.map((i, k) => ({
    id: i.id,
    arquivoOriginal: i.nomeOriginal,
    origem: i.origem,
    novoNome: nomes[k],
    pasta: pastas[k],
    resultado: i.resultado!,
    enviadoClaude: i.enviadoClaude,
    status: i.status,
    erro: i.erro,
  }));
}

function valores(l: Linha): (string | boolean)[] {
  const r = l.resultado;
  return [
    l.arquivoOriginal,
    (l.pasta ? `${l.pasta}/` : '') + l.novoNome,
    r.numero ?? '',
    r.serie ?? '',
    r.fonte,
    r.confianca,
    r.dvValido ? 'sim' : 'não',
    r.chave ?? '',
    r.numeroCanhoto ?? '',
    r.outrasNotas.join(', '),
    [...r.observacoes, l.erro ? `erro: ${l.erro}` : ''].filter(Boolean).join('; '),
    l.origem,
  ];
}

export async function planilha(linhas: Linha[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('conferencia', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = COLUNAS.map((c) => ({ header: c, key: c, width: c === 'chave_nfe' ? 48 : c === 'observacao' ? 60 : 18 }));
  ws.getRow(1).font = { bold: true };
  for (const l of linhas) {
    const row = ws.addRow(valores(l));
    row.getCell(8).numFmt = '@';
    if (l.resultado.confianca === 'REVISAR') {
      row.eachCell({ includeEmpty: true }, (c) => {
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFE08A' } };
      });
    }
  }
  ws.autoFilter = { from: 'A1', to: `L${linhas.length + 1}` };
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export function csv(linhas: Linha[]): Buffer {
  const esc = (v: string | boolean) => {
    const s = String(v);
    return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  // chave como texto para o Excel não converter em notação científica
  const corpo = [COLUNAS.join(';'), ...linhas.map((l) => valores(l).map((v, i) => (i === 7 && v ? `="${v}"` : esc(v))).join(';'))].join('\r\n');
  return Buffer.concat([Buffer.from('﻿', 'utf8'), Buffer.from(corpo, 'utf8')]);
}

export function caminhoLivre(p: string): string {
  if (!fs.existsSync(p)) return p;
  const { dir, name, ext } = path.parse(p);
  for (let k = 2; ; k++) {
    const c = path.join(dir, `${name}_${k}${ext}`);
    if (!fs.existsSync(c)) return c;
  }
}

export function carimbo(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

async function escreverZip(destino: string, linhas: Linha[], caminhos: Map<number, string>, gerarCsv: boolean): Promise<void> {
  const tmp = `${destino}.parcial`;
  const out = fs.createWriteStream(tmp);
  const arq = archiver('zip', { zlib: { level: 1 } }); // imagens já são comprimidas
  const fim = new Promise<void>((res, rej) => {
    out.on('close', () => res());
    out.on('error', rej);
    arq.on('error', rej);
    arq.on('warning', (e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') rej(e); });
  });
  arq.pipe(out);
  for (const l of linhas) {
    const origem = caminhos.get(l.id);
    if (origem && fs.existsSync(origem)) arq.file(origem, { name: (l.pasta ? `${l.pasta}/` : '') + l.novoNome });
  }
  arq.append(await planilha(linhas), { name: 'conferencia.xlsx' });
  if (gerarCsv) arq.append(csv(linhas), { name: 'conferencia.csv' });
  await arq.finalize();
  await fim;
  fs.renameSync(tmp, destino);
}

/** Gera o zip final (e, opcionalmente, um zip por entrada). Os originais nunca são alterados. */
export async function gerarSaida(
  itens: ItemProcessado[],
  cfg: Config,
): Promise<{ zipPath: string; extras: string[]; linhas: Linha[] }> {
  const linhas = montarLinhas(itens, cfg);
  const caminhos = new Map(itens.map((i) => [i.id, i.caminho]));
  fs.mkdirSync(cfg.destino, { recursive: true });
  const ts = carimbo();
  const zipPath = caminhoLivre(path.join(cfg.destino, `NFs_renomeadas_${ts}.zip`));
  await escreverZip(zipPath, linhas, caminhos, cfg.gerarCsv);
  const extras: string[] = [];
  if (cfg.zipPorEntrada) {
    const grupos = new Map<string, ItemProcessado[]>();
    for (const i of itens) {
      if (!i.resultado) continue;
      const g = grupos.get(i.origem) ?? [];
      g.push(i);
      grupos.set(i.origem, g);
    }
    if (grupos.size > 1) {
      for (const [origem, g] of grupos) {
        const base = origem.replace(/\.zip$/i, '').replace(/[^\p{L}\p{N} ._-]/gu, '_');
        const p = caminhoLivre(path.join(cfg.destino, `${base}_renomeadas_${ts}.zip`));
        await escreverZip(p, montarLinhas(g, cfg), caminhos, cfg.gerarCsv);
        extras.push(p);
      }
    }
  }
  return { zipPath, extras, linhas };
}
