import { app, session, shell } from 'electron';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { EstadoAtualizacao } from '../shared/ipc';
import { compararVersoes, escolherAsset, type AssetRelease } from './versao';

const REPO = 'Asrus21/Maldita_Seja_A_Passaro';
const API = `https://api.github.com/repos/${REPO}/releases/latest`;
const HOSTS_PERMITIDOS = /^https:\/\/(api\.github\.com|github\.com|objects\.githubusercontent\.com|release-assets\.githubusercontent\.com)\//i;

interface Disponivel {
  versao: string;
  asset: AssetRelease;
}

/** Procura, baixa e instala novas versões publicadas nas Releases do GitHub. */
export class Atualizador {
  private estado: EstadoAtualizacao = { estado: 'nenhuma' };
  private disponivel: Disponivel | null = null;
  private baixado: string | null = null;
  private abort: AbortController | null = null;

  constructor(private readonly emitir: (e: EstadoAtualizacao) => void) {}

  private get dir() {
    return path.join(app.getPath('userData'), 'atualizacao');
  }
  private get marcador() {
    return path.join(this.dir, 'instalada.json');
  }

  /** Sessão separada: a sessão da janela bloqueia toda rede. */
  private get ses() {
    return session.fromPartition('atualizacao');
  }

  private mudar(e: EstadoAtualizacao) {
    this.estado = e;
    this.emitir(e);
  }

  atual(): EstadoAtualizacao {
    return this.estado;
  }

  /** Na inicialização: avisa se acabou de instalar e limpa sobras da versão anterior. */
  posInicializacao(): EstadoAtualizacao | null {
    let aviso: EstadoAtualizacao | null = null;
    try {
      const m = JSON.parse(fs.readFileSync(this.marcador, 'utf8')) as { versao: string };
      if (compararVersoes(app.getVersion(), m.versao) >= 0) aviso = { estado: 'atualizado', versao: app.getVersion() };
      fs.rmSync(this.marcador, { force: true });
    } catch {
      /* sem marcador */
    }
    const exe = process.env.PORTABLE_EXECUTABLE_FILE;
    const limpar = () => {
      if (exe) fs.rmSync(`${exe}.old`, { force: true });
      for (const f of fs.existsSync(this.dir) ? fs.readdirSync(this.dir) : []) if (/\.(exe|part)$/i.test(f)) fs.rmSync(path.join(this.dir, f), { force: true });
    };
    // A versão antiga pode ainda estar terminando: tenta de novo depois.
    for (const t of [3000, 15000, 60000]) setTimeout(() => { try { limpar(); } catch { /* ainda em uso */ } }, t);
    if (aviso) this.estado = aviso;
    return aviso;
  }

