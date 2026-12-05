import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, session, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { Config, Conclusao, EstadoAtualizacao } from '../shared/ipc';
import { Atualizador } from './atualizacao';
import { configTela, obterChaveApi, obterConfig, salvarConfig } from './config';
import { analisar } from './entrada';
import { imagemOriginal, miniatura } from './preproc';
import { Processador } from './processador';

// Em modo portable, a pasta de dados fica em %APPDATA%\Renomeador de NFs (padrão do Electron).
app.setName('Renomeador de NFs');

const dirTemp = () => path.join(app.getPath('temp'), 'RenomeadorNFs');
const tessdata = () => (app.isPackaged ? path.join(process.resourcesPath, 'tessdata') : path.join(app.getAppPath(), 'resources', 'tessdata'));

let janela: BrowserWindow | null = null;
let ultimaConclusao: Conclusao | null = null;
const atualizador = new Atualizador((e: EstadoAtualizacao) => janela?.webContents.send('atualizacao', e));

function limparTemporarios(manter: string | null) {
  try {
    for (const d of fs.readdirSync(dirTemp())) {
      const p = path.join(dirTemp(), d);
      if (manter && path.resolve(p) === path.resolve(manter)) continue;
      fs.rmSync(p, { recursive: true, force: true });
    }
  } catch {
    /* pasta ainda não existe */
  }
}

function criarProcessador(override?: Partial<Config>) {
  return new Processador({
    tessdata: tessdata(),
    dirDados: app.getPath('userData'),
    dirTemp: dirTemp(),
    config: () => ({ ...obterConfig(), ...override }),
    chaveApi: () => (override?.usarClaude === false ? null : obterChaveApi()),
    emitir: (p) => janela?.webContents.send('progresso', p),
  });
}

/** Modo linha de comando (usado em testes automatizados): --processar <entradas...> --saida <pasta> */
async function modoCli(args: string[]) {
  const i = args.indexOf('--processar');
  const j = args.indexOf('--saida');
  const entradas = args.slice(i + 1, j > i ? j : undefined).filter((a) => !a.startsWith('--'));
  const saida = j >= 0 ? args[j + 1] : process.cwd();
  const proc = criarProcessador({ destino: saida, usarClaude: args.includes('--com-claude') });
  try {
    const c = await proc.executar(entradas);
    process.stdout.write(`${JSON.stringify({ zip: c.zipPath, avisos: c.avisos, linhas: c.linhas.map((l) => ({ original: l.arquivoOriginal, novo: l.novoNome, ...l.resultado })) }, null, 1)}\n`);
    limparTemporarios(null);
    app.exit(0);
  } catch (e) {
    process.stderr.write(`ERRO: ${(e as Error).message}\n`);
    app.exit(1);
  }
}

