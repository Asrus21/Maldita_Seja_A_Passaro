# Especificação completa — App "Renomeador de NFs" (Electron portable)

Documento para uso com o Claude Code. Contém o contexto, as regras de negócio, a arquitetura, o pipeline de leitura, o build no GitHub Actions e o prompt final para colar no Claude Code (seção 18).

---

## 1. Objetivo

Criar um aplicativo desktop para Windows, em Electron, entregue como **um único `.exe` portable** (clicou, abriu, sem instalador), que:

1. Recebe lotes de imagens escaneadas de documentos de transporte (DACTE/CT-e com canhoto de NF-e, e ordens de coleta).
2. Identifica o **número da Nota Fiscal** em cada imagem.
3. **Renomeia** cada imagem para o número da NF (mantendo a extensão).
4. Devolve **um arquivo `.zip` com todas as imagens renomeadas** e uma planilha de conferência.

Leitura em duas camadas:

- **OCR local (gratuito, offline)** tenta primeiro.
- **Claude (API, visão)** é usado **somente como reserva**, quando o OCR não consegue identificar ou não consegue validar o número.

---

## 2. Como o usuário envia os arquivos (contexto real)

O usuário trabalha com lotes de documentos escaneados e hoje envia assim:

- Um **arquivo `.zip`** contendo imagens `.jpg`.
- Nomes originais no padrão `FIN-_AAAAMMDDHHMM_NNNN.jpg` (ex.: `FIN-_202612041151_0003.jpg`). O prefixo `FIN-_` + data/hora do lote + sequencial.
- Volume previsto: lotes de até **~200 imagens por zip**, **800 imagens no total** (4 zips). Zips de 1 a 5 imagens também ocorrem (testes).
- Cada imagem é um scan de página **A4 (1656 x 2339 px)** em que o documento ocupa só a **metade superior** da página; a metade inferior é branca. O documento costuma estar levemente torto, com borrões, manchas e dobras.
- Frequentemente há **adesivos/etiquetas por cima do documento** (ex.: "COLETA PROGRAMADA — JM Transportadora", "OCORRÊNCIA DE ENTREGA") e **carimbos e anotações manuscritas** que cobrem parte dos campos.

### Requisito novo: entrada flexível

O app deve aceitar, na mesma operação:

- **Vários `.zip` de uma vez** (ex.: os 4 zips juntos).
- **Várias imagens soltas de uma vez** (seleção múltipla ou arrastar e soltar), sem precisar zipar.
- **Pastas** arrastadas para a janela (varrer recursivamente).
- Mistura de tudo isso no mesmo lote.
- Formatos de imagem: `.jpg`, `.jpeg`, `.png`, `.tif`, `.tiff`, `.bmp`, `.webp`. Opcionalmente PDF de 1 página (fora do MVP, ver seção 16).

Saída: **um zip final único** com todas as imagens renomeadas do lote (a pasta de origem de cada imagem não precisa ser mantida), mais a planilha de conferência. Opcional: gerar um zip por zip de entrada (ver seção 8).

---

## 3. Tipos de documento e regras de extração

### 3.1 DACTE (Documento Auxiliar do CT-e) + canhoto de NF-e — tipo principal

Exemplos reais: transportadora Passaro Transportes. O documento tem:

- Cabeçalho **DACTE** com série, número do CT-e, modelo 57, protocolo, chave de acesso do CT-e, código de barras e QR code.
- Campo **"CHAVES NF-E/CT-E/DC-E"** com a chave de **44 dígitos** da NF-e (impressa em fonte monoespaçada, ex.: `NF-E: 3526114077417900015955001000001109...`).
- Um **canhoto de NF-e** destacável na parte de cima, com o texto "Recebemos de ... os produtos constantes da nota fiscal indicada ao lado" e um quadro **"NF-e Nº 000000104 / Série 001"**.

**O número da NF é o campo `nNF` dentro da chave de 44 dígitos.**

