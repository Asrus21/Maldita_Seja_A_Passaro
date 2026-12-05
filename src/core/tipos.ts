export type Confianca = 'ALTA' | 'MEDIA' | 'REVISAR';
/** Fontes de IA: claude, gpt, gemini, deepseek, openrouter, ia (outro provedor). */
export type FonteIA = 'claude' | 'gpt' | 'gemini' | 'deepseek' | 'openrouter' | 'ia';
export type Fonte = 'chave' | 'chave+canhoto' | 'canhoto' | 'ordem_coleta' | 'claude' | 'gpt' | 'gemini' | 'deepseek' | 'openrouter' | 'ia' | 'manual' | 'nenhuma';
export type TipoDocumento = 'dacte' | 'ordem_coleta' | 'canhoto' | 'outro';

export interface ChaveEncontrada {
  chave: string;
  /** true quando a chave só validou após correção de 1 dígito (ou preenchimento de "?"). */
  corrigida: boolean;
}

export interface Canhoto {
  numero: string;
  serie: string | null;
}

export interface OrdemColeta {
  numero: string;
  outras: string[];
  layout: 'A' | 'B';
}

export interface LeituraOCR {
  tipo: TipoDocumento;
  chaves: ChaveEncontrada[];
  chavesCte: string[];
  canhoto: Canhoto | null;
  ordemColeta: OrdemColeta | null;
}

export interface Resultado {
  numero: string | null;
  serie: string | null;
  fonte: Fonte;
  confianca: Confianca;
  dvValido: boolean;
  chave: string | null;
  numeroCanhoto: string | null;
  outrasNotas: string[];
  observacoes: string[];
  tipo: TipoDocumento;
}

export interface RespostaClaude {
  tipo?: string;
  chave_nfe?: string | null;
  numero_canhoto?: string | null;
  serie?: string | null;
  numero_ordem_coleta_nf?: string | null;
  outras_notas?: string[] | null;
  legibilidade?: string | null;
  observacoes?: string | null;
}

export interface Palavra {
  texto: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
