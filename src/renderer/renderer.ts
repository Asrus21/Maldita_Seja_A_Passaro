import type { Api, Conclusao, Config, ConfigTela, Linha, Progresso } from '../shared/ipc';

declare global {
  interface Window { api: Api }
}
const api = window.api;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let entradas: string[] = [];
let conclusao: Conclusao | null = null;
const edicoes = new Map<number, string>();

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
  preparando: 'Preparando…', extraindo: 'Extraindo arquivos…', ocr: 'Lendo imagens (OCR local)…', claude: 'Lendo casos difíceis com o Claude…',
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
    `enviadas ao Claude: ${c.progresso.enviadasClaude} (${fmtUSD(c.progresso.custoEstimado)})`;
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
  tr.append(tImg, tOrig, tNum, td((l.pasta ? `${l.pasta}/` : '') + l.novoNome), td(l.enviadoClaude && r.fonte !== 'claude' ? `${r.fonte} (+Claude)` : r.fonte), tConf, tObs);
  return tr;
}

async function ampliar(l: Linha) {
  $('imgTitulo').textContent = l.arquivoOriginal;
  const img = $<HTMLImageElement>('imgGrande');
  img.removeAttribute('src');
  $<HTMLDialogElement>('dlgImagem').showModal();
  const src = await api.miniatura(l.id, 1600);
  if (src) img.src = src;
}
$('imgFechar').onclick = () => $<HTMLDialogElement>('dlgImagem').close();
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
function preencherConfig(c: ConfigTela) {
  cfgAtual = c;
  $<HTMLInputElement>('cfUsarClaude').checked = c.usarClaude;
  $<HTMLInputElement>('cfChave').value = '';
  $<HTMLInputElement>('cfRemoverChave').checked = false;
  $('cfChaveStatus').textContent = c.temChave
    ? 'Uma chave está salva (criptografada com o sistema). Deixe o campo vazio para mantê-la.'
    : c.criptografiaDisponivel ? 'Nenhuma chave salva — o app usará só o OCR local.' : 'Criptografia do sistema indisponível: não é possível salvar a chave.';
  $<HTMLSelectElement>('cfModelo').value = c.modelo;
  $<HTMLInputElement>('cfLimite').value = String(c.limiteClaude);
  $<HTMLInputElement>('cfConcClaude').value = String(c.concorrenciaClaude);
  $<HTMLInputElement>('cfMedia').checked = c.enviarMediaClaude;
  $<HTMLInputElement>('cfWorkers').value = String(c.workersOCR);
  $<HTMLInputElement>('cfDestino').value = c.destino;
  $<HTMLInputElement>('cfRevisar').checked = c.incluirRevisar;
  $<HTMLInputElement>('cfPorEntrada').checked = c.zipPorEntrada;
  $<HTMLInputElement>('cfCsv').checked = c.gerarCsv;
  $('cfPasta').textContent = `Configurações salvas em: ${c.pastaConfig}`;
  $('cfErro').classList.add('hidden');
}
$('btnConfig').onclick = async () => {
  preencherConfig(await api.obterConfig());
  $<HTMLDialogElement>('dlgConfig').showModal();
};
$('cfEscolherDestino').onclick = async () => {
  const p = await api.selecionar('pasta');
  if (p[0]) $<HTMLInputElement>('cfDestino').value = p[0];
};
$('formConfig').addEventListener('submit', async (e) => {
  const sub = (e as SubmitEvent).submitter as HTMLButtonElement | null;
  if (sub?.value === 'cancel') return;
  e.preventDefault();
  const c: Config = {
    usarClaude: $<HTMLInputElement>('cfUsarClaude').checked,
    modelo: $<HTMLSelectElement>('cfModelo').value as Config['modelo'],
    limiteClaude: Number($<HTMLInputElement>('cfLimite').value),
    concorrenciaClaude: Number($<HTMLInputElement>('cfConcClaude').value),
    enviarMediaClaude: $<HTMLInputElement>('cfMedia').checked,
    workersOCR: Number($<HTMLInputElement>('cfWorkers').value),
    destino: $<HTMLInputElement>('cfDestino').value || cfgAtual!.destino,
    incluirRevisar: $<HTMLInputElement>('cfRevisar').checked,
    zipPorEntrada: $<HTMLInputElement>('cfPorEntrada').checked,
    gerarCsv: $<HTMLInputElement>('cfCsv').checked,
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