Estrutura da chave (posições com base 1):

| Posições | Tamanho | Campo |
|---|---|---|
| 1–2 | 2 | cUF (UF do emitente) |
| 3–6 | 4 | AAMM (ano e mês de emissão) |
| 7–20 | 14 | CNPJ do emitente |
| 21–22 | 2 | Modelo (55 = NF-e, 57 = CT-e) |
| 23–25 | 3 | Série |
| **26–34** | **9** | **nNF — número da nota fiscal** |
| 35 | 1 | tpEmis |
| 36–43 | 8 | cNF (código numérico) |
| 44 | 1 | DV (dígito verificador) |

Em código (índice base 0): `numero = int(chave[25:34])` → remover zeros à esquerda. Exemplo: `...55 001 000001109 ...` → **1109**.

**Dígito verificador (módulo 11):** percorrer os 43 primeiros dígitos da direita para a esquerda com pesos 2,3,4,5,6,7,8,9,2,3,...; somar `dígito × peso`; `r = soma % 11`; `DV = 0` se `r < 2`, senão `11 − r`. Se o DV calculado for igual ao 44º dígito, a leitura da chave está correta. **Esta é a principal verificação de qualidade do app.**

**Fontes do número, em ordem de preferência:**

1. Chave NF-e do DACTE, com DV válido → confiança **alta**.
2. Número do canhoto ("NF-e Nº …") → usado para confirmar ou, se a chave estiver ilegível, como fonte única.
3. Se as duas fontes existem e **concordam** → confiança **alta**. Se **divergem** → marcar **REVISAR** e registrar os dois números.

**Armadilhas conhecidas (obrigatório tratar):**

- Alguns DACTEs trazem **duas chaves**: uma `CT-E:` (modelo 57) e uma `NF-E:` (modelo 55). **Usar apenas a NF-E**, identificada por `chave[20:22] == "55"`. Não confundir.
- **Não usar o número do CT-e** (campo "NÚMERO" do cabeçalho do DACTE, ex.: `000135603`) nem o "Nº DOCUMENTO" do CT-e carimbado em canhotos de terceiros (ex.: `000.364.671`).
- Pode haver **número manuscrito** sobre o canhoto (ex.: "3248") que não corresponde à NF. A chave impressa prevalece; registrar a divergência na planilha.
- O canhoto pode estar **parcialmente coberto** por adesivo ou borrado; nesse caso usar a chave e marcar "canhoto não conferido".
- Em alguns documentos a **série da NF-e é diferente de 001** (ex.: 005, 003). O número continua sendo os 9 dígitos de `nNF`.
- O CNPJ dentro da chave (posições 7–20) deve coincidir com o CNPJ do **remetente/expedidor** impresso no DACTE quando legível; usar como checagem extra opcional.
- Pode haver **mais de uma NF** no mesmo DACTE: **usar somente a primeira**.

### 3.2 Ordem de coleta (sem chave de NF-e)

Há ordens de coleta de dois layouts, ambas com a etiqueta "COLETA PROGRAMADA — JM Transportadora" colada por cima:

- **Layout A (Farrapos Transportes):** quadro **"Nº Nota Fiscal"** ao lado de "Ordem de Coleta" (ex.: `3842`, às vezes com um apóstrofo de sujeira antes do número). **Não confundir** com o número da própria "Ordem de Coleta" (ex.: 32125).
- **Layout B (Pacific/PL, sistema SSW):** campo **"NOTAS FISCAIS:"** dentro de "MERCADORIA A COLETAR" (ex.: `5432`) e o campo **"OBSERVAÇÕES"** que pode listar várias notas separadas por vírgula (ex.: `45838,45853,45833,45837`). **Usar a primeira nota** da lista (45838). Não confundir com o "NÚMERO" da ordem de coleta (ex.: `004433-4`) nem com o código de barras.

