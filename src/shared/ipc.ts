import type { LeituraOCR, Resultado } from '../core/tipos';
import type { ProvedorIA } from './provedores';

export type { ProvedorIA } from './provedores';

export interface Config {
  /** Usar IA (provedor escolhido) quando o OCR local não validar. */
  usarClaude: boolean;
  provedor: ProvedorIA;
  /** Modelo do provedor escolhido. */
  modelo: string;
  /** URL base da API para o provedor "personalizado" (compatível com OpenAI). */
  urlPersonalizada: string;
  /** Máximo de imagens enviadas à IA por lote (trava de custo). */
  limiteClaude: number;
  concorrenciaClaude: number;
  /** Também enviar ao Claude resultados de confiança MÉDIA (ordens de coleta / só canhoto). */
  enviarMediaClaude: boolean;
  workersOCR: number;
  destino: string;
  incluirRevisar: boolean;
  zipPorEntrada: boolean;
  gerarCsv: boolean;
  verificarAtualizacoes: boolean;
}

export interface ConfigTela extends Config {
  /** Há chave salva para o provedor escolhido. */
  temChave: boolean;
  /** Provedores com chave salva. */
  chavesSalvas: ProvedorIA[];
  /** Modelo salvo por provedor. */
  modelos: Partial<Record<ProvedorIA, string>>;
  versao: string;
  criptografiaDisponivel: boolean;
  pastaConfig: string;
}

export interface ResumoEntrada {
  zips: number;
  imagensSoltas: number;
  pastas: number;
  totalImagens: number;
  ignorados: number;
  erros: string[];
}

export interface Progresso {
  fase: 'preparando' | 'extraindo' | 'ocr' | 'claude' | 'gerando' | 'concluido' | 'cancelado' | 'erro';
  total: number;
  concluidas: number;
  lidasOCR: number;
  enviadasClaude: number;
  revisar: number;
  erros: number;
  custoEstimado: number;
  mensagem?: string;
}

export interface Linha {
  id: number;
  arquivoOriginal: string;
  origem: string;
  novoNome: string;
  pasta: string;
  resultado: Resultado;
  enviadoClaude: boolean;
  status: 'pendente' | 'ok' | 'erro';
  erro?: string;
}

export interface ItemProcessado {
  id: number;
  caminho: string;
  nomeOriginal: string;
  origem: string;
  status: 'pendente' | 'ok' | 'erro';
  leitura?: LeituraOCR;
  resultado?: Resultado;
  enviadoClaude: boolean;
  pendenteClaude?: boolean;
  erro?: string;
}

export interface Conclusao {
  linhas: Linha[];
  zipPath: string | null;
  extras: string[];
  progresso: Progresso;
  cancelado: boolean;
  avisos: string[];
}

export interface Retomada {
  criadoEm: string;
  total: number;
  pendentes: number;
}

export interface ImagemOriginal {
  url: string;
  largura: number;
  altura: number;
}

export type EstadoAtualizacao =
  | { estado: 'nenhuma' }
  | { estado: 'verificando' }
  | { estado: 'disponivel'; versao: string; notas: string; tamanho: number; pagina: string }
  | { estado: 'baixando'; versao: string; baixado: number; total: number }
  | { estado: 'baixada'; versao: string; podeInstalar: boolean }
  | { estado: 'instalando'; versao: string }
  | { estado: 'erro'; mensagem: string }
  | { estado: 'atualizado'; versao: string };

export interface Api {
  selecionar(tipo: 'zips' | 'imagens' | 'pasta'): Promise<string[]>;
  caminhoDoArquivo(f: File): string;
  analisar(caminhos: string[]): Promise<ResumoEntrada>;
  processar(caminhos: string[]): Promise<void>;
  cancelar(): Promise<void>;
  obterConfig(): Promise<ConfigTela>;
  salvarConfig(c: Config, chave?: string | null): Promise<ConfigTela>;
  miniatura(id: number, tamanho: number): Promise<string | null>;
  imagemOriginal(id: number): Promise<ImagemOriginal | null>;
  verificarAtualizacao(manual: boolean): Promise<EstadoAtualizacao>;
  baixarAtualizacao(): Promise<void>;
  instalarAtualizacao(): Promise<void>;
  aoAtualizacao(cb: (e: EstadoAtualizacao) => void): void;
  aplicarEdicoes(edicoes: { id: number; numero: string }[]): Promise<Conclusao>;
  abrirPasta(caminho: string): Promise<void>;
  salvarComo(caminho: string): Promise<string | null>;
  verificarRetomada(): Promise<Retomada | null>;
  retomar(): Promise<void>;
  descartarRetomada(): Promise<void>;
  aoProgresso(cb: (p: Progresso) => void): void;
  aoConcluir(cb: (c: Conclusao) => void): void;
}
