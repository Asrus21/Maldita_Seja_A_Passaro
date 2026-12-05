export type ProvedorIA = 'anthropic' | 'openai' | 'gemini' | 'deepseek' | 'openrouter' | 'personalizado';

export interface InfoProvedor {
  id: ProvedorIA;
  nome: string;
  /** Rótulo usado na coluna "fonte" da planilha. */
  fonte: 'claude' | 'gpt' | 'gemini' | 'deepseek' | 'openrouter' | 'ia';
  /** Nome curto usado nas observações. */
  rotulo: string;
  modeloPadrao: string;
  sugestoes: string[];
  ondeObterChave: string;
  observacao?: string;
  /** URL base de API compatível com OpenAI (chat/completions). */
  urlBase?: string;
}

export const PROVEDORES: InfoProvedor[] = [
  {
    id: 'anthropic', nome: 'Claude (Anthropic)', fonte: 'claude', rotulo: 'Claude', modeloPadrao: 'claude-sonnet-5-5',
    sugestoes: ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5'],
    ondeObterChave: 'console.anthropic.com → API Keys',
  },
  {
    id: 'openai', nome: 'GPT (OpenAI)', fonte: 'gpt', rotulo: 'GPT', modeloPadrao: 'gpt-5-mini',
    sugestoes: ['gpt-5-mini', 'gpt-5', 'gpt-5-nano'], urlBase: 'https://api.openai.com/v1',
    ondeObterChave: 'platform.openai.com → API keys',
  },
  {
    id: 'gemini', nome: 'Gemini (Google)', fonte: 'gemini', rotulo: 'Gemini', modeloPadrao: 'gemini-2.5-flash',
    sugestoes: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.5-flash-lite'],
    ondeObterChave: 'aistudio.google.com → Get API key',
  },
  {
    id: 'deepseek', nome: 'DeepSeek', fonte: 'deepseek', rotulo: 'DeepSeek', modeloPadrao: 'deepseek-chat',
    sugestoes: ['deepseek-chat'], urlBase: 'https://api.deepseek.com/v1',
    ondeObterChave: 'platform.deepseek.com → API keys',
    observacao: 'Use um modelo da DeepSeek que aceite imagens; modelos só de texto devolvem erro.',
  },
  {
    id: 'openrouter', nome: 'OpenRouter (vários modelos)', fonte: 'openrouter', rotulo: 'OpenRouter', modeloPadrao: 'openai/gpt-5-mini',
    sugestoes: ['openai/gpt-5-mini', 'google/gemini-2.5-flash', 'anthropic/claude-sonnet-5.5', 'qwen/qwen2.5-vl-72b-instruct'],
    urlBase: 'https://openrouter.ai/api/v1', ondeObterChave: 'openrouter.ai → Keys',
    observacao: 'Escolha um modelo com suporte a imagens (visão).',
  },
  {
    id: 'personalizado', nome: 'Outro (compatível com OpenAI)', fonte: 'ia', rotulo: 'IA', modeloPadrao: '',
    sugestoes: [], ondeObterChave: 'site do provedor (Groq, Mistral, Together, Azure, Ollama local…)',
    observacao: 'Informe a URL base da API (ex.: https://api.groq.com/openai/v1) e um modelo com visão.',
  },
];

export const infoProvedor = (id: ProvedorIA): InfoProvedor => PROVEDORES.find((p) => p.id === id) ?? PROVEDORES[0];