Como essas ordens **não têm chave de 44 dígitos**, não há validação por DV. Elas ficam com confiança **média** quando o OCR e a regra de posição coincidem e **REVISAR** quando há dúvida. Para esses layouts o fallback para o Claude deve ser mais permissivo (ver seção 9).

### 3.3 Outros canhotos de NF-e soltos

Se aparecer uma imagem só com canhoto (sem DACTE), usar o quadro "NF-e Nº …" e/ou a chave de 44 dígitos, se existir.

### 3.4 Regra geral para múltiplas notas

Sempre usar **somente a primeira nota** encontrada. A planilha deve registrar as demais em uma coluna "outras_notas" para consulta.

---

## 4. Regras de nomeação dos arquivos

- Novo nome = **número da NF sem zeros à esquerda** + extensão original em minúsculas. Ex.: `000001109` → `1109.jpg`.
- Caracteres permitidos no nome: **letras, dígitos, espaço, ponto, sublinhado e hífen**. Nenhum outro (sem `&`, `#`, apóstrofo, vírgula, barras, etc.).
- **Duplicatas** (mesma NF em mais de uma imagem): acrescentar sufixo `_2`, `_3` … (ex.: `1109.jpg`, `1109_2.jpg`). Nunca sobrescrever.
- **Imagem sem número identificado:** manter o nome original e marcar **REVISAR**. Opcionalmente colocar essas imagens numa subpasta `_revisar/` dentro do zip final (configurável).
- Séries diferentes com o mesmo número (ex.: NF 104 série 001 e NF 104 série 002) são tratadas como duplicata de nome; a planilha registra a série para o usuário decidir.
- Nunca alterar o conteúdo da imagem; apenas o nome. Renomear sempre trabalhando numa **cópia** (os arquivos originais do usuário não são modificados).

---

## 5. Pipeline de processamento (por imagem)

1. **Carregar** a imagem (de zip em memória/pasta temporária ou do disco).
2. **Corrigir orientação** (EXIF) e, se necessário, detectar rotação de 90/180° (tentar OCR em 0° e, se falhar, 180°).
3. **Recortar a região útil**: na prática, a metade superior da página (~0–55% da altura), pois o resto é branco. Cortar bordas pretas laterais.
4. **Pré-processamento** para OCR: escala de cinza, aumentar contraste/normalizar, remover ruído leve, **corrigir inclinação (deskew)**, redimensionar para ~300 dpi equivalentes (ampliar 1,5–2x se necessário), e tentar **binarização adaptativa** como segunda variante.
5. **OCR local** (Tesseract.js, idiomas `por` + `eng`, tudo offline):
   - Passagem 1: página inteira, para achar a **chave de 44 dígitos** (padrão de dígitos tolerando espaços, pontos e traços) e rótulos como "CHAVES NF-E", "NF-e Nº", "Nº Nota Fiscal", "NOTAS FISCAIS".
   - Passagem 2 (se necessário): OCR só em regiões candidatas (faixa "NF-E:" e quadro do canhoto), com `tessedit_char_whitelist=0123456789` e modos de segmentação de linha única.
6. **Normalizar a leitura**: remover espaços/pontos/traços; corrigir confusões comuns de OCR **somente dentro de sequências numéricas** (O→0, o→0, I/l/|→1, S→5, B→8, Z→2, G→6); manter só dígitos.
7. **Extrair candidatos a chave** (sequências de 44 dígitos; também sequências de 40–48 dígitos para tentar recuperar com janelas deslizantes) e **validar pelo DV**. Se não validar, testar correções de **1 dígito** (substituições plausíveis por confusão visual) e aceitar a que validar por DV e tiver modelo 55.
8. **Extrair o número do canhoto** ("NF-e Nº …") por regex após o rótulo, com normalização.
9. **Decidir** (seção 6). Se não for confiança alta/média suficiente → **fallback Claude** (seção 9).
10. **Renomear** e registrar na planilha.

