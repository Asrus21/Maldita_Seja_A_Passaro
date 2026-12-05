import type { Api, Conclusao, Config, ConfigTela, EstadoAtualizacao, Linha, Progresso } from '../shared/ipc';
import { infoProvedor, PROVEDORES, type ProvedorIA } from '../shared/provedores';

declare global {
  interface Window { api: Api }
}
const api = window.api;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let entradas: string[] = [];
let conclusao: Conclusao | null = null;
const edicoes = new Map<number, string>();

const FONTES_IA = new Set<string>(PROVEDORES.map((p) => p.fonte));
const fmtUSD = (v: number) => `US$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const nomeArq = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const tipoDe = (p: string) => (/\.zip$/i.test(p) ? 'zip' : /\.(jpe?g|png|tiff?|bmp|webp)$/i.test(p) ? 'imagem' : 'pasta');

function tela(qual: 'entrada' | 'progresso' | 'revisao') {
  $('telaEntrada').classList.toggle('hidden', qual !== 'entrada');
  $('telaProgresso').classList.toggle('hidden', qual !== 'progresso');
  $('telaRevisao').classList.toggle('hidden', qual !== 'revisao');
}

// ---------- entrada ----------
async function adicionar(caminhos: string[]) {
  const novos = caminhos.filter((c) => c && !entradas.includes(c));
  if (!novos.length) return;
  entradas.push(...novos);
  await atualizarLote();
}

async function atualizarLote() {
  const ul = $('listaEntradas');
  ul.replaceChildren(
    ...entradas.map((p, i) => {
      const li = document.createElement('li');
      const t = document.createElement('span');
      t.className = 'tipo';
      t.textContent = tipoDe(p);
      const n = document.createElement('span');
      n.className = 'nome';
      n.textContent = p;
      n.title = p;
      const b = document.createElement('button');
      b.className = 'ghost';
      b.textContent = '✕';
      b.title = 'Remover';
      b.onclick = () => { entradas.splice(i, 1); atualizarLote(); };
      li.append(t, n, b);
      return li;
    }),
  );
  $<HTMLButtonElement>('btnLimpar').disabled = !entradas.length;
  const erros = $('errosEntrada');
  erros.classList.add('hidden');
  if (!entradas.length) {
    $('resumo').textContent = 'Nenhum arquivo adicionado.';
    $<HTMLButtonElement>('btnProcessar').disabled = true;
    return;
  }
  $('resumo').textContent = 'Contando imagens…';
  $<HTMLButtonElement>('btnProcessar').disabled = true;
  const r = await api.analisar(entradas);
  const partes = [`${r.zips} zip(s)`, `${r.imagensSoltas} imagem(ns) solta(s)`];
  if (r.pastas) partes.push(`${r.pastas} pasta(s)`);
  $('resumo').textContent = `${partes.join(' · ')} — total: ${r.totalImagens} imagem(ns)${r.ignorados ? ` (${r.ignorados} arquivo(s) ignorado(s))` : ''}`;
  if (r.erros.length) {
    erros.textContent = r.erros.join('\n');
    erros.classList.remove('hidden');
  }
  $<HTMLButtonElement>('btnProcessar').disabled = r.totalImagens === 0;
}

const drop = $('drop');
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('sobre'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('sobre'); }));
drop.addEventListener('drop', (e) => {
  const fs = Array.from((e as DragEvent).dataTransfer?.files ?? []);
  adicionar(fs.map((f) => api.caminhoDoArquivo(f)));
});
// evita que soltar fora da área navegue para o arquivo
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => e.preventDefault());

$('addZips').onclick = async () => adicionar(await api.selecionar('zips'));
$('addImagens').onclick = async () => adicionar(await api.selecionar('imagens'));
$('addPasta').onclick = async () => adicionar(await api.selecionar('pasta'));
$('btnLimpar').onclick = () => { entradas = []; atualizarLote(); };
$('btnProcessar').onclick = async () => {
  iniciarProgresso();
  try {
    await api.processar(entradas);
  } catch (e) {
    alert((e as Error).message);
    tela('entrada');
  }
};

// ---------- progresso ----------
const FASES: Record<Progresso['fase'], string> = {
  preparando: 'Preparando…', extraindo: 'Extraindo arquivos…', ocr: 'Lendo imagens (OCR local)…', claude: 'Lendo casos difíceis com a IA…',
  gerando: 'Gerando zip e planilha…', concluido: 'Concluído', cancelado: 'Cancelado', erro: 'Erro',
};

function iniciarProgresso() {
  tela('progresso');
  $<HTMLButtonElement>('btnCancelar').disabled = false;
  $('barra').style.width = '0';
  $('progTxt').textContent = '';
  $('msgTxt').textContent = '';
}

api.aoProgresso((p) => {
  if ($('telaProgresso').classList.contains('hidden') && p.fase !== 'gerando') return;
  $('faseTxt').textContent = FASES[p.fase];
  const pct = p.total ? Math.round((p.concluidas / p.total) * 100) : 0;
  $('barra').style.width = `${pct}%`;
  $('progTxt').textContent = p.total ? `${p.concluidas} de ${p.total} imagens (${pct}%)` : '';
  $('cConcluidas').textContent = String(p.concluidas);
  $('cOcr').textContent = String(p.lidasOCR);
  $('cClaude').textContent = String(p.enviadasClaude);
  $('cRevisar').textContent = String(p.revisar);
  $('cCusto').textContent = fmtUSD(p.custoEstimado);
  $('msgTxt').textContent = p.mensagem ?? '';
  if (p.fase === 'erro') {
    alert(`Erro: ${p.mensagem ?? 'falha desconhecida'}`);
    tela('entrada');
  }
});

$('btnCancelar').onclick = async () => {
  if (!confirm('Cancelar o processamento? As imagens já lidas serão mantidas para revisão.')) return;
  $<HTMLButtonElement>('btnCancelar').disabled = true;
  await api.cancelar();
};

api.aoConcluir((c) => mostrarRevisao(c));

// ---------- revisão ----------
function mostrarRevisao(c: Conclusao) {
  conclusao = c;
  edicoes.clear();
  tela('revisao');
  const ls = c.linhas;
  const cont = (f: string) => ls.filter((l) => l.resultado.confianca === f).length;
  $('revTitulo').textContent = c.cancelado ? 'Processamento cancelado' : 'Concluído';
  $('revResumo').textContent =
    `${ls.length} imagens · ALTA ${cont('ALTA')} · MÉDIA ${cont('MEDIA')} · REVISAR ${cont('REVISAR')} · ` +
    `enviadas à IA: ${c.progresso.enviadasClaude}${c.progresso.custoEstimado ? ` (${fmtUSD(c.progresso.custoEstimado)})` : ''}`;
  $('revZip').textContent = c.zipPath ? `Zip gerado: ${c.zipPath}${c.extras.length ? `\n+ ${c.extras.length} zip(s) por entrada` : ''}` : 'Zip ainda não gerado.';
  $<HTMLButtonElement>('btnAbrir').disabled = !c.zipPath;
  $<HTMLButtonElement>('btnSalvarComo').disabled = !c.zipPath;
  const av = $('avisos');
  av.textContent = c.avisos.join('\n');
  av.classList.toggle('hidden', !c.avisos.length);
  renderTabela();
}

let observador: IntersectionObserver | null = null;

function renderTabela() {
  if (!conclusao) return;
  const filtro = (document.querySelector('input[name=filtro]:checked') as HTMLInputElement).value;
  observador?.disconnect();
  observador = new IntersectionObserver((ents) => {
    for (const e of ents) {
      if (!e.isIntersecting) continue;
      const img = e.target as HTMLImageElement;
      observador!.unobserve(img);
      api.miniatura(Number(img.dataset.id), 160).then((src) => { if (src) img.src = src; });
    }
  }, { root: document.querySelector('.tabela-wrap') });
  const linhas = conclusao.linhas.filter((l) => filtro === 'todos' || l.resultado.confianca === filtro);
  $('tbody').replaceChildren(...linhas.map(linhaTabela));
}

function linhaTabela(l: Linha): HTMLTableRowElement {
  const r = l.resultado;
  const tr = document.createElement('tr');
  tr.className = r.confianca;
  const td = (txt = '') => { const c = document.createElement('td'); c.textContent = txt; return c; };
  const tImg = td();
  const img = document.createElement('img');
  img.dataset.id = String(l.id);
  img.alt = l.arquivoOriginal;
  img.onclick = () => ampliar(l);
  tImg.append(img);
  observador!.observe(img);
  const tNum = td();
  const inp = document.createElement('input');
  inp.value = edicoes.get(l.id) ?? r.numero ?? '';
  inp.placeholder = 'nº da NF';
  inp.inputMode = 'numeric';
  if (edicoes.has(l.id)) inp.classList.add('alterado');
  inp.oninput = () => {
    inp.value = inp.value.replace(/\D/g, '').slice(0, 9);
    if (inp.value !== (r.numero ?? '')) { edicoes.set(l.id, inp.value); inp.classList.add('alterado'); }
    else { edicoes.delete(l.id); inp.classList.remove('alterado'); }
  };
  tNum.append(inp);
  const tConf = td();
  const selo = document.createElement('span');
  selo.className = `selo ${r.confianca}`;
  selo.textContent = r.confianca === 'MEDIA' ? 'MÉDIA' : r.confianca;
  tConf.append(selo);
  const obs = [...r.observacoes];
  if (r.outrasNotas.length) obs.push(`outras notas: ${r.outrasNotas.join(', ')}`);
  if (l.erro) obs.push(`erro: ${l.erro}`);
  const tObs = td(obs.join(' · '));
  tObs.className = 'obs';
  const tOrig = td(l.arquivoOriginal);
  tOrig.title = l.origem;
  tr.append(tImg, tOrig, tNum, td((l.pasta ? `${l.pasta}/` : '') + l.novoNome), td(l.enviadoClaude && !FONTES_IA.has(r.fonte) ? `${r.fonte} (+IA)` : r.fonte), tConf, tObs);
  return tr;
}

// ---------- visualizador com zoom (imagem original, qualidade total) ----------
const visor = { escala: 1, x: 0, y: 0, rot: 0, larg: 0, alt: 0, ajustado: true, carregando: 0 };
const vImg = () => $<HTMLImageElement>('imgGrande');
const vBox = () => $('imgVisor');
const ZOOM_MIN = 0.05;
const ZOOM_MAX = 16;

/** Dimensões da imagem já considerando a rotação. */
function dimsRot() {
  return visor.rot % 180 === 0 ? [visor.larg, visor.alt] : [visor.alt, visor.larg];
}
function aplicarVisor() {
  const img = vImg();
  const [w, h] = [visor.larg, visor.alt];
  // translate (posição) → rotate em torno do centro da imagem rotacionada → escala
  const [rw, rh] = dimsRot();
  img.style.width = `${w}px`;
  img.style.height = `${h}px`;
  img.style.transform =
    `translate(${visor.x}px, ${visor.y}px) scale(${visor.escala}) translate(${rw / 2}px, ${rh / 2}px) rotate(${visor.rot}deg) translate(${-w / 2}px, ${-h / 2}px)`;
  $('imgZoom').textContent = `${Math.round(visor.escala * 100)}%`;
  vBox().classList.toggle('pixelado', visor.escala >= 3);
}
function ajustar() {
  const b = vBox().getBoundingClientRect();
  const [rw, rh] = dimsRot();
  if (!rw || !rh) return;
  visor.escala = Math.min(b.width / rw, b.height / rh, 1);
  visor.x = (b.width - rw * visor.escala) / 2;
  visor.y = (b.height - rh * visor.escala) / 2;
  visor.ajustado = true;
  aplicarVisor();
}
function zoomEm(nova: number, cx?: number, cy?: number) {
  const b = vBox().getBoundingClientRect();
  const px = cx ?? b.width / 2;
  const py = cy ?? b.height / 2;
  nova = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, nova));
  // mantém fixo o ponto da imagem sob o cursor
  visor.x = px - ((px - visor.x) * nova) / visor.escala;
  visor.y = py - ((py - visor.y) * nova) / visor.escala;
  visor.escala = nova;
  visor.ajustado = false;
  aplicarVisor();
}
function alternarAjuste(cx?: number, cy?: number) {
  if (visor.ajustado || Math.abs(visor.escala - 1) > 0.01) {
    if (!visor.ajustado) return ajustar();
    return zoomEm(1, cx, cy);
  }
  ajustar();
}

async function ampliar(l: Linha) {
  const pedido = ++visor.carregando;
  $('imgTitulo').textContent = l.arquivoOriginal;
  $('imgTitulo').title = l.origem;
  $('imgDim').textContent = '';
  const img = vImg();
  img.removeAttribute('src');
  img.classList.add('hidden');
  $('imgCarregando').classList.remove('hidden');
  visor.rot = 0;
  $<HTMLDialogElement>('dlgImagem').showModal();
  const orig = await api.imagemOriginal(l.id);
  if (pedido !== visor.carregando) return;
  if (!orig) {
    $('imgCarregando').textContent = 'Não foi possível abrir a imagem.';
    return;
  }
  img.onload = () => {
    if (pedido !== visor.carregando) return;
    visor.larg = img.naturalWidth || orig.largura;
    visor.alt = img.naturalHeight || orig.altura;
    $('imgDim').textContent = `original: ${visor.larg} × ${visor.alt} px`;
    $('imgCarregando').classList.add('hidden');
    img.classList.remove('hidden');
    ajustar();
  };
  img.src = orig.url;
}
function fecharVisor() {
  visor.carregando++;
  vImg().removeAttribute('src');
  $('imgCarregando').textContent = 'Carregando imagem original…';
  $<HTMLDialogElement>('dlgImagem').close();
}
$('imgFechar').onclick = fecharVisor;
$('imgMais').onclick = () => zoomEm(visor.escala * 1.25);
$('imgMenos').onclick = () => zoomEm(visor.escala / 1.25);
$('imgAjustar').onclick = ajustar;
$('imgReal').onclick = () => zoomEm(1);
$('imgGirar').onclick = () => { visor.rot = (visor.rot + 90) % 360; ajustar(); };
vBox().addEventListener('wheel', (e) => {
  e.preventDefault();
  const b = vBox().getBoundingClientRect();
  zoomEm(visor.escala * Math.exp(-e.deltaY * 0.0015), e.clientX - b.left, e.clientY - b.top);
}, { passive: false });
vBox().addEventListener('dblclick', (e) => {
  const b = vBox().getBoundingClientRect();
  alternarAjuste(e.clientX - b.left, e.clientY - b.top);
});
let arrasto: { id: number; x: number; y: number } | null = null;
vBox().addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  arrasto = { id: e.pointerId, x: e.clientX - visor.x, y: e.clientY - visor.y };
  vBox().setPointerCapture(e.pointerId);
  vBox().classList.add('arrastando');
});
vBox().addEventListener('pointermove', (e) => {
  if (!arrasto || arrasto.id !== e.pointerId) return;
  visor.x = e.clientX - arrasto.x;
  visor.y = e.clientY - arrasto.y;
  visor.ajustado = false;
  aplicarVisor();
});
const soltar = () => { arrasto = null; vBox().classList.remove('arrastando'); };
vBox().addEventListener('pointerup', soltar);
vBox().addEventListener('pointercancel', soltar);
$('dlgImagem').addEventListener('cancel', (e) => { e.preventDefault(); fecharVisor(); });
$('dlgImagem').addEventListener('keydown', (e) => {
  const k = (e as KeyboardEvent).key;
  if (k === '+' || k === '=') zoomEm(visor.escala * 1.25);
  else if (k === '-') zoomEm(visor.escala / 1.25);
  else if (k === '0') ajustar();
  else if (k === '1') zoomEm(1);
  else if (k === 'r' || k === 'R') $('imgGirar').click();
  else return;
  e.preventDefault();
});
window.addEventListener('resize', () => { if ($<HTMLDialogElement>('dlgImagem').open && visor.ajustado) ajustar(); });
document.querySelectorAll('input[name=filtro]').forEach((r) => r.addEventListener('change', renderTabela));

$('btnAplicar').onclick = async () => {
  const b = $<HTMLButtonElement>('btnAplicar');
  b.disabled = true;
  b.textContent = 'Gerando…';
  try {
    const c = await api.aplicarEdicoes([...edicoes].map(([id, numero]) => ({ id, numero })));
    mostrarRevisao(c);
  } catch (e) {
    alert((e as Error).message);
  } finally {
    b.disabled = false;
    b.textContent = 'Aplicar correções e gerar zip';
  }
};
$('btnAbrir').onclick = () => conclusao?.zipPath && api.abrirPasta(conclusao.zipPath);
$('btnSalvarComo').onclick = async () => {
  if (!conclusao?.zipPath) return;
  const p = await api.salvarComo(conclusao.zipPath);
  if (p) $('revZip').textContent = `Zip salvo em: ${p}`;
};
$('btnNovo').onclick = () => {
  if (edicoes.size && !confirm('Há correções não aplicadas. Descartar?')) return;
  entradas = [];
  conclusao = null;
  atualizarLote();
  tela('entrada');
};

// ---------- configurações ----------
let cfgAtual: ConfigTela | null = null;
/** Modelo digitado por provedor enquanto o diálogo está aberto. */
let modelosEdit: Partial<Record<ProvedorIA, string>> = {};
let provedorEdit: ProvedorIA = 'anthropic';

{
  const sel = $<HTMLSelectElement>('cfProvedor');
  for (const p of PROVEDORES) {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = p.nome;
    sel.append(o);
  }
}

function mostrarProvedor(id: ProvedorIA) {
  const c = cfgAtual!;
  const info = infoProvedor(id);
  provedorEdit = id;
  $<HTMLSelectElement>('cfProvedor').value = id;
  $('cfProvedorDica').textContent = `Chave em: ${info.ondeObterChave}.${info.observacao ? ` ${info.observacao}` : ''}`;
  $('cfUrlLinha').classList.toggle('hidden', id !== 'personalizado');
  $('cfChaveRotulo').textContent = `Chave da API — ${info.nome}`;
  const inpChave = $<HTMLInputElement>('cfChave');
  inpChave.value = '';
  inpChave.placeholder = id === 'anthropic' ? 'sk-ant-…' : id === 'gemini' ? 'AIza…' : 'sk-…';
  $<HTMLInputElement>('cfRemoverChave').checked = false;
  const tem = c.chavesSalvas.includes(id);
  $('cfChaveStatus').textContent = !c.criptografiaDisponivel
    ? 'Criptografia do sistema indisponível: não é possível salvar a chave.'
    : tem
      ? 'Uma chave deste provedor está salva (criptografada com o sistema). Deixe o campo vazio para mantê-la.'
      : 'Nenhuma chave salva para este provedor — sem ela o app usa só o OCR local.';
  $('cfRemoverChave').parentElement!.classList.toggle('hidden', !tem);
  const dl = $('cfModelos');
  dl.replaceChildren(...info.sugestoes.map((m) => { const o = document.createElement('option'); o.value = m; return o; }));
  const inpModelo = $<HTMLInputElement>('cfModelo');
  inpModelo.value = modelosEdit[id] ?? info.modeloPadrao;
  inpModelo.placeholder = info.modeloPadrao || 'nome do modelo com visão';
  $('cfPrivacidade').textContent =
    `⚠ Privacidade: com a IA ativada, as imagens que o OCR não resolveu são enviadas à API de ${id === 'personalizado' ? 'um provedor externo' : info.nome}. ` +
    'Elas contêm dados pessoais (nomes, CPF, endereços).' + (id === 'anthropic' ? '' : ' O custo estimado só é calculado para o Claude.');
}

function preencherConfig(c: ConfigTela) {
  cfgAtual = c;
  modelosEdit = { ...c.modelos, [c.provedor]: c.modelo };
  $<HTMLInputElement>('cfUsarClaude').checked = c.usarClaude;
  $<HTMLInputElement>('cfUrl').value = c.urlPersonalizada;
  mostrarProvedor(c.provedor);
  $<HTMLInputElement>('cfLimite').value = String(c.limiteClaude);
  $<HTMLInputElement>('cfConcClaude').value = String(c.concorrenciaClaude);
  $<HTMLInputElement>('cfMedia').checked = c.enviarMediaClaude;
  $<HTMLInputElement>('cfWorkers').value = String(c.workersOCR);
  $<HTMLInputElement>('cfDestino').value = c.destino;
  $<HTMLInputElement>('cfRevisar').checked = c.incluirRevisar;
  $<HTMLInputElement>('cfPorEntrada').checked = c.zipPorEntrada;
  $<HTMLInputElement>('cfCsv').checked = c.gerarCsv;
  $<HTMLInputElement>('cfAtualizacoes').checked = c.verificarAtualizacoes;
  $('cfVersao').textContent = `Versão instalada: ${c.versao}`;
  $('cfPasta').textContent = `Configurações salvas em: ${c.pastaConfig}`;
  $('cfErro').classList.add('hidden');
}
$('cfProvedor').addEventListener('change', () => {
  const chaveDigitada = $<HTMLInputElement>('cfChave').value.trim();
  if (chaveDigitada && !confirm('A chave digitada ainda não foi salva e será descartada ao trocar de provedor. Continuar?')) {
    $<HTMLSelectElement>('cfProvedor').value = provedorEdit;
    return;
  }
  modelosEdit[provedorEdit] = $<HTMLInputElement>('cfModelo').value.trim();
  mostrarProvedor($<HTMLSelectElement>('cfProvedor').value as ProvedorIA);
});
$('btnConfig').onclick = async () => {
  preencherConfig(await api.obterConfig());
  $<HTMLDialogElement>('dlgConfig').showModal();
};
$('cfEscolherDestino').onclick = async () => {
  const p = await api.selecionar('pasta');
  if (p[0]) $<HTMLInputElement>('cfDestino').value = p[0];
};
$('cfVerificarAgora').onclick = async () => {
  $('cfVersao').textContent = 'Verificando…';
  const e = await api.verificarAtualizacao(true);
  mostrarAtualizacao(e);
  $('cfVersao').textContent =
    e.estado === 'nenhuma' ? `Você já está na versão mais recente (${cfgAtual?.versao}).`
      : e.estado === 'erro' ? e.mensagem
        : e.estado === 'disponivel' ? `Versão ${e.versao} disponível — veja o aviso no topo da janela.`
          : `Versão instalada: ${cfgAtual?.versao}`;
};
$('formConfig').addEventListener('submit', async (e) => {
  const sub = (e as SubmitEvent).submitter as HTMLButtonElement | null;
  if (sub?.value === 'cancel') return;
  e.preventDefault();
  const provedor = $<HTMLSelectElement>('cfProvedor').value as ProvedorIA;
  const url = $<HTMLInputElement>('cfUrl').value.trim();
  if (provedor === 'personalizado' && !/^https?:\/\/\S+$/i.test(url)) {
    $('cfErro').textContent = 'Informe a URL base da API (começando com https://).';
    $('cfErro').classList.remove('hidden');
    return;
  }
  const c: Config = {
    usarClaude: $<HTMLInputElement>('cfUsarClaude').checked,
    provedor,
    modelo: $<HTMLInputElement>('cfModelo').value.trim(),
    urlPersonalizada: url,
    limiteClaude: Number($<HTMLInputElement>('cfLimite').value),
    concorrenciaClaude: Number($<HTMLInputElement>('cfConcClaude').value),
    enviarMediaClaude: $<HTMLInputElement>('cfMedia').checked,
    workersOCR: Number($<HTMLInputElement>('cfWorkers').value),
    destino: $<HTMLInputElement>('cfDestino').value || cfgAtual!.destino,
    incluirRevisar: $<HTMLInputElement>('cfRevisar').checked,
    zipPorEntrada: $<HTMLInputElement>('cfPorEntrada').checked,
    gerarCsv: $<HTMLInputElement>('cfCsv').checked,
    verificarAtualizacoes: $<HTMLInputElement>('cfAtualizacoes').checked,
  };
  const chave = $<HTMLInputElement>('cfChave').value.trim();
  const remover = $<HTMLInputElement>('cfRemoverChave').checked;
  try {
    await api.salvarConfig(c, remover ? null : chave ? chave : undefined);
    $<HTMLDialogElement>('dlgConfig').close();
  } catch (err) {
    $('cfErro').textContent = (err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    $('cfErro').classList.remove('hidden');
  }
});

// ---------- tema (claro / escuro / sistema) ----------
type Tema = 'claro' | 'escuro' | 'sistema';
const midiaEscura = window.matchMedia('(prefers-color-scheme: dark)');
function temaSalvo(): Tema {
  const t = localStorage.getItem('tema');
  return t === 'claro' || t === 'escuro' ? t : 'sistema';
}
function aplicarTema(t: Tema) {
  const escuro = t === 'escuro' || (t === 'sistema' && midiaEscura.matches);
  document.documentElement.setAttribute('data-theme', escuro ? 'dark' : 'light');
  $('temaTxt').textContent = t === 'claro' ? 'Claro' : t === 'escuro' ? 'Escuro' : 'Sistema';
  $('temaIcone').textContent = t === 'claro' ? '☀' : t === 'escuro' ? '☾' : '◐';
}
$('btnTema').onclick = () => {
  const ordem: Tema[] = ['sistema', 'claro', 'escuro'];
  const prox = ordem[(ordem.indexOf(temaSalvo()) + 1) % ordem.length];
  localStorage.setItem('tema', prox);
  aplicarTema(prox);
};
midiaEscura.addEventListener('change', () => { if (temaSalvo() === 'sistema') aplicarTema('sistema'); });
aplicarTema(temaSalvo());

// ---------- atualizações ----------
let ultimaAtualizacao: EstadoAtualizacao = { estado: 'nenhuma' };
let notasAtualizacao = '';
let atualizFechado = false;
const fmtMB = (b: number) => `${(b / 1048576).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`;
function mostrarAtualizacao(e: EstadoAtualizacao) {
  const antes = ultimaAtualizacao.estado;
  ultimaAtualizacao = e;
  if (e.estado !== antes) atualizFechado = false;
  const ban = $('atualiz');
  const txt = $('atualizTxt');
  const barra = $('atualizBarra');
  const vis = (id: string, v: boolean) => $(id).classList.toggle('hidden', !v);
  vis('atualizBaixar', false); vis('atualizInstalar', false); vis('atualizNovidades', false); barra.classList.add('hidden');
  ban.classList.remove('hidden');
  switch (e.estado) {
    case 'disponivel':
      notasAtualizacao = e.notas;
      txt.textContent = `Nova versão disponível: ${e.versao}${e.tamanho ? ` (${fmtMB(e.tamanho)})` : ''}. Deseja baixar a atualização?`;
      $('novTitulo').textContent = `Novidades da versão ${e.versao}`;
      vis('atualizBaixar', true); vis('atualizNovidades', !!e.notas.trim());
      break;
    case 'baixando': {
      const pct = e.total ? Math.floor((e.baixado / e.total) * 100) : 0;
      txt.textContent = `Baixando a versão ${e.versao}… ${pct}% (${fmtMB(e.baixado)}${e.total ? ` de ${fmtMB(e.total)}` : ''})`;
      barra.classList.remove('hidden');
      (barra.firstElementChild as HTMLElement).style.width = `${pct}%`;
      break;
    }
    case 'baixada':
      txt.textContent = e.podeInstalar
        ? `Atualização ${e.versao} baixada. Instalar agora? O app vai fechar e abrir de novo já na nova versão.`
        : `Atualização ${e.versao} baixada.`;
      vis('atualizInstalar', true);
      $('atualizInstalar').textContent = e.podeInstalar ? 'Instalar e reiniciar' : 'Salvar nova versão';
      break;
    case 'instalando':
      txt.textContent = `Instalando a versão ${e.versao}… o app vai reiniciar.`;
      break;
    case 'atualizado':
      txt.textContent = `✔ Atualização instalada com sucesso: você está na versão ${e.versao}.`;
      break;
    case 'erro':
      txt.textContent = e.mensagem;
      break;
    default:
      ban.classList.add('hidden');
  }
  if (atualizFechado || e.estado === 'verificando') ban.classList.add('hidden');
}
api.aoAtualizacao(mostrarAtualizacao);
$('atualizFechar').onclick = () => { atualizFechado = true; $('atualiz').classList.add('hidden'); };
$('atualizNovidades').onclick = () => { $('novTexto').textContent = notasAtualizacao; $<HTMLDialogElement>('dlgNovidades').showModal(); };
$('novFechar').onclick = () => $<HTMLDialogElement>('dlgNovidades').close();
$('atualizBaixar').onclick = () => api.baixarAtualizacao().catch((e) => mostrarAtualizacao({ estado: 'erro', mensagem: (e as Error).message }));
$('atualizInstalar').onclick = async () => {
  if (edicoes.size && !confirm('Há correções não aplicadas na revisão que serão perdidas. Instalar mesmo assim?')) return;
  try {
    await api.instalarAtualizacao();
  } catch (e) {
    mostrarAtualizacao({ estado: 'erro', mensagem: (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') });
  }
};
api.verificarAtualizacao(false).then((e) => { if (e.estado !== 'nenhuma') mostrarAtualizacao(e); }, () => undefined);

// ---------- retomada ----------
(async () => {
  const r = await api.verificarRetomada();
  if (!r) return;
  $('retomadaTxt').textContent = `Há um lote interrompido de ${new Date(r.criadoEm).toLocaleString('pt-BR')} (${r.total} imagens, ${r.pendentes} pendentes).`;
  $('retomada').classList.remove('hidden');
})();
$('btnRetomar').onclick = async () => {
  $('retomada').classList.add('hidden');
  iniciarProgresso();
  try {
    await api.retomar();
  } catch (e) {
    alert((e as Error).message);
    tela('entrada');
  }
};
$('btnDescartar').onclick = async () => {
  await api.descartarRetomada();
  $('retomada').classList.add('hidden');
};
