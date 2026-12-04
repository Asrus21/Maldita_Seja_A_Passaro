# Renomeador de NFs

Aplicativo para Windows (um único `.exe` portable, sem instalação) que recebe lotes de imagens escaneadas de
documentos de transporte — **DACTE/CT-e com canhoto de NF-e** e **ordens de coleta** —, identifica o
**número da Nota Fiscal** de cada imagem, **renomeia** a imagem para esse número e devolve **um zip** com todas
as imagens renomeadas e uma **planilha de conferência**.

- **OCR local primeiro** (Tesseract, gratuito e 100% offline — os dados de idioma vão dentro do `.exe`).
- **Claude (API da Anthropic) só como reserva**, para as imagens que o OCR não conseguiu validar.
- A chave de 44 dígitos da NF-e é validada pelo **dígito verificador (módulo 11)**: quando há dúvida, a imagem
  vai para **REVISAR** — o app nunca "chuta" um número.

A especificação completa está em [`ESPECIFICACAO_APP_RENOMEAR_NFS.md`](ESPECIFICACAO_APP_RENOMEAR_NFS.md).

## Baixar o `.exe`

O `.exe` é gerado pelo GitHub Actions (você não precisa compilar nada).

**Download direto (versão mais recente):**
<https://github.com/Asrus21/Maldita_Seja_A_Passaro/releases/latest/download/RenomeadorNFs-portable.exe>

- **Releases** (recomendado): abra a aba **Releases** do repositório e baixe `RenomeadorNFs-portable-<versão>.exe`.
- **Actions**: em **Actions → Build Windows (portable)**, abra a execução mais recente e baixe o artefato
  `RenomeadorNFs-portable` (vem dentro de um `.zip`; extraia o `.exe`).

### Aviso do Windows SmartScreen

O `.exe` não tem certificado de assinatura de código, então na primeira execução o Windows mostra
"O Windows protegeu o computador" / **editor desconhecido**. Clique em **Mais informações → Executar assim mesmo**.

## Como usar

1. Dê dois cliques no `.exe` (a primeira abertura leva alguns segundos, pois o app portable se descompacta).
2. **Arraste** para a janela: vários `.zip`, várias imagens soltas e/ou pastas (tudo junto, se quiser) — ou use
   os botões **Adicionar zips**, **Adicionar imagens**, **Adicionar pasta**. Formatos: JPG, JPEG, PNG, TIF, TIFF, BMP, WEBP.
3. Clique em **Processar**. A barra mostra quantas imagens foram lidas pelo OCR, quantas foram enviadas ao
   Claude, quantas estão em REVISAR e o custo estimado. **Cancelar** interrompe com segurança.
4. Ao final o zip `NFs_renomeadas_AAAAMMDD_HHMM.zip` é salvo na pasta de destino (padrão: **Downloads**).
   Use **Abrir pasta** ou **Salvar como…**.
5. Na **tela de revisão**, as linhas **REVISAR** ficam em amarelo. Clique na miniatura para ampliar, corrija o
   número no campo "Nº da NF" e clique em **Aplicar correções e gerar zip**.

Se o app for fechado no meio de um lote, na próxima abertura aparece a opção **Retomar**.

### O que vai no zip

- As imagens renomeadas na raiz: `1109.jpg`, `45838.jpg`… (número sem zeros à esquerda + extensão original em minúsculas).
- Duplicatas recebem `_2`, `_3`… (`1109.jpg`, `1109_2.jpg`) — nada é sobrescrito.
- Imagens sem número identificado mantêm o nome original (opcionalmente na subpasta `_revisar/`).
- `conferencia.xlsx` (e `conferencia.csv`) com as colunas: arquivo_original, novo_nome, numero_nf, serie,
  fonte, confianca, dv_valido, chave_nfe, numero_canhoto, outras_notas, observacao, lote_origem.

Os arquivos originais **nunca** são alterados: o app trabalha com cópias.

### Regras de leitura (resumo)

| Documento | Fonte do número |
|---|---|
| DACTE | dígitos 26–34 da **chave NF-e** (modelo 55) com DV válido; conferida com o canhoto "NF-e Nº" |
| DACTE com chave CT-e | a chave CT-e (modelo 57) e o número do CT-e são **ignorados** |
| Canhoto solto | quadro "NF-e Nº" |
| Ordem de coleta (Farrapos) | quadro "Nº Nota Fiscal" (não o número da ordem) |
| Ordem de coleta (SSW) | "NOTAS FISCAIS:" ou a **primeira** nota da lista em "OBSERVAÇÕES" |

Várias notas → usa **só a primeira** e registra as demais em `outras_notas`.

**Confiança:** ALTA = chave com DV válido (ou chave + canhoto iguais); MÉDIA = fonte sem DV (ordem de coleta,
só canhoto); REVISAR = nada legível, fontes divergentes ou chave corrigida sem confirmação.

## Configurar a chave da API (Claude)

O Claude é opcional: sem chave (ou sem internet) o app funciona só com o OCR local.

1. Crie uma chave em <https://console.anthropic.com> (menu **API Keys**).
2. No app, abra **⚙ Configurações**, cole a chave em **Chave da API Anthropic** e clique em **Salvar**.
3. Escolha o modelo: **Claude Sonnet 5.5** (padrão), **Haiku 5.5** (mais barato) ou **Opus 5.5** (scans muito ruins).
4. Ajuste o **limite de imagens por lote** (trava de custo) e as **requisições simultâneas**.

A chave é guardada **criptografada** pelo sistema (DPAPI do Windows via `safeStorage` do Electron), nunca em
texto puro e nunca em log. As configurações ficam em `%APPDATA%\Renomeador de NFs\config.json`
(mesmo no modo portable, para não depender da pasta onde o `.exe` está).

> **Privacidade:** as imagens contêm dados pessoais. Com o Claude ativado, **somente** as imagens que o OCR não
> resolveu são enviadas à API da Anthropic (recortadas e reduzidas). O app não tem telemetria.

## Gerar uma nova versão do `.exe`

- **Manual:** aba **Actions → Build Windows (portable) → Run workflow**. O `.exe` fica nos artefatos da execução
  e é publicado na Release `<versão do package.json>` (ex.: `1.0.0`; atualizada se já existir).
- **Release:** altere `version` no `package.json`, faça commit e crie uma tag com a versão (`1.0.1` ou `v1.0.1`):

  ```bash
  git tag 1.0.1 && git push origin 1.0.1
  ```

  O workflow compila no `windows-latest`, roda os testes e publica o `.exe` em **Releases**.

Se o repositório for privado, os downloads (Actions/Releases) exigem login no GitHub com acesso ao repositório.

## Desenvolvimento

```bash
npm ci
npm test            # testes do núcleo (chave, DV, extração, nomeação) e da entrada/saída
npm run typecheck
npm start           # abre o app em modo desenvolvimento
```

Estrutura:

```
src/core      lógica pura e testável (chave, DV, extração, confiança, nomeação)
src/main      processo principal: zips, pré-processamento (sharp), OCR (tesseract.js), Claude, saída, checkpoint
src/preload   ponte segura (contextBridge)
src/renderer  interface (HTML/CSS/TS)
resources/tessdata   por.traineddata.gz e eng.traineddata.gz (OCR offline)
scripts/gerar-amostras.mjs   gera imagens SINTÉTICAS para testar o pipeline
```

Teste de ponta a ponta sem interface (útil para depurar):

```bash
npm run build
npx electron . --processar caminho/lote.zip caminho/pasta --saida caminho/saida
```

**Nunca versione imagens reais** — o `.gitignore` bloqueia imagens, zips e planilhas.