Processar as imagens em **workers paralelos** (número de núcleos menos 1), com fila, para que 800 imagens terminem em tempo razoável. A interface nunca deve travar.

---

## 6. Níveis de confiança e decisão

| Confiança | Critério |
|---|---|
| **ALTA** | Chave NF-e de 44 dígitos com **DV válido** e modelo 55; ou chave válida **e** canhoto concordando. |
| **MÉDIA** | Só uma fonte, sem DV para validar (ex.: ordens de coleta) mas leitura limpa e regra de posição satisfeita; ou só o canhoto legível (sem chave). |
| **REVISAR** | Nada legível; fontes divergentes; DV inválido sem correção possível; número fora do padrão (ex.: mais de 9 dígitos relevantes) ou resultado do Claude inconsistente. |

O fallback para o Claude é disparado quando o resultado do OCR for **REVISAR**, ou **MÉDIA** em layouts em que a taxa de erro do OCR for alta (configurável). Resultado do Claude também passa pelas mesmas validações (DV da chave, formato).

---

## 7. Leitura de reserva com Claude (API)

- Usada **somente** quando o OCR falha (ver seção 6). O app deve mostrar quantas imagens foram enviadas ao Claude e o custo estimado.
- **Configurações** (tela de preferências):
  - Ativar/desativar o uso do Claude (padrão: ativado, se houver chave).
  - Campo para a **chave da API Anthropic** (guardada localmente e **criptografada** com `safeStorage` do Electron; nunca em texto puro, nunca em log, nunca no repositório).
  - Seleção de modelo: padrão **`claude-sonnet-5-5`** (melhor equilíbrio velocidade/precisão); alternativas `claude-haiku-5-5` (mais barato) e `claude-opus-5-5` (leitura mais forte para scans muito ruins).
  - Limite de imagens por lote enviadas ao Claude (trava de custo) e concorrência máxima (padrão 3–4 requisições simultâneas).
- **Antes de enviar:** recortar a região útil e redimensionar (lado maior ≈ 1600 px, JPEG qualidade ~85) para reduzir custo e latência. Enviar a imagem em base64 no bloco de imagem da Messages API.
- **Prompt de sistema sugerido** (o Claude deve devolver somente JSON):

```
Você extrai dados de documentos de transporte brasileiros escaneados (DACTE/CT-e com canhoto de NF-e, e ordens de coleta).
Objetivo: achar o NÚMERO DA NOTA FISCAL (NF-e).
Regras:
1) Se houver chave de acesso de NF-e de 44 dígitos (campo "CHAVES NF-E/CT-E/DC-E", prefixo "NF-E:", modelo 55), transcreva os 44 dígitos exatamente. Não use a chave do CT-e (modelo 57).
2) Se houver canhoto, transcreva o número do quadro "NF-e Nº" e a série.
3) Em ordens de coleta, use "Nº Nota Fiscal" ou "NOTAS FISCAIS"/"OBSERVAÇÕES". Se houver várias notas, informe todas, na ordem em que aparecem; a primeira é a principal.
4) NUNCA use o número do CT-e, o número da ordem de coleta, o número do protocolo, CNPJ, telefone, nem números escritos à mão que não sejam o campo impresso.
5) Se um dígito estiver ilegível, use "?" no lugar. Não invente dígitos.
Responda APENAS com JSON:
{"tipo":"dacte|ordem_coleta|canhoto|outro","chave_nfe":"44 dígitos ou null","numero_canhoto":"string ou null","serie":"string ou null","numero_ordem_coleta_nf":"string ou null","outras_notas":["..."],"legibilidade":"boa|media|ruim","observacoes":"curto"}
```

