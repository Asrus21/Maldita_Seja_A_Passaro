import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Config, ConfigTela } from '../shared/ipc';
import { infoProvedor, PROVEDORES, type ProvedorIA } from '../shared/provedores';

interface Armazenado extends Config {
  /** Legado (≤1.0): chave da Anthropic. */
  chaveCriptografada?: string;
  chaves?: Partial<Record<ProvedorIA, string>>;
  modelos?: Partial<Record<ProvedorIA, string>>;
}

const IDS = PROVEDORES.map((p) => p.id);

function arquivo(): string {
  return path.join(app.getPath('userData'), 'config.json');
}

export function padrao(): Config {
  return {
    usarClaude: true,
    provedor: 'anthropic',
    modelo: infoProvedor('anthropic').modeloPadrao,
    urlPersonalizada: '',
    limiteClaude: 200,
    concorrenciaClaude: 3,
    enviarMediaClaude: true,
    workersOCR: Math.max(1, Math.min(4, os.cpus().length - 1)),
    destino: app.getPath('downloads'),
    incluirRevisar: false,
    zipPorEntrada: false,
    gerarCsv: true,
    verificarAtualizacoes: true,
  };
}

function ler(): Armazenado {
  let a: Armazenado;
  try {
    a = { ...padrao(), ...(JSON.parse(fs.readFileSync(arquivo(), 'utf8')) as Partial<Armazenado>) };
  } catch {
    a = padrao();
  }
  a.chaves = { ...(a.chaves ?? {}) };
  a.modelos = { ...(a.modelos ?? {}) };
  // Migração da 1.0: chave única da Anthropic.
  if (a.chaveCriptografada && !a.chaves.anthropic) a.chaves.anthropic = a.chaveCriptografada;
  delete a.chaveCriptografada;
  if (!IDS.includes(a.provedor)) a.provedor = 'anthropic';
  if (!a.modelos[a.provedor] && a.modelo) a.modelos[a.provedor] = a.modelo;
  return a;
}

function gravar(a: Armazenado): void {
  fs.mkdirSync(path.dirname(arquivo()), { recursive: true });
  fs.writeFileSync(arquivo(), JSON.stringify(a, null, 2), 'utf8');
}

const textoLimpo = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, max);

function sanear(c: Partial<Config>): Config {
  const p = padrao();
  const num = (v: unknown, min: number, max: number, d: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
  };
  const provedor = IDS.includes(c.provedor as ProvedorIA) ? (c.provedor as ProvedorIA) : p.provedor;
  const url = textoLimpo(c.urlPersonalizada, 300);
  return {
    usarClaude: c.usarClaude ?? p.usarClaude,
    provedor,
    modelo: textoLimpo(c.modelo, 120) || infoProvedor(provedor).modeloPadrao,
    urlPersonalizada: /^https?:\/\/[^\s]+$/i.test(url) ? url : '',
    limiteClaude: num(c.limiteClaude, 0, 5000, p.limiteClaude),
    concorrenciaClaude: num(c.concorrenciaClaude, 1, 8, p.concorrenciaClaude),
    enviarMediaClaude: c.enviarMediaClaude ?? p.enviarMediaClaude,
    workersOCR: num(c.workersOCR, 1, 16, p.workersOCR),
    destino: c.destino && fs.existsSync(c.destino) ? c.destino : p.destino,
    incluirRevisar: c.incluirRevisar ?? p.incluirRevisar,
    zipPorEntrada: c.zipPorEntrada ?? p.zipPorEntrada,
    gerarCsv: c.gerarCsv ?? p.gerarCsv,
    verificarAtualizacoes: c.verificarAtualizacoes ?? p.verificarAtualizacoes,
  };
}

function comModeloDoProvedor(a: Armazenado): Config {
  return sanear({ ...a, modelo: a.modelos?.[a.provedor] ?? '' });
}

export function obterConfig(): Config {
  return comModeloDoProvedor(ler());
}

export function configTela(): ConfigTela {
  const a = ler();
  const cfg = comModeloDoProvedor(a);
  const chavesSalvas = IDS.filter((id) => !!a.chaves?.[id]);
  return {
    ...cfg,
    temChave: chavesSalvas.includes(cfg.provedor),
    chavesSalvas,
    modelos: { ...a.modelos },
    versao: app.getVersion(),
    criptografiaDisponivel: safeStorage.isEncryptionAvailable(),
    pastaConfig: path.dirname(arquivo()),
  };
}

/** chave (do provedor escolhido em c): string = nova; '' ou null = remover; undefined = manter. */
export function salvarConfig(c: Config, chave?: string | null): ConfigTela {
  const atual = ler();
  const cfg = sanear(c);
  const novo: Armazenado = { ...cfg, chaves: { ...atual.chaves }, modelos: { ...atual.modelos, [cfg.provedor]: cfg.modelo } };
  if (chave !== undefined) {
    const k = (chave ?? '').trim();
    if (!k) delete novo.chaves![cfg.provedor];
    else {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Criptografia do sistema indisponível: a chave não pode ser guardada com segurança.');
      novo.chaves![cfg.provedor] = safeStorage.encryptString(k).toString('base64');
    }
  }
  gravar(novo);
  return configTela();
}

/** Lê a chave descriptografada do provedor (somente no processo principal; nunca registrar em log). */
export function obterChaveApi(provedor?: ProvedorIA): string | null {
  const a = ler();
  const enc = a.chaves?.[provedor ?? a.provedor];
  if (!enc) return null;
  try {
    return safeStorage.decryptString(Buffer.from(enc, 'base64'));
  } catch {
    return null;
  }
}
