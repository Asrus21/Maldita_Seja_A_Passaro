import fs from 'node:fs';
import path from 'node:path';
import { combinarComClaude, decidir, precisaClaude } from '../core/confianca';
import { lerTexto, mesclarLeituras } from '../core/extrair';
import type { LeituraOCR, Resultado } from '../core/tipos';
import type { Conclusao, Config, ItemProcessado, Linha, Progresso, Retomada } from '../shared/ipc';
import { criarLeitor, custoEstimadoPorImagem, ErroIA, type LeitorIA } from './ia';
import { prepararEntradas } from './entrada';
import { limitador } from './limitador';
import { MotorOCR, type ResultadoOCR } from './ocr';
import { binarizar, girar180, imagemParaClaude, preparar, recortar } from './preproc';
import { gerarSaida, montarLinhas } from './saida';

export interface Contexto {
  tessdata: string;
  dirDados: string;
  dirTemp: string;
  config: () => Config;
  chaveApi: () => string | null;
  emitir: (p: Progresso) => void;
}

interface Checkpoint {
  versao: 1;
  criadoEm: string;
  dirLote: string;
  itens: ItemProcessado[];
  custo: number;
}

function vazioRevisar(obs: string): Resultado {
  return { numero: null, serie: null, fonte: 'nenhuma', confianca: 'REVISAR', dvValido: false, chave: null, numeroCanhoto: null, outrasNotas: [], observacoes: [obs], tipo: 'outro' };
}

/** Lê uma imagem com OCR local em até 4 passagens, parando assim que houver chave NF-e válida. */
export async function lerImagemOCR(motor: MotorOCR, caminho: string): Promise<LeituraOCR> {
  const prep = await preparar(caminho);
  const leituras: LeituraOCR[] = [];
  const temChaveExata = () => mesclarLeituras(leituras).chaves.some((c) => !c.corrigida);
  const algumNumero = () => {
    const l = mesclarLeituras(leituras);
    return l.chaves.length > 0 || !!l.canhoto || !!l.ordemColeta;
  };

  const passagemRegioes = async (r: ResultadoOCR, img: Buffer) => {
    // Passagem 2: só dígitos, na faixa da chave ("NF-E:" ou sequência longa de dígitos).
    const alvos = r.linhas.filter((l) => /NF-?E\s*[:.]|CHAVE/i.test(l.texto) || (l.texto.match(/\d/g)?.length ?? 0) >= 28).slice(0, 4);
    for (const l of alvos) {
      const h = l.y1 - l.y0;
      const rec = { left: l.x0 - 10, top: l.y0 - h * 0.35, width: prep.largura - l.x0 + 10, height: h * 1.7 };
      const dig = await motor.reconhecerDigitos(await recortar(img, rec, prep.largura, prep.altura));
      leituras.push(lerTexto(`NF-E: ${dig}`));
      if (temChaveExata()) return;
    }
  };

  const r1 = await motor.reconhecer(prep.normal);
  leituras.push(lerTexto(r1.texto, r1.palavras));
  if (temChaveExata()) return mesclarLeituras(leituras);
  await passagemRegioes(r1, prep.normal);
  if (temChaveExata()) return mesclarLeituras(leituras);

  const ehDacte = /DACTE|CT-?E|NF-?E/i.test(r1.texto);
  if (ehDacte || !algumNumero()) {
    // Passagem 3: variante binarizada.
    const bin = await binarizar(prep.normal);
    const r2 = await motor.reconhecer(bin);
    leituras.push(lerTexto(r2.texto, r2.palavras));
    if (temChaveExata()) return mesclarLeituras(leituras);
    await passagemRegioes(r2, bin);
    if (temChaveExata()) return mesclarLeituras(leituras);
  }
  const pareceDocumento = /DACTE|NOTA|FISCA|COLETA|NF-?E|REMETENTE|DESTINAT|RECEBEMOS/i.test(r1.texto);
  if (!algumNumero() && !pareceDocumento) {
    // Passagem 4: página de cabeça para baixo.
    const rot = await girar180(prep.normal);
    const r3 = await motor.reconhecer(rot);
    leituras.push(lerTexto(r3.texto, r3.palavras));
    if (!temChaveExata()) await passagemRegioes(r3, rot);
  }
  return mesclarLeituras(leituras);
}