- O app **recalcula o DV** da chave devolvida e confere o modelo 55. Se a chave tiver `?` ou DV inválido, tenta correções de 1 dígito e, se ainda assim falhar, marca REVISAR (sem inventar número).
- Tratar erros: timeout, 429 (retry com backoff exponencial), chave inválida (mensagem clara na interface), sem internet (continuar só com OCR e listar o que ficou pendente).
- Privacidade: as imagens contêm dados pessoais (nomes, CPF, endereços). Avisar na tela de configurações que, **quando o Claude está ativado, imagens difíceis são enviadas à API da Anthropic**; só as que o OCR não resolveu.

---

## 8. Saídas

1. **Zip final** (nome sugerido `NFs_renomeadas_AAAAMMDD_HHMM.zip`) contendo:
   - Todas as imagens renomeadas (na raiz) e, opcionalmente, subpasta `_revisar/` com as não identificadas.
   - `conferencia.xlsx` (e/ou `conferencia.csv`).
2. **Planilha de conferência** com as colunas:
   `arquivo_original | novo_nome | numero_nf | serie | fonte (chave / canhoto / ordem_coleta / claude) | confianca | dv_valido | chave_nfe | numero_canhoto | outras_notas | observacao`.
   Linhas REVISAR destacadas.
3. Opcional (configurável): um zip por zip de entrada, mantendo o lote de origem.
4. Botão **"Abrir pasta"** e **"Salvar como…"**. O destino padrão é a pasta Downloads.

---

## 9. Interface do usuário (pt-BR)

- Janela única, simples, moderna.
- **Área de soltar arquivos**: arrastar `.zip`, **várias imagens** e pastas; botões "Adicionar zips", "Adicionar imagens", "Adicionar pasta".
- Lista do lote com contagem total (zips, imagens soltas, total de imagens após extrair).
- Botão **Processar**; barra de progresso geral e contadores: lidas por OCR, enviadas ao Claude, em REVISAR, concluídas. Botão **Cancelar** que interrompe com segurança.
- **Tela de revisão** ao final: tabela com miniatura/visualização ampliada da imagem, número lido, fonte e confiança; campo para **editar o número manualmente** nas linhas REVISAR; botão para aplicar e regerar o zip.
- **Configurações**: chave da API, modelo, ativar Claude, limite de envios, concorrência, destino padrão, política de duplicatas, incluir `_revisar/`.
- Mensagens de erro claras (zip corrompido, imagem ilegível, sem internet, chave inválida).
- Persistir configurações entre execuções (no `userData` do Electron; em modo portable, ao lado do `.exe` ou em `%APPDATA%`, a decidir e documentar).

---

## 10. Desempenho e robustez

- Meta: **800 imagens** processadas sem estourar memória (processar em fluxo, liberar buffers; não manter todas as imagens em RAM).
- Zips grandes (≈200 MB cada, e 4 em sequência): extração em streaming para uma pasta temporária (`app.getPath("temp")`), limpeza ao final.
- OCR em workers paralelos com limite configurável; fallback Claude com concorrência limitada.
- Nunca perder trabalho: salvar um **checkpoint** (JSON) do progresso para retomar em caso de fechamento inesperado.
- Nomes de arquivo com acentos/caracteres estranhos dentro dos zips devem ser tratados sem erro (ler zips com codificação correta).
- Proteger contra **zip slip** (caminhos `../` dentro do zip) e ignorar arquivos que não sejam imagem (`.db`, `__MACOSX`, `Thumbs.db`).

---

## 11. Stack técnica sugerida

- **Electron** + **TypeScript** (processo principal e preload com `contextIsolation: true`, `nodeIntegration: false`, API exposta via `contextBridge`).
- Interface: **React + Vite** (ou HTML/JS simples, a critério; manter leve).
- **electron-builder** com alvo `portable` (Windows x64) → um único `.exe`.
- Bibliotecas: `tesseract.js` (com `por.traineddata` e `eng.traineddata` **empacotados localmente**, sem baixar da internet), `sharp` (pré-processamento; incluir em `asarUnpack` e garantir binário Windows no build), `yauzl` ou `adm-zip` (leitura de zip), `archiver` (criação do zip), `exceljs` (planilha), `@anthropic-ai/sdk`, `p-limit`/`p-queue` (concorrência), `electron-store` (ou arquivo JSON próprio) para configurações.
- Testes: `vitest` (lógica pura: parser de chave, DV, normalização, nomeação, deduplicação).

