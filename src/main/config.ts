import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Config, ConfigTela, ModeloClaude } from '../shared/ipc';

interface Armazenado extends Config {
  chaveCriptografada?: string;
}

const MODELOS: ModeloClaude[] = ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5'];

function arquivo(): string {
  return path.join(app.getPath('userData'), 'config.json');
}

export function padrao(): Config {
  return {
    usarClaude: true,
    modelo: 'claude-sonnet-5-5',
    limiteClaude: 200,
    concorrenciaClaude: 3,
    enviarMediaClaude: true,
    workersOCR: Math.max(1, Math.min(4, os.cpus().length - 1)),
    destino: app.getPath('downloads'),
    incluirRevisar: false,
    zipPorEntrada: false,
    gerarCsv: true,
  };
}

function ler(): Armazenado {
  try {
    const bruto = JSON.parse(fs.readFileSync(arquivo(), 'utf8')) as Partial<Armazenado>;
    return { ...padrao(), ...bruto };
  } catch {
    return padrao();
  }
}

function gravar(a: Armazenado): void {
  fs.mkdirSync(path.dirname(arquivo()), { recursive: true });
  fs.writeFileSync(arquivo(), JSON.stringify(a, null, 2), 'utf8');
}

function sanear(c: Partial<Config>): Config {
  const p = padrao();
  const num = (v: unknown, min: number, max: number, d: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
  };
  return {
    usarClaude: c.usarClaude ?? p.usarClaude,
    modelo: MODELOS.includes(c.modelo as ModeloClaude) ? (c.modelo as ModeloClaude) : p.modelo,
    limiteClaude: num(c.limiteClaude, 0, 5000, p.limiteClaude),
    concorrenciaClaude: num(c.concorrenciaClaude, 1, 8, p.concorrenciaClaude),
    enviarMediaClaude: c.enviarMediaClaude ?? p.enviarMediaClaude,
    workersOCR: num(c.workersOCR, 1, 16, p.workersOCR),
    destino: c.destino && fs.existsSync(c.destino) ? c.destino : p.destino,
    incluirRevisar: c.incluirRevisar ?? p.incluirRevisar,
    zipPorEntrada: c.zipPorEntrada ?? p.zipPorEntrada,
    gerarCsv: c.gerarCsv ?? p.gerarCsv,
  };
}

export function obterConfig(): Config {
  return sanear(ler());
}

export function configTela(): ConfigTela {
  const a = ler();
  return {
    ...sanear(a),
    temChave: !!a.chaveCriptografada,
    criptografiaDisponivel: safeStorage.isEncryptionAvailable(),
    pastaConfig: path.dirname(arquivo()),
  };
}

/** chave: string = nova chave; '' ou null = remover; undefined = manter. */
export function salvarConfig(c: Config, chave?: string | null): ConfigTela {
  const atual = ler();
  const novo: Armazenado = { ...sanear(c), chaveCriptografada: atual.chaveCriptografada };
  if (chave !== undefined) {
    const k = (chave ?? '').trim();
    if (!k) delete novo.chaveCriptografada;
    else {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Criptografia do sistema indisponível: a chave não pode ser guardada com segurança.');
      novo.chaveCriptografada = safeStorage.encryptString(k).toString('base64');
    }
  }
  gravar(novo);
  return configTela();
}

/** Lê a chave descriptografada (somente no processo principal; nunca registrar em log). */
export function obterChaveApi(): string | null {
  const a = ler();
  if (!a.chaveCriptografada) return null;
  try {
    return safeStorage.decryptString(Buffer.from(a.chaveCriptografada, 'base64'));
  } catch {
    return null;
  }
}