export class Processador {
  itens: ItemProcessado[] = [];
  dirLote = '';
  private cancelado = false;
  private abort = new AbortController();
  private custo = 0;
  private ultimoCheckpoint = 0;
  private ultimaEmissao = 0;
  private fase: Progresso['fase'] = 'preparando';
  private mensagem = '';
  private avisos: string[] = [];
  rodando = false;

  constructor(private readonly ctx: Contexto) {}

  private get arqCheckpoint() {
    return path.join(this.ctx.dirDados, 'checkpoint.json');
  }

  progresso(): Progresso {
    const feitos = this.itens.filter((i) => i.status !== 'pendente');
    return {
      fase: this.fase,
      total: this.itens.length,
      concluidas: feitos.length,
      lidasOCR: feitos.filter((i) => i.resultado && !i.enviadoClaude && i.resultado.confianca !== 'REVISAR').length,
      enviadasClaude: this.itens.filter((i) => i.enviadoClaude).length,
      revisar: feitos.filter((i) => i.resultado?.confianca === 'REVISAR').length,
      erros: feitos.filter((i) => i.status === 'erro').length,
      custoEstimado: this.custo,
      mensagem: this.mensagem,
    };
  }

  private emitir(forcar = false) {
    const agora = Date.now();
    if (!forcar && agora - this.ultimaEmissao < 150) return;
    this.ultimaEmissao = agora;
    this.ctx.emitir(this.progresso());
  }