Estrutura de pastas sugerida:

```
/src
  /main        (janela, IPC, fila, zip, OCR, Claude, saída)
  /preload
  /renderer    (UI)
  /core        (chave.ts, dv.ts, extrair.ts, nomear.ts, confianca.ts — lógica pura e testável)
/resources
  /tessdata    (por.traineddata, eng.traineddata)
/tests
  /fixtures    (NÃO versionar imagens reais; ver seção 15)
/.github/workflows/build.yml
```

---

## 12. Build e entrega no GitHub Actions

- O `.exe` deve ser compilado no **GitHub Actions** (runner `windows-latest`); o usuário **não** compila na máquina dele.
- Workflow `.github/workflows/build.yml`:
  - Gatilhos: `push` em tags `v*` e `workflow_dispatch` (manual).
  - Passos: `actions/checkout`, `actions/setup-node` (Node 20, cache npm), `npm ci`, `npm test`, `npm run build`, `npx electron-builder --win portable --publish never`.
  - Publicar: `actions/upload-artifact` com o `.exe` e, nas tags, criar **GitHub Release** com o `.exe` anexado (`softprops/action-gh-release`).
- Nome do arquivo gerado: `RenomeadorNFs-portable-${version}.exe` (via `artifactName` em `electron-builder`).
- Aviso conhecido: sem certificado de assinatura de código, o Windows SmartScreen mostra "editor desconhecido" na primeira execução ("Mais informações" → "Executar assim mesmo"). Documentar no README. Se no futuro houver certificado, configurar assinatura por *secrets* do repositório.
- Tamanho esperado do `.exe`: ~100–180 MB (Chromium + OCR + dados de idioma). Aceitável.
- **Importante:** o repositório pode ser privado; nesse caso o usuário baixa o `.exe` pela aba Actions (artifacts) ou Releases.

---

## 13. Casos de teste e resultados esperados (dados reais já validados)

As 6 chaves abaixo foram conferidas com o dígito verificador (todas válidas) e devem virar **testes unitários** do parser:

| Chave NF-e (44 dígitos) | nNF esperado | Série |
|---|---|---|
| 35261140774179000159550010000011091098582769 | 1109 | 001 |
| 35261128474949000142550010000058931592381117 | 5893 | 001 |
| 35261142363792000109550010000006671564391150 | 667 | 001 |
| 35261103746938001549550050014663961087930174 | 1466396 | 005 |
| 35261122308169000146550010000001041331562789 | 104 | 001 |
| 35261102777131000105550030000751021623213095 | 75102 | 003 |

Resultados esperados por arquivo (imagens do usuário):

| Tipo | Fonte do número | Nome final |
|---|---|---|
| Ordem de coleta (Farrapos) — "Nº Nota Fiscal" | campo impresso | `3842.jpg` |
| Ordem de coleta (Pacific/PL) — obs. `45838,45853,45833,45837` | primeira da lista | `45838.jpg` |
| Ordem de coleta (Pacific/PL) — "NOTAS FISCAIS: 5432" | campo impresso | `5432.jpg` |
| DACTE Hidro Max | chave NF-e | `1109.jpg` |
| DACTE Traco (canhoto coberto; "3248" manuscrito é ruído) | chave NF-e | `5893.jpg` |
| DACTE Vinicius Mendonca Costa | chave + canhoto (000667) | `667.jpg` |
| DACTE BRS/RI Happy (série 005) | chave + canhoto (001466396) | `1466396.jpg` |
| DACTE Soems (canhoto 000000104) | chave + canhoto | `104.jpg` |
| DACTE Henkel (canhoto borrado; CT-e de terceiro carimbado) | chave NF-e (não a CT-E) | `75102.jpg` |