  async verificar(manual: boolean): Promise<EstadoAtualizacao> {
    if (this.estado.estado === 'baixando' || this.estado.estado === 'instalando') return this.estado;
    if (this.estado.estado === 'baixada') return this.estado;
    this.mudar({ estado: 'verificando' });
    try {
      const r = await this.ses.fetch(API, {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'RenomeadorNFs-atualizador' },
        signal: AbortSignal.timeout(20_000),
      });
      if (!r.ok) throw new Error(r.status === 404 ? 'Nenhuma versão publicada ainda.' : `GitHub respondeu ${r.status}.`);
      const rel = (await r.json()) as { tag_name: string; body?: string; html_url: string; draft?: boolean; prerelease?: boolean; assets: AssetRelease[] };
      const versao = rel.tag_name.replace(/^v/i, '');
      const asset = escolherAsset(rel.assets ?? []);
      if (rel.draft || rel.prerelease || compararVersoes(versao, app.getVersion()) <= 0 || !asset) {
        this.disponivel = null;
        this.mudar({ estado: 'nenhuma' });
        return this.estado;
      }
      this.disponivel = { versao, asset };
      this.mudar({ estado: 'disponivel', versao, notas: (rel.body ?? '').slice(0, 2000), tamanho: asset.size, pagina: rel.html_url });
    } catch (e) {
      this.mudar(manual ? { estado: 'erro', mensagem: `Não foi possível verificar atualizações: ${(e as Error).message}` } : { estado: 'nenhuma' });
    }
    return this.estado;
  }

  async baixar(): Promise<void> {
    const d = this.disponivel;
    if (!d || this.estado.estado === 'baixando') return;
    if (!HOSTS_PERMITIDOS.test(d.asset.browser_download_url)) throw new Error('Endereço de download inesperado.');
    fs.mkdirSync(this.dir, { recursive: true });
    const destino = path.join(this.dir, `RenomeadorNFs-${d.versao.replace(/[^\w.-]/g, '')}.exe`);
    const parcial = `${destino}.part`;
    this.abort = new AbortController();
    this.mudar({ estado: 'baixando', versao: d.versao, baixado: 0, total: d.asset.size });
    try {
      const r = await this.ses.fetch(d.asset.browser_download_url, {
        headers: { 'user-agent': 'RenomeadorNFs-atualizador', accept: 'application/octet-stream' },
        signal: this.abort.signal,
      });
      if (!r.ok || !r.body) throw new Error(`download falhou (${r.status})`);
      const hash = crypto.createHash('sha256');
      const arq = fs.createWriteStream(parcial);
      let baixado = 0;
      let ultimo = 0;
      const leitor = r.body.getReader();
      try {
        for (;;) {
          const { done, value } = await leitor.read();
          if (done) break;
          hash.update(value);
          baixado += value.length;
          if (!arq.write(value)) await new Promise((ok) => arq.once('drain', ok));
          if (Date.now() - ultimo > 200) {
            ultimo = Date.now();
            this.mudar({ estado: 'baixando', versao: d.versao, baixado, total: d.asset.size });
          }
        }
      } finally {
        await new Promise<void>((ok, erro) => arq.end((e?: Error | null) => (e ? erro(e) : ok())));
      }
      if (d.asset.size && baixado !== d.asset.size) throw new Error('arquivo incompleto');
      const esperado = /^sha256:([0-9a-f]{64})$/i.exec(d.asset.digest ?? '')?.[1];
      if (esperado && hash.digest('hex') !== esperado.toLowerCase()) throw new Error('arquivo corrompido (hash não confere)');
      const cab = Buffer.alloc(2);
      const fd = fs.openSync(parcial, 'r');
      fs.readSync(fd, cab, 0, 2, 0);
      fs.closeSync(fd);
      if (cab.toString('latin1') !== 'MZ') throw new Error('o arquivo baixado não é um executável do Windows');
      fs.renameSync(parcial, destino);
      this.baixado = destino;
      this.mudar({ estado: 'baixada', versao: d.versao, podeInstalar: this.podeSubstituir() });
    } catch (e) {
      fs.rmSync(parcial, { force: true });
      this.mudar({ estado: 'erro', mensagem: this.abort?.signal.aborted ? 'Download cancelado.' : `Falha ao baixar a atualização: ${(e as Error).message}` });
    } finally {
      this.abort = null;
    }
  }

  private podeSubstituir(): boolean {
    return process.platform === 'win32' && !!process.env.PORTABLE_EXECUTABLE_FILE && fs.existsSync(process.env.PORTABLE_EXECUTABLE_FILE);
  }

  /** Troca o .exe em uso pelo novo e reabre o app; sem .exe portátil, entrega o arquivo em Downloads. */
  async instalar(antesDeSair: () => void): Promise<void> {
    const novo = this.baixado;
    const d = this.disponivel;
    if (!novo || !d || !fs.existsSync(novo)) throw new Error('Baixe a atualização primeiro.');
    if (!this.podeSubstituir()) {
      const alvo = path.join(app.getPath('downloads'), `RenomeadorNFs-portable-${d.versao}.exe`);
      fs.copyFileSync(novo, alvo);
      shell.showItemInFolder(alvo);
      this.mudar({ estado: 'erro', mensagem: `Não foi possível substituir o app automaticamente. A nova versão foi salva em ${alvo} — feche este app e abra o novo arquivo.` });
      return;
    }
    const exe = process.env.PORTABLE_EXECUTABLE_FILE!;
    const antigo = `${exe}.old`;
    this.mudar({ estado: 'instalando', versao: d.versao });
    fs.rmSync(antigo, { force: true });
    // No Windows dá para renomear um .exe em execução, mas não sobrescrevê-lo.
    fs.renameSync(exe, antigo);
    try {
      fs.copyFileSync(novo, exe);
    } catch (e) {
      fs.renameSync(antigo, exe);
      this.mudar({ estado: 'erro', mensagem: `Falha ao instalar: ${(e as Error).message}` });
      return;
    }
    fs.writeFileSync(this.marcador, JSON.stringify({ versao: d.versao, de: app.getVersion() }), 'utf8');
    antesDeSair();
    // Reabre o novo .exe depois que esta instância terminar (evita a trava de instância única).
    const filho = spawn('cmd.exe', ['/d', '/s', '/c', `"ping -n 4 127.0.0.1 >nul & start "" "${exe}""`], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
    filho.unref();
    app.quit();
  }
}