  private salvarCheckpoint(forcar = false) {
    const agora = Date.now();
    if (!forcar && agora - this.ultimoCheckpoint < 3000) return;
    this.ultimoCheckpoint = agora;
    const cp: Checkpoint = { versao: 1, criadoEm: new Date().toISOString(), dirLote: this.dirLote, itens: this.itens, custo: this.custo };
    const tmp = `${this.arqCheckpoint}.tmp`;
    try {
      fs.mkdirSync(this.ctx.dirDados, { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(cp));
      fs.renameSync(tmp, this.arqCheckpoint);
    } catch {
      /* checkpoint é melhor-esforço */
    }
  }

  apagarCheckpoint() {
    fs.rmSync(this.arqCheckpoint, { force: true });
  }

  lerCheckpoint(): Checkpoint | null {
    try {
      const cp = JSON.parse(fs.readFileSync(this.arqCheckpoint, 'utf8')) as Checkpoint;
      return cp.versao === 1 && Array.isArray(cp.itens) ? cp : null;
    } catch {
      return null;
    }
  }

  infoRetomada(): Retomada | null {
    const cp = this.lerCheckpoint();
    if (!cp) return null;
    const pendentes = cp.itens.filter((i) => i.status === 'pendente' || i.pendenteClaude).length;
    return { criadoEm: cp.criadoEm, total: cp.itens.length, pendentes };
  }

  cancelar() {
    this.cancelado = true;
    this.abort.abort();
    this.mensagem = 'Cancelando com segurança…';
    this.emitir(true);
  }

  async executar(caminhos: string[] | null): Promise<Conclusao> {
    this.rodando = true;
    this.cancelado = false;
    this.abort = new AbortController();
    this.avisos = [];
    const cfg = this.ctx.config();
    try {
      if (caminhos) {
        this.custo = 0;
        this.itens = [];
        this.dirLote = path.join(this.ctx.dirTemp, `lote-${Date.now()}`);
        fs.mkdirSync(this.dirLote, { recursive: true });
        this.fase = 'extraindo';
        this.mensagem = 'Lendo arquivos…';
        this.emitir(true);
        const { arquivos, erros } = await prepararEntradas(caminhos, this.dirLote, (m) => { this.mensagem = m; this.emitir(); }, () => this.cancelado);
        this.avisos.push(...erros);
        this.itens = arquivos.map((a, id) => ({ id, ...a, status: 'pendente', enviadoClaude: false }));
        this.salvarCheckpoint(true);
      } else {
        const cp = this.lerCheckpoint();
        if (!cp) throw new Error('Não há lote para retomar.');
        this.itens = cp.itens;
        this.dirLote = cp.dirLote;
        this.custo = cp.custo ?? 0;
        for (const i of this.itens) {
          if (i.status === 'pendente' || fs.existsSync(i.caminho)) continue;
          i.status = 'erro';
          i.erro = 'arquivo não encontrado ao retomar';
          i.resultado = vazioRevisar('arquivo temporário não encontrado ao retomar; reprocesse a entrada');
        }
      }
      if (!this.itens.length) throw new Error('Nenhuma imagem encontrada nas entradas.');

      await this.lerTudo(cfg);

      if (this.cancelado) {
        this.fase = 'cancelado';
        this.mensagem = 'Processamento cancelado. Você pode revisar e gerar o zip com o que já foi lido.';
        for (const i of this.itens) if (!i.resultado) i.resultado = vazioRevisar('não processado (cancelado)');
        this.salvarCheckpoint(true);
        this.emitir(true);
        return { linhas: montarLinhas(this.itens, cfg), zipPath: null, extras: [], progresso: this.progresso(), cancelado: true, avisos: this.avisos };
      }

      this.fase = 'gerando';
      this.mensagem = 'Gerando zip e planilha…';
      this.emitir(true);
      const s = await gerarSaida(this.itens, cfg);
      this.apagarCheckpoint();
      this.fase = 'concluido';
      this.mensagem = 'Concluído';
      this.emitir(true);
      return { linhas: s.linhas, zipPath: s.zipPath, extras: s.extras, progresso: this.progresso(), cancelado: false, avisos: this.avisos };
    } catch (e) {
      this.fase = 'erro';
      this.mensagem = (e as Error).message;
      this.emitir(true);
      throw e;
    } finally {
      this.rodando = false;
    }
  }

  private async lerTudo(cfg: Config) {
    const apiKey = cfg.usarClaude ? this.ctx.chaveApi() : null;
    let leitor: LeitorIA | null = null;
    if (apiKey) {
      try {
        leitor = criarLeitor({ provedor: cfg.provedor, chave: apiKey, modelo: cfg.modelo, urlPersonalizada: cfg.urlPersonalizada });
      } catch (e) {
        this.avisos.push(`${(e as Error).message} Usando só o OCR local.`);
      }
    }
    if (cfg.usarClaude && !apiKey) this.avisos.push('IA ativada, mas sem chave da API do provedor escolhido: usando só o OCR local.');
    const rotulo = leitor?.rotulo ?? 'IA';
    let enviados = this.itens.filter((i) => i.enviadoClaude).length;
    let avisouLimite = false;
    const limClaude = limitador(cfg.concorrenciaClaude);
    const tarefasClaude: Promise<void>[] = [];

    const enviarClaude = (item: ItemProcessado) => {
      if (!leitor || this.cancelado) return;
      if (enviados >= cfg.limiteClaude) {
        if (!avisouLimite) this.avisos.push(`Limite de ${cfg.limiteClaude} envios à IA (${rotulo}) atingido; o restante ficou só com o OCR.`);
        avisouLimite = true;
        return;
      }
      enviados++;
      item.pendenteClaude = true;
      tarefasClaude.push(
        limClaude(async () => {
          if (!leitor || this.cancelado) return;
          this.fase = 'claude';
          try {
            const jpeg = await imagemParaClaude(item.caminho);
            const { resposta, custo } = await leitor.ler(jpeg, this.abort.signal);
            this.custo += custo;
            item.resultado = combinarComClaude(item.leitura!, item.resultado!, resposta, leitor.fonte, leitor.rotulo);
            item.enviadoClaude = true;
            item.pendenteClaude = false;
          } catch (e) {
            const err = e instanceof ErroIA ? e : new ErroIA((e as Error).message, 'outro');
            if (this.cancelado) return;
            item.pendenteClaude = false;
            item.resultado!.observacoes.push(`${rotulo}: ${err.message}`);
            if (err.tipo !== 'outro' && leitor) {
              leitor = null;
              this.avisos.push(`${err.message} O restante do lote ficou só com o OCR local.`);
            }
          } finally {
            this.salvarCheckpoint();
            this.emitir();
          }
        }),
      );
    };

    // Itens que ficaram aguardando o Claude num lote interrompido.
    for (const i of this.itens) if (i.pendenteClaude && i.resultado && i.leitura) enviarClaude(i);

    const pendentes = this.itens.filter((i) => i.status === 'pendente');
    if (pendentes.length) {
      this.fase = 'ocr';
      this.mensagem = 'Iniciando OCR local…';
      this.emitir(true);
      const motor = new MotorOCR(this.ctx.tessdata);
      await motor.iniciar(Math.min(cfg.workersOCR, pendentes.length));
      this.mensagem = '';
      const lim = limitador(cfg.workersOCR);
      try {
        await Promise.all(
          pendentes.map((item) =>
            lim(async () => {
              if (this.cancelado) return;
              try {
                item.leitura = await lerImagemOCR(motor, item.caminho);
                item.resultado = decidir(item.leitura);
                item.status = 'ok';
              } catch (e) {
                item.status = 'erro';
                item.erro = (e as Error).message;
                item.leitura = { tipo: 'outro', chaves: [], chavesCte: [], canhoto: null, ordemColeta: null };
                item.resultado = vazioRevisar(`imagem ilegível ou corrompida: ${(e as Error).message}`);
              }
              if (item.status === 'ok' && precisaClaude(item.resultado!, cfg.enviarMediaClaude)) enviarClaude(item);
              this.salvarCheckpoint();
              this.emitir();
            }),
          ),
        );
      } finally {
        await motor.encerrar();
      }
    }
    if (tarefasClaude.length) {
      this.fase = 'claude';
      this.mensagem = `Aguardando leituras da IA (${rotulo})…`;
      this.emitir(true);
    }
    await Promise.all(tarefasClaude);
    for (const i of this.itens) if (i.pendenteClaude) { i.pendenteClaude = false; i.resultado?.observacoes.push(`${rotulo}: não enviado (cancelado)`); }
    this.salvarCheckpoint(true);
  }

  /** Aplica correções manuais da tela de revisão e regera o zip. */
  async aplicarEdicoes(edicoes: { id: number; numero: string }[]): Promise<Conclusao> {
    const cfg = this.ctx.config();
    for (const e of edicoes) {
      const it = this.itens.find((i) => i.id === e.id);
      if (!it) continue;
      const n = e.numero.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
      if (!it.resultado) it.resultado = vazioRevisar('');
      if (!n || n === '0') {
        it.resultado.numero = null;
        it.resultado.confianca = 'REVISAR';
        continue;
      }
      if (n.length > 9) throw new Error(`Número inválido para ${it.nomeOriginal}: máximo de 9 dígitos.`);
      if (n !== it.resultado.numero || it.resultado.confianca === 'REVISAR') {
        it.resultado.observacoes.push(`corrigido manualmente (antes: ${it.resultado.numero ?? 'sem número'})`);
        it.resultado.numero = n;
        it.resultado.fonte = 'manual';
        it.resultado.confianca = 'ALTA';
      }
    }
    for (const i of this.itens) if (!i.resultado) i.resultado = vazioRevisar('não processado');
    this.fase = 'gerando';
    this.mensagem = 'Gerando zip e planilha…';
    this.emitir(true);
    const s = await gerarSaida(this.itens, cfg);
    this.apagarCheckpoint();
    this.fase = 'concluido';
    this.mensagem = 'Concluído';
    this.emitir(true);
    return { linhas: s.linhas, zipPath: s.zipPath, extras: s.extras, progresso: this.progresso(), cancelado: false, avisos: [] };
  }

  linhas(): Linha[] {
    return montarLinhas(this.itens, this.ctx.config());
  }

  caminhoDe(id: number): string | null {
    return this.itens.find((i) => i.id === id)?.caminho ?? null;
  }

  estimativaCusto(n: number): number {
    const c = this.ctx.config();
    return n * (custoEstimadoPorImagem(c.provedor, c.modelo) ?? 0);
  }
}