Testes mínimos além disso: DV inválido com 1 dígito errado → recuperação por correção; chave CT-e (modelo 57) ignorada; duplicatas com sufixo; nome inválido sanitizado; zip com subpastas e arquivos não-imagem; imagem sem número → REVISAR e nome original mantido; múltiplas NFs → primeira.

---

## 14. Critérios de aceite

1. Um `.exe` portable gerado pelo GitHub Actions abre com duplo clique no Windows 10/11 sem instalar nada.
2. Aceita vários zips, várias imagens soltas e pastas no mesmo lote.
3. Para os 9 arquivos de exemplo da seção 13, produz exatamente os nomes esperados.
4. Quando há chave com DV válido, a taxa de erro de número deve ser praticamente nula (qualquer incerteza vira REVISAR, nunca um número chutado).
5. O Claude só é chamado quando o OCR não resolve; sem chave de API ou sem internet o app continua funcionando só com OCR.
6. 800 imagens processadas sem travar a interface nem estourar memória.
7. Zip final + planilha de conferência gerados; originais intactos.
8. Nenhuma credencial ou imagem real versionada no repositório.

---

## 15. Segurança, privacidade e repositório

- As imagens contêm **dados pessoais** (nomes, CPF, endereços, assinaturas). **Não versionar imagens reais** no Git. Se precisar de fixtures, usar imagens sintéticas/anonimizadas ou manter em pasta local ignorada (`.gitignore`: `tests/fixtures/real/`, `*.jpg`, `*.zip`, `*.xlsx` de saída).
- Chave da API: apenas em `safeStorage`; nunca em log, telemetria ou repositório. Sem telemetria no app.
- `contextIsolation` ativo, `nodeIntegration` desligado, CSP restritivo, sem carregar conteúdo remoto na janela.
- Dependências travadas (`package-lock.json`), `npm audit` no CI como aviso.

---

## 16. Fora do escopo (versões futuras)

- Suporte a **PDF** (uma página por documento) e imagens multipágina.
- Leitura direta do **QR code/código de barras** como terceira fonte (o QR do DACTE contém a chave do CT-e, não a da NF-e; só ajudaria no canhoto, se houver código de barras da NF-e).
- Versão para macOS/Linux, assinatura de código, atualização automática.
- Integração com ERP/planilhas para conferir se a NF existe no sistema.
- Cache de resultados por hash da imagem para não reprocessar.

---

## 17. Histórico de decisões da conversa

- O usuário começou pedindo: ler as imagens de um zip, achar o "Número da NOTA FISCAL" em cada uma, **apenas renomear** e devolver o zip.
- Regra definida: **quando houver mais de uma nota, usar somente a primeira**.
- Chave NF-e: o número é extraído dos dígitos 26–34; o número do CT-e **não** é a NF.
- Para 800 DACTEs em 4 zips (~200 cada) com canhoto: identificar pelo DACTE **ou** pelo canhoto, com conferência cruzada e planilha de revisão.
- Preferência do usuário: respostas enxutas — **entregar o arquivo no final sem explicações adicionais**.
- Recomendação de modelo para o trabalho de leitura: **Sonnet 5.5 em esforço médio** (Opus 5.5 só se houver muitos scans difíceis).
- Decisão de arquitetura: **app Electron portable (.exe único)**, OCR local gratuito primeiro, **Claude como reserva** nos casos difíceis, **build no GitHub Actions**.
- Requisito adicionado: além de zips, **aceitar várias imagens de uma vez**.

---

## 18. Prompt para colar no Claude Code

> Pré-requisito: abra o Claude Code dentro do repositório já conectado ao GitHub e deixe este arquivo (`ESPECIFICACAO_APP_RENOMEAR_NFS.md`) na raiz do projeto.

