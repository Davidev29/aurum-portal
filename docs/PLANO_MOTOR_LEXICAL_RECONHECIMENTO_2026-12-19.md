# Plano — motor lexical de suporte ao reconhecimento de documentos

> **Proposta.** Plano datado de 19/12/2026; nada foi implementado. O estado atual do
> reconhecimento está em
> [Reconhecimento de Documentos](../knowledge/reconhecimento-documentos.md).

> **Status:** proposta · **Data:** 19/12/2026 · **Público:** desenvolvimento, produto e QA
> · **Fonte de verdade:** `src/lib/document-recognition.ts`,
> `electron/main/documents/`, `electron/main/files/handlers.ts`,
> `electron/main/workers/document-extract-worker.ts`

O motor lexical entra no reconhecimento como camada de **conselho**: gera sugestões e
evidências para o Robô e para a Conferência, sem tocar em nenhuma regra que decide
layout, cliente ou obrigação.

## Sumário

1. [Resumo executivo](#1-resumo-executivo)
2. [Estado atual do reconhecimento](#2-estado-atual-do-reconhecimento)
3. [Decisão de arquitetura](#3-decisão-de-arquitetura)
4. [Onde o motor trabalha](#4-onde-o-motor-trabalha)
5. [Contratos, flags e dados](#5-contratos-flags-e-dados)
6. [Invariantes de estabilidade e matriz de falhas](#6-invariantes-de-estabilidade-e-matriz-de-falhas)
7. [Privacidade e segurança](#7-privacidade-e-segurança)
8. [Fases](#8-fases)
9. [Testes e avaliação](#9-testes-e-avaliação)
10. [Riscos e mitigação](#10-riscos-e-mitigação)
11. [Decisões pendentes](#11-decisões-pendentes)
12. [Referências](#12-referências)

## 1. Resumo executivo

- **A decisão não muda.** `templateStructure`, `evaluateTemplate`,
  `RECOGNITION_TIE_EPSILON`, `sameTarget`, `resolveClient` e `describeRecognition`
  continuam sendo o único caminho para reconhecer, marcar ambiguidade ou dizer "sem
  layout". O lexical nunca filtra o probe de decisão.
- **O motor vive no main** (`electron/main/lexical/`) com um núcleo puro em
  `shared/lexical/` (normalização, tokens, trigramas, escore). Para o reconhecimento
  ele usa **índices em memória**, sem tabela nova e sem migração. O FTS5 do SQLite
  fica reservado para os acervos persistidos (busca do DF-e, auditoria), fora deste
  plano.
- **O primeiro ganho é a passada única de extração.** Hoje cada lote de 160 âncoras
  re-extrai o PDF inteiro no worker; um cache de curta duração no main reduz isso a
  uma extração por documento e é pré-requisito para o lexical ler o texto sem
  atravessar o IPC.
- **O lexical entra em quatro apoios**: molde parecido em `no-layout`/`ambiguous-layout`,
  candidatos de cliente em "Cliente não identificado/ambíguo", sugestão de papel e de
  molde duplicado no Robô, e casos parecidos (opcional, com go/no-go).
- **Zero migração de banco em F0–F5.** Nenhum texto de documento é persistido, nem
  volta ao renderer.

## 2. Estado atual do reconhecimento

| Etapa | Onde vive | O que acontece hoje |
| --- | --- | --- |
| Orquestração | `src/lib/document-recognition.ts` (`recognizeDocument:318`) | Roda no renderer; planeja, sonda, avalia e decide em etapas puras |
| Planejamento | `templateStructure:130` | Molde ativo, ao menos 1 âncora de identidade, sem CNPJ/competência/razão social duplicados |
| Sondagem | `recognizeDocument:338-401` | Agrupa layouts por `layoutSignature`; lotes de 160 âncoras (contrato aceita até 200 em `shared/contracts.ts:1199`), com nomes sintéticos `p{grupo}_{índice}` |
| Extração | `templates:extractPreview` (`electron/main/files/handlers.ts:1280`) | Cada lote chama o adaptador; o worker `document-extract-worker.ts` reabre o PDF, monta `pages: PageText[]` e devolve só `{ values, confidence }` |
| Avaliação e decisão | `evaluateTemplate:180`, `resolveClient:282`, `recognizeDocument:406-468` | Escore determinístico; empate a menos de 40 pontos vira `ambiguous-layout`; sem identidade lida vira `no-layout` |
| Sugestão de âncoras | `templates:suggestAnchors` (`handlers.ts:1274`), `anchor-suggestions.ts` | Extrai rótulos da página para o operador marcar no Robô |
| Papel no Robô | `robot-wizard.ts` (`roleForNewAnchor:95`, `roleOfAnchor:150`) | Papel decidido pela etapa e pelos campos já marcados; nunca por texto |

Fatos que delimitam o desenho:

1. **O texto já é extraído inteiro** em toda chamada de extração; o worker monta
   `pages` de todas as páginas e depois descarta. Como o contrato devolve só os hits,
   cada lote de âncoras paga uma nova extração.
2. **Documento sem camada de texto não tem o que indexar.** O worker devolve
   `pages: []` e o aviso "Imagem sem OCR local - nenhum texto extraído"
   (`document-extract-worker.ts:117-125`). O lexical não promete cobertura aí.
3. **A identidade das âncoras é texto ou geometria.** `anchorText` e `fieldName`
   existem no molde; o texto de página já está normalizado em
   `anchor-suggestions.ts:102` (NFD, sem acento, minúsculo, espaço simples).
4. **Os moldes são poucos e mudam por mutação no main.** `document_templates` guarda
   `anchors`, `layoutSignature` (hash do texto-âncora + regime, nunca valores
   extraídos), `version`, `active` e `updatedAt`; toda mutação (`create:1073`,
   `update:1125`, `delete:1134`, `replicate:1249`) já emite `templatesChanged`.

## 3. Decisão de arquitetura

### 3.1 Onde o motor mora

| Camada | Caminho | Papel |
| --- | --- | --- |
| Núcleo puro | `shared/lexical/` | `normalize`, `tokenize`, `trigram`, `score` (BM25 simples com teto), `rank` determinístico. Sem Electron, sem banco |
| Motor no main | `electron/main/lexical/` | Índices em memória (`TemplateIndex`, `ClientIndex`, e `CaseIndex` só na F6), `ExtractionCache`, handlers IPC |
| Consumo no renderer | `src/lib/` + Conferência + Robô | Funções puras para cliente (`clients` já está no renderer) e exibição das sugestões |

O núcleo em `shared` permite o mesmo cálculo no main e em testes puros no renderer. O
motor do main é fino: constrói índices a partir do que já existe no banco e os
invalida nas mutações de molde; não cria fonte de verdade nova.

### 3.2 Por que índice em memória, não FTS5, no reconhecimento

- O corpus do reconhecimento é pequeno: dezenas a centenas de moldes, algumas centenas
  de clientes. Um índice invertido em memória responde em milissegundos e é
  reconstruível a partir do banco a qualquer momento.
- Sem tabela virtual, sem trigger, sem migração: não há índice que possa divergir do
  banco nem schema a reverter.
- O FTS5 do SQLite continua sendo o motor para acervos grandes e persistidos (documento
  do DF-e, motivos de erro, auditoria), com o mesmo núcleo de normalização e escore. Um
  motor, dois armazenamentos conforme o corpus.

### 3.3 Por que o ranking não filtra a decisão

Depois da passada única (F1), sondar todas as âncoras é varredura em memória sobre
`pages` já extraídas; a parte cara (abrir e ler o PDF) acontece uma vez. Filtrar
moldes por ranking traria risco de falso "sem layout" sem ganho real de custo. Fica
registrado como **não fazer agora**: um pré-filtro só entraria após prova em sombra com
recall de 100% no corpus e fallback para o probe completo.

### 3.4 O que é o motor adequado

- **Normalização** igual à de `anchor-suggestions.ts` (NFD, remove diacríticos,
  minúsculas, colapsa espaços). O núcleo define a sua e um teste fixa a equivalência;
  `normalizeDfeSearchText` e `normalizeText` não são alterados na F2.
- **Tokens** alfanuméricos com hífen e barra quebradiços, números preservados como
  token; lista de paradas mínima e fixa ("de", "da", "do", "para", "com").
- **Trigramas** para rótulo curto e ruído de OCR (uma letra faltando, trocada), sem
  aplicar a números longos (CNPJ, chave, competência), que têm parser próprio.
- **Escore BM25 simples** com peso por campo: `anchorText` peso 3; `fieldName`, nome do
  molde e obrigação peso 1. `pages` limitado por teto de páginas e de tokens.
  Desempate fixo: escore, nome do molde, `id` (ordem de código, nunca
  `localeCompare`).
- **Evidência**: os termos/rótulos que casaram, para a UI mostrar "casou:
  'COMPETÊNCIA', 'GUIA ISS'".
- **Orçamento duro**: se o cálculo passar do tempo-alvo ou do teto de tokens, a
  resposta é lista vazia — sugestão é acessório, nunca bloqueia a Conferência.

## 4. Onde o motor trabalha

| Ponto | Entrada | Saída | Efeito na decisão |
| --- | --- | --- | --- |
| Passada única (F1) | `stagingPath` + lote de âncoras | `pages` em cache + `extractAnchorHits` no main | Nenhum; mesmos hits |
| Molde parecido (F3/F4) | `stagingPath` + índice de moldes ativos | Top 3 moldes com escore e termos | Nenhum; só sugestão em `no-layout`/`ambiguous-layout` |
| Cliente provável (F4) | `clients` + nome lido/candidato | Top 3 clientes com escore | Nenhum; separado de `ClientResolution` |
| Apoio ao Robô (F5) | Texto da âncora/rótulo + moldes existentes | Papel provável, `fieldName` sugerido, molde quase igual | Nenhum; operador confirma; `roleForNewAnchor` intocado |
| Casos parecidos (F6) | Assinatura de identidade do documento | Top 3 documentos já classificados | Nenhum; opcional, com go/no-go |

Fluxo de dados proposto:

```
renderer   recognizeDocument (decisão, inalterado)
              │  extractPreview em lotes            │ recognition:* (aditivo, opcional)
              ▼                                      ▼
main       ExtractionCache (pages em memória) ──► lexical
              │                                     ├─ TemplateIndex (moldes ativos)
              ▼                                     ├─ ClientIndex (função pura no renderer)
worker     pdfjs → pages → hits                     └─ CaseIndex (F6)
```

Detalhe da passada única (F1): um adaptador `ExtractionCache` envolve o
`ExtractionAdapter` já existente. Na primeira chamada de um `stagingPath`, delega ao
worker e guarda `pages`; nas chamadas seguintes, roda `extractAnchorHits` (a mesma
função do worker) sobre as páginas em cache. Chave = `stagingPath` validado, com
descarte em TTL curto, limite de entradas e de caracteres, e invalidação em
cancelamento/descarte do staging. Nunca grava em disco.

## 5. Contratos, flags e dados

- **Contrato aditivo** em `shared/contracts.ts`: `recognition:rankTemplates` (pede
  `stagingPath`; devolve `enabled`, lista de `{ templateId, score, matched }`, `tookMs`)
  e, se preciso, `recognition:similarCases`. `templates:extractPreview` mantém o
  contrato atual; o renderer continua recebendo apenas hits.
- **Sugestão de cliente no renderer**: função pura em `shared/lexical/` sobre a lista
  `clients` que o dropzone já possui; sem IPC novo.
- **Flag por ambiente no main**: `AURUMBIT_RECOGNITION_LEXICAL=off|shadow|advisory`
  (padrão `off` na F3; `advisory` na F4). Desligada, os handlers devolvem
  `enabled: false` e a UI não mostra sugestão. Kill-switch sem migração e sem release.
- **Sem migração de banco em F0–F5.** `TemplateIndex` lê `document_templates` e
  `obligations`; invalida quando os handlers de molde escrevem e confere `updatedAt` +
  contagem no acesso como salvaguarda. `CaseIndex` (F6) é a única fase que pode pedir
  armazenamento próprio, e só depois de aprovado.
- **Auditoria**: o caminho de reconhecimento continua somente leitura; sugestão não
  gera evento de auditoria. Log opcional de desenvolvimento registra só contagens e
  tempo (`recognition.rank`), nunca texto.

## 6. Invariantes de estabilidade e matriz de falhas

Invariantes que valem em todas as fases:

1. **Paridade de decisão.** Para a mesma entrada, `RecognitionOutcome` é idêntico com o
   motor desligado, em sombra ou em conselho.
2. **Fail-safe.** Falha, estouro de tempo ou índice vazio devolvem "sem sugestão"; o
   caminho atual continua inteiro. Cache ausente cai na extração normal.
3. **Sem vazamento de texto.** `pages` não cruza IPC, não vai para banco, disco ou log.
4. **Determinismo.** Normalização, tokens, trigramas, escore e desempate não dependem
   de ordem de `Map`, relógio, locale ou aleatoriedade.
5. **Custo limitado.** Tetos de páginas, tokens, caracteres em cache, entradas e tempo
   de ranking; nada cresce sem limite.
6. **Regras intocadas.** Nenhuma mudança em `templateStructure`, `evaluateTemplate`,
   `RECOGNITION_TIE_EPSILON`, `sameTarget`, `resolveClient`, `describeRecognition` ou
   nos selos da fila de conferência.
7. **Sem regressão de contrato.** `templates:extractPreview` continua com o mesmo
   schema e os mesmos hits; nenhum handler novo aceita busca genérica.

| Falha | Efeito | Recuperação |
| --- | --- | --- |
| Flag desligada | Sem sugestão | Caminho atual |
| Erro ou estouro no ranking | Sem sugestão | Caminho atual |
| Cache vazio ou expirado | Nova extração no worker | Caminho atual |
| PDF só imagem | `pages: []`, sem sugestão | Reconhecimento segue e reporta o que já reporta |
| Molde sem `anchorText` | Indexa por nome e `fieldName` | Ranking mais fraco; não quebra |
| `stagingPath` inválido | Erro de contrato igual ao de hoje | Nenhuma mudança |
| Muitos moldes | Indexa todos; orçamento corta se exceder | Sugestão vazia |

## 7. Privacidade e segurança

- O texto extraído fica em memória do main apenas durante a sessão de reconhecimento,
  com TTL curto; não existe índice persistido de páginas.
- O que entra nos índices: texto das âncoras e nomes de molde/obrigação (já no banco),
  nomes de clientes ativos (já no banco) e, na F6, somente a assinatura derivada de
  campos de identidade — nunca o corpo do documento.
- O handler novo recebe apenas `stagingPath` validado pelo mesmo schema de caminho
  seguro usado hoje e devolve IDs de molde, escore e termos de âncora; não devolve
  texto do documento nem trecho de página.
- Sem dependência nova: o núcleo é TypeScript puro; FTS5 só entra na F6/busca do DF-e.
- Nada de embeddings, LLM, OCR ou resolução de captcha neste plano.

## 8. Fases

| Fase | Entrega | Critério de saída |
| --- | --- | --- |
| **F0 — Base e fixtures** | Medir extrações por documento, tempo p50/p95 e montar corpus dourado (moldes reais + PDFs sintéticos com acento, CNPJ formatado, competência e ruído de OCR); congelar desfechos do código atual | Baseline registrada; nenhuma mudança de produto |
| **F1 — Passada única** | `ExtractionCache` no main; TTL, LRU, invalidação em cancelar/descartar; testes com adaptador falso | 1 extração por documento independente do número de lotes; hits e desfechos idênticos aos dourados; memória limitada |
| **F2 — Núcleo lexical puro** | `shared/lexical/`: normalização, tokens, trigramas, BM25 com evidência e desempate; testes de unidade e orçamento | Testes verdes, determinismo provado, tempo dentro do alvo |
| **F3 — Índice de moldes e sombra** | `TemplateIndex` no main; IPC `recognition:rankTemplates`; modo `shadow` chama o ranking depois do reconhecimento só para medir (log de contagens, sem texto) | Recall medido no corpus; p95 do ranking no alvo; zero divergência de decisão; flag `off` = caminho atual |
| **F4 — Sugestões visíveis** | "Parece com o molde X (casou: …)" em `no-layout`/`ambiguous-layout`; candidatos de cliente em não identificado/ambíguo; testes de componente e acessibilidade | `RecognitionOutcome`, `describeRecognition` e selos inalterados; sugestão não altera fila nem protocolo |
| **F5 — Apoio ao Robô** | Sugestão de papel e de `fieldName` por dicionário lexical; aviso de molde quase duplicado; função pura sobre os moldes já carregados | `roleForNewAnchor`, `validateWizard` e o passo do wizard intocados; operador confirma tudo |
| **F6 — Casos parecidos** | Go/no-go após dados da F4; assinatura de documentos já classificados; índice próprio ou em memória | Aprovação de privacidade e de produto; nunca vira decisão automática |

Cada fase é reversível por revert do próprio PR e pela flag. Nenhuma fase depende de
outra além da anterior.

## 9. Testes e avaliação

- **Núcleo** (`tests/unit/lexical-*.test.ts`): acento, caixa, pontuação, número,
  trigrama com letra faltando/trocada, termo vazio, documento gigante, determinismo em
  ordem diferente de entrada, evidência.
- **Paridade** (estende `tests/unit/document-recognition.test.ts`): rodar os dourados
  com o motor ligado/desligado e comparar `RecognitionOutcome` campo a campo.
- **Cache** (`tests/unit/extraction-cache.test.ts`, no main com adaptador falso):
  três lotes = uma chamada ao adaptador; mesmos hits; expiração; invalidação;
  concorrência no mesmo `stagingPath`; teto de memória.
- **Sugestões** (`tests/unit/recognition-suggestions.test.ts`): cliente por trigrama;
  `no-layout` sugerindo molde; sugestão nunca preenche `templateId`/`clientId` do item.
- **Robô** (`tests/unit/robot-wizard.test.ts`): sugestão de papel não sobrepõe
  `roleForNewAnchor`; molde duplicado só avisa.
- **Conferência** (`tests/unit/conference-queue.test.ts`): selos e mensagens não mudam
  por causa de sugestão.
- **Carga**: 100+ moldes, 2.000 âncoras e documento de 50 páginas dentro do orçamento;
  `npm run verify` como portão.

Indicadores para decidir se o motor fica ligado: extrações por documento (F1), tempo
p50/p95 do reconhecimento, tempo p95 e memória do ranking, recall dos moldes
verdadeiros no top 3 do corpus dourado e taxa de aproveitamento das sugestões na
Conferência (aceite do operador em sessão de QA). Critério de reprovação: qualquer
divergência de decisão ou sugestão que piore a taxa de acerto do operador.

## 10. Riscos e mitigação

| Risco | Mitigação |
| --- | --- |
| Sugestão enviesar o operador para o molde errado | Rótulo "sugestão", evidência explícita, nunca pré-seleciona protocolo; decisão segue do reconhecimento |
| OCR ruim gerar trigramas falsos | Trigrama é só desempate/evidência; escore exige token exato; orçamento corta ruído |
| Cache segurar texto além do necessário | TTL curto, limite de caracteres, invalidação em cancelar/descartar, sem disco |
| Índice de moldes divergir do banco | Invalidação nas mutações + conferência de `updatedAt`/contagem a cada acesso |
| Flag ligada em produção sem calibragem | `off` por padrão; `shadow` antes de `advisory`; rollback sem migração |
| Escopo crescer para "IA que classifica" | Invariante 1 e 6: nenhum modelo decide; F6 tem go/no-go explícito |

## 11. Decisões pendentes

1. Orçamento aceitável de memória e tempo (proposta: texto em cache ≤ 8 MB por
   sessão, ranking ≤ 50 ms, top 3).
2. Na F4, a sugestão "parece com o molde X" é só informativa ou abre o Robô com o
   arquivo (proposta: informativa nesta fase)?
3. Na F6, aceita-se derivar assinatura de campos já lidos (cliente, obrigação,
   competência, CNPJ) para buscar casos parecidos, ou só em memória por sessão?
4. O núcleo `shared/lexical` já nasce para o DF-e (busca e agrupamento de erros) ou o
   reuso fica para depois do reconhecimento estabilizado (proposta: depois)?

## 12. Referências

- [Reconhecimento de Documentos](../knowledge/reconhecimento-documentos.md)
- [Estudo do módulo de arquivos e automação](ESTUDO_MODULO_ARQUIVOS_AUTOMACAO.md)
- [Plano de implementação do módulo de arquivos](arquivos/PLANO_IMPLEMENTACAO.md)
- [ADR 0009 — Arquivos e automação documental](adr/0009-arquivos-automacao-documental.md)
- [Estilo da documentação](ESTILO_DOCUMENTACAO.md)
