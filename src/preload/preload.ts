import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { Api, Conclusao, EstadoAtualizacao, Progresso } from '../shared/ipc';

const api: Api = {
  selecionar: (tipo) => ipcRenderer.invoke('selecionar', tipo),
  caminhoDoArquivo: (f) => webUtils.getPathForFile(f),
  analisar: (c) => ipcRenderer.invoke('analisar', c),
  processar: (c) => ipcRenderer.invoke('processar', c),
  cancelar: () => ipcRenderer.invoke('cancelar'),
  obterConfig: () => ipcRenderer.invoke('obterConfig'),
  salvarConfig: (c, chave) => ipcRenderer.invoke('salvarConfig', c, chave),
  miniatura: (id, t) => ipcRenderer.invoke('miniatura', id, t),
  imagemOriginal: (id) => ipcRenderer.invoke('imagemOriginal', id),
  verificarAtualizacao: (manual) => ipcRenderer.invoke('verificarAtualizacao', manual),
  baixarAtualizacao: () => ipcRenderer.invoke('baixarAtualizacao'),
  instalarAtualizacao: () => ipcRenderer.invoke('instalarAtualizacao'),
  aoAtualizacao: (cb) => {
    ipcRenderer.removeAllListeners('atualizacao');
    ipcRenderer.on('atualizacao', (_e, s: EstadoAtualizacao) => cb(s));
  },
  aplicarEdicoes: (e) => ipcRenderer.invoke('aplicarEdicoes', e),
  abrirPasta: (p) => ipcRenderer.invoke('abrirPasta', p),
  salvarComo: (p) => ipcRenderer.invoke('salvarComo', p),
  verificarRetomada: () => ipcRenderer.invoke('verificarRetomada'),
  retomar: () => ipcRenderer.invoke('retomar'),
  descartarRetomada: () => ipcRenderer.invoke('descartarRetomada'),
  aoProgresso: (cb) => {
    ipcRenderer.removeAllListeners('progresso');
    ipcRenderer.on('progresso', (_e, p: Progresso) => cb(p));
  },
  aoConcluir: (cb) => {
    ipcRenderer.removeAllListeners('concluido');
    ipcRenderer.on('concluido', (_e, c: Conclusao) => cb(c));
  },
};

contextBridge.exposeInMainWorld('api', api);