```
Leia por completo o arquivo ESPECIFICACAO_APP_RENOMEAR_NFS.md na raiz deste repositório. Ele é a especificação oficial; siga-o à risca (regras de extração da seção 3, nomeação da seção 4, pipeline da seção 5, confiança da seção 6, Claude como reserva da seção 7, build da seção 12 e casos de teste da seção 13).

Tarefa: construir o aplicativo "Renomeador de NFs" em Electron + TypeScript para Windows, entregue como UM ÚNICO .exe portable (electron-builder, alvo portable), que recebe vários zips, várias imagens soltas e pastas, identifica o número da NF de cada imagem (OCR local com Tesseract.js offline primeiro; Claude via API apenas como reserva quando o OCR não consegue validar), renomeia cada imagem para o número da NF e gera um zip final com todas as imagens renomeadas mais uma planilha de conferência.

Como trabalhar:
1. Primeiro apresente um plano curto (estrutura de pastas, bibliotecas, ordem de entrega) e já comece a executar, sem esperar aprovação.
2. Implemente primeiro o núcleo testável em /src/core (parser da chave de 44 dígitos, cálculo e validação do dígito verificador módulo 11, correção de 1 dígito por confusão visual, extração do número do canhoto, regras das ordens de coleta, nomeação com sanitização e sufixo de duplicatas, níveis de confiança) com testes vitest usando as 6 chaves da seção 13. Rode os testes até passarem.
3. Depois implemente: leitura de zips em streaming (proteção contra zip slip, ignorar arquivos não-imagem), entrada de imagens soltas e pastas, pré-processamento (recorte da metade superior, escala de cinza, contraste, deskew), OCR em workers paralelos, fallback Claude (modelo padrão claude-sonnet-5-5, configurável, com o prompt de sistema da seção 7, redimensionamento antes do envio, retry com backoff, limite de envios por lote e concorrência limitada), geração do zip final e da planilha conferencia.xlsx, checkpoint de progresso.
4. Interface em português do Brasil: área de arrastar e soltar (zips + várias imagens + pastas), botões de adicionar, barra de progresso com contadores, botão cancelar, tela de revisão com edição manual do número nas linhas REVISAR, tela de configurações (chave da API guardada com safeStorage do Electron, modelo, ativar/desativar Claude, limites, destino padrão).
5. Empacote os arquivos de idioma por.traineddata e eng.traineddata em /resources/tessdata para funcionar 100% offline. Garanta que o sharp (ou alternativa) funcione no build do Windows (asarUnpack).
6. Crie o workflow .github/workflows/build.yml (windows-latest, Node 20, npm ci, npm test, build, electron-builder --win portable --publish never, upload-artifact do .exe, e Release com o .exe nas tags v*; também workflow_dispatch). Nome do artefato: RenomeadorNFs-portable-<versao>.exe.
7. Segurança: contextIsolation true, nodeIntegration false, preload com contextBridge, CSP restritivo, sem telemetria, nunca registrar a chave da API em logs. Crie .gitignore que exclua imagens reais, zips, planilhas de saída e tests/fixtures/real.
8. Escreva um README.md em português com: como usar, como configurar a chave da API, como gerar o .exe pelo GitHub Actions e baixar o artefato, e o aviso do SmartScreen (editor desconhecido → Mais informações → Executar assim mesmo).

Regras inegociáveis: nunca chutar número (se não validar, marcar REVISAR); usar só a primeira NF quando houver várias; nunca usar o número do CT-e nem a chave modelo 57; nunca sobrescrever arquivos (sufixo _2, _3); nunca modificar os originais; nomes de arquivo só com letras, dígitos, espaço, ponto, sublinhado e hífen.

Ao terminar: rode os testes, faça commit em uma branch (por exemplo feat/app-renomeador), abra um Pull Request descrevendo o que foi feito e dispare o workflow de build para eu baixar o .exe. Responda de forma enxuta, sem recapitular os passos.
```