function criarJanela() {
  janela = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: 'Renomeador de NFs',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#14181f' : '#f4f6f9',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  janela.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  janela.webContents.on('will-navigate', (e) => e.preventDefault());
  janela.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

function registrarIpc(proc: Processador) {
  ipcMain.handle('selecionar', async (_e, tipo: 'zips' | 'imagens' | 'pasta') => {
    const r = await dialog.showOpenDialog(janela!, {
      title: tipo === 'zips' ? 'Adicionar zips' : tipo === 'imagens' ? 'Adicionar imagens' : 'Adicionar pasta',
      properties: tipo === 'pasta' ? ['openDirectory', 'multiSelections'] : ['openFile', 'multiSelections'],
      filters:
        tipo === 'zips'
          ? [{ name: 'Arquivos zip', extensions: ['zip'] }]
          : tipo === 'imagens'
            ? [{ name: 'Imagens', extensions: ['jpg', 'jpeg', 'png', 'tif', 'tiff', 'bmp', 'webp'] }]
            : undefined,
    });
    return r.canceled ? [] : r.filePaths;
  });
  ipcMain.handle('analisar', (_e, caminhos: string[]) => analisar(caminhos));
  ipcMain.handle('processar', async (_e, caminhos: string[] | null) => {
    if (proc.rodando) throw new Error('Já existe um processamento em andamento.');
    proc
      .executar(caminhos)
      .then((c) => {
        ultimaConclusao = c;
        janela?.webContents.send('concluido', c);
      })
      .catch(() => {
        /* o erro já foi emitido como progresso */
      });
  });
  ipcMain.handle('retomar', () => {
    if (proc.rodando) throw new Error('Já existe um processamento em andamento.');
    proc.executar(null).then(
      (c) => janela?.webContents.send('concluido', (ultimaConclusao = c)),
      () => undefined,
    );
  });
  ipcMain.handle('verificarRetomada', () => proc.infoRetomada());
  ipcMain.handle('descartarRetomada', () => {
    proc.apagarCheckpoint();
    limparTemporarios(null);
  });
  ipcMain.handle('cancelar', () => proc.cancelar());
  ipcMain.handle('obterConfig', () => configTela());
  ipcMain.handle('salvarConfig', (_e, c: Config, chave?: string | null) => salvarConfig(c, chave));
  ipcMain.handle('miniatura', async (_e, id: number, tamanho: number) => {
    const p = proc.caminhoDe(id);
    if (!p) return null;
    try {
      return await miniatura(p, Math.min(2000, Math.max(64, tamanho)));
    } catch {
      return null;
    }
  });
  ipcMain.handle('imagemOriginal', async (_e, id: number) => {
    const p = proc.caminhoDe(id);
    if (!p) return null;
    try {
      return await imagemOriginal(p);
    } catch {
      return null;
    }
  });
  ipcMain.handle('verificarAtualizacao', (_e, manual: boolean) => {
    const atual = atualizador.atual();
    // Verificação automática: só com a opção ligada; o aviso "atualizado" aparece uma vez.
    if (!manual && (atual.estado === 'atualizado' || !obterConfig().verificarAtualizacoes)) return atual;
    return atualizador.verificar(!!manual);
  });
  ipcMain.handle('baixarAtualizacao', () => atualizador.baixar());
  ipcMain.handle('instalarAtualizacao', () => {
    if (proc.rodando) throw new Error('Aguarde o fim do processamento antes de instalar a atualização.');
    return atualizador.instalar(() => {
      if (!proc.lerCheckpoint()) limparTemporarios(null);
    });
  });
  ipcMain.handle('aplicarEdicoes', async (_e, edicoes: { id: number; numero: string }[]) => {
    if (proc.rodando) throw new Error('Aguarde o fim do processamento.');
    return (ultimaConclusao = await proc.aplicarEdicoes(edicoes));
  });
  ipcMain.handle('abrirPasta', (_e, p: string) => {
    if (p && fs.existsSync(p)) shell.showItemInFolder(p);
  });
  ipcMain.handle('salvarComo', async (_e, p: string) => {
    if (!p || !fs.existsSync(p)) return null;
    const r = await dialog.showSaveDialog(janela!, { defaultPath: p, filters: [{ name: 'Zip', extensions: ['zip'] }] });
    if (r.canceled || !r.filePath) return null;
    if (path.resolve(r.filePath) !== path.resolve(p)) fs.copyFileSync(p, r.filePath);
    return r.filePath;
  });
}

const args = process.argv.slice(1);
if (args.includes('--ocr-texto')) {
  // Diagnóstico: imprime o texto do OCR de uma imagem.
  app.whenReady().then(async () => {
    const { MotorOCR } = await import('./ocr');
    const { preparar } = await import('./preproc');
    const m = new MotorOCR(tessdata());
    await m.iniciar(1);
    const p = await preparar(args[args.indexOf('--ocr-texto') + 1]);
    process.stdout.write(`angulo=${p.angulo}\n${(await m.reconhecer(p.normal)).texto}\n`);
    await m.encerrar();
    app.exit(0);
  });
} else if (args.includes('--processar')) {
  app.whenReady().then(() => modoCli(args));
} else {
  if (!app.requestSingleInstanceLock()) app.quit();
  app.on('second-instance', () => {
    if (janela) {
      if (janela.isMinimized()) janela.restore();
      janela.focus();
    }
  });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    // Sem conteúdo remoto: bloqueia qualquer requisição de rede vinda da janela.
    session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(file|devtools|data):/i.test(d.url) }));
    session.defaultSession.setPermissionRequestHandler((_w, _p, cb) => cb(false));
    atualizador.posInicializacao();
    const proc = criarProcessador();
    const cp = proc.lerCheckpoint();
    limparTemporarios(cp?.dirLote ?? null);
    registrarIpc(proc);
    criarJanela();
    app.on('before-quit', () => {
      if (!proc.lerCheckpoint()) limparTemporarios(null);
    });
  });
  app.on('window-all-closed', () => app.quit());
}
