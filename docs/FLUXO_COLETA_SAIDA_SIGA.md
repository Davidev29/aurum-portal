# Fluxo de coleta de saída pelo SIGA/SEFAZ-CE

> **Status:** vivo · **Data:** 25/12/2026 · **Público:** desenvolvimento, arquitetura e QA ·
> **Fonte de verdade:** `electron/main/dfe/dfe-siga-automatica.ts`,
> `electron/main/dfe/dfe-siga-automatica-worker.ts`,
> `electron/main/dfe/dfe-siga-competencias-runner.ts`,
> `electron/main/dfe/dfe-siga-sessao-fonte.ts`, `electron/main/dfe/siga-api-client.ts`,
> `electron/main/dfe/dfe-siga-coleta.ts`,
> `electron/main/dfe/dfe-siga-xlsx.ts`,
> `electron/main/dfe/repositories/dfe-siga-recuperacao.ts`,
> `electron/main/dfe/dfe-chave-recovery.ts`, `electron/main/dfe/svrs-download-xml-client.ts`,
> `electron/main/dfe/dfe-svrs-consumo.ts`, `electron/main/dfe/dfe-portal-worker.ts` e
> `electron/main/index.ts`.

Este documento descreve como o app coleta chaves de saída no SIGA da SEFAZ-CE, valida cada chave
com *fail-closed*, enfileira a recuperação do XML, ingere o documento no acervo e recupera falhas
com agendamento durável e sessão isolada por certificado A1.

---

## Sumário

1. [Visão geral e escopo](#1-visão-geral-e-escopo)
2. [Elegibilidade e rotação das empresas](#2-elegibilidade-e-rotação-das-empresas)
3. [Agendamento e fila durável](#3-agendamento-e-fila-durável)
4. [Sessão isolada, autenticação e token](#4-sessão-isolada-autenticação-e-token)
5. [Aquisição dos dados no SIGA](#5-aquisição-dos-dados-no-siga)
6. [Parsing e validação fail-closed](#6-parsing-e-validação-fail-closed)
7. [Enfileiramento e documentos](#7-enfileiramento-e-documentos)
8. [Recuperação de XML e verificação de status](#8-recuperação-de-xml-e-verificação-de-status)
9. [Modos de orquestração](#9-modos-de-orquestração)
10. [Recuperação de falhas por classe](#10-recuperação-de-falhas-por-classe)
11. [Observabilidade, auditoria e IPC](#11-observabilidade-auditoria-e-ipc)
12. [Lacunas de calibração e decisões](#12-lacunas-de-calibração-e-decisões)
13. [Referências](#13-referências)

## 1. Visão geral e escopo

O SIGA (Sistema de Interface Guiada à Autorregularização) da SEFAZ-CE (Secretaria da Fazenda do
Estado do Ceará) é a fonte das **chaves de acesso**. O XML não vem do SIGA: a distribuição de
DF-e (Documento Fiscal eletrônico) e o Portal SVRS (Sefaz Virtual do Estado do Rio Grande do Sul)
fornecem o documento completo. Essa separação é uma decisão do dono de 18/12/2026, registrada em
[Portal SIGA CE e NF-e por chave](../knowledge/portal-siga-ce-nfe-chaves.md).

O fluxo cobre duas direções:

- **SAIDA**: NF-e (Nota Fiscal Eletrônica, modelo 55) e NFC-e (Nota Fiscal de Consumidor
  Eletrônica, modelo 65) emitidas pela empresa;
- **ENTRADA**: somente NFC-e (65) endereçada à empresa. A NF-e de entrada já chega pela
  distribuição de DF-e.

Fora do escopo: o caminho DT-e/SIGET (removido em 17/12/2026), o portal CE com captcha (lane
desligada em produção), a importação manual de XML/ZIP e a NFS-e (Nota Fiscal de Serviço
eletrônica), cuja chave não tem 44 dígitos.

```text
electron/main/index.ts (módulo DF-e ligado)
├─ startDfeSigaAutomatico — tick de 6 h, boot de 60 s, até 6 empresas por tick
│  ├─ planejarCompetenciasSiga → dfe_siga_competencias (uma linha por empresa/modelo/mês/direção)
│  └─ processarCompetenciasSiga → executarColetaSiga
│     └─ createSigaSessaoFonte — sessão isolada invisível, certificado A1
│        ├─ listagem JSON /api/v1/.../documentos-fiscais/{nf-e|nfc-e}
│        └─ fallback: exportação XLSX assíncrona em /api/v1/solicitacoes
│     → parseSigaItens/parseSigaXlsx (*fail-closed*)
│     → dfe_chave_jobs (siga-xlsx | siga-xlsx-entrada)
├─ startDfePortalWorker — tick de 2 min, lanes seriais por empresa
│  ├─ portal CE: desligado (enablePortalCe: false)
│  ├─ chaves: DF-e por chave → Portal SVRS → ingestão do XML
│  └─ status: consSitNFe por documento
└─ startOrquestradorWorker — off | shadow (padrão) | on
   └─ shadow materializa casos; on despacha especialistas e assume o agendamento
```

O [ADR 0023](adr/0023-orquestrador-autonomo-coleta-saida.md) registra a decisão do orquestrador
autônomo; [Orquestrador autônomo da coleta de saída](../knowledge/orquestrador-coleta-saida.md)
resume o estado da arquitetura.

## 2. Elegibilidade e rotação das empresas

`listarEmpresasElegiveisSiga` em `electron/main/dfe/dfe-siga-automatica.ts` filtra o cadastro antes
de qualquer chamada ao SIGA. A UF (Unidade da Federação) do cliente decide o portal estadual: sem
UF preenchida, a empresa fica fora, em vez de consultar o portal errado.

| Condição | Regra |
| --- | --- |
| Cadastro | `type === 'PJ'` (pessoa jurídica) e `status === 'active'` |
| UF | `uf` do cliente, em maiúsculas, igual a `CE` |
| Documento | 14 dígitos após remover a pontuação |
| Certificado | ao menos um e-CNPJ vinculado e listável no cofre |
| CNPJ-âncora | `resolveDfeAnchorCnpj` resolve um CNPJ para a empresa |

O parâmetro opcional `companyIds` restringe a coleta às empresas informadas; é o caminho usado pelo
IPC sob demanda. Quando `maxEmpresas` é informado e há mais empresas elegíveis do que o teto, a
ordem vem da sessão SIGA menos recente: a consulta agrupa `max(opened_at)` por `client_id` em
`sessions`, onde `service_id = builtin-siga-sefaz-ce`, e ordena de forma ascendente. Empresa sem
histórico vem primeiro. A produção usa `maxEmpresas: 6`.

A cada empresa elegível, o chamador forma `cnpjsPermitidos` com o conjunto único do CNPJ-âncora e
dos dígitos do documento, desde que sejam 14 dígitos. Esse conjunto é usado pelo parser para
rejeitar chaves de emitente divergente na direção SAIDA. O `resolveCertificateId` da fonte pega o
primeiro certificado vinculado da empresa; quando não há nenhum, a fonte falha com
`siga-certificado-ausente`.

## 3. Agendamento e fila durável

### 3.1 Worker automático

`startDfeSigaAutomatico` mantém uma única instância ativa (`activeStop`), usa *single-flight* e
timers com `unref`. O `stop` aguarda o giro em voo. Os padrões e os valores de produção são:

| Parâmetro | Valor |
| --- | --- |
| `tickMs` | 6 h |
| `bootDelayMs` | 60 s |
| `maxEmpresas` | 6 em produção |
| Teto do runner | `Math.max(elegiveis.length * 4, 8)` |
| Piso entre ticks | `INTERVALO_MINIMO_MS = 30_000` |
| TTL do lease de empresa | `LEASE_TTL_MS = 10 * 60_000` |
| Teto do plano | `MAX_MESES_PLANO = 240` |
| Backoff por competência | 5 min, 15 min, 1 h, 6 h |

O worker substitui a fonte ausente por `createSigaSessaoFonte` quando recebe o gerenciador de
sessões. Ele encerra o giro sem ação, mantendo `tickMs`, quando o módulo DF-e está desligado, o
cofre está bloqueado ou não há fonte. A ausência de fonte é o caso `não-calibrada`.

A cada giro, para cada empresa elegível, o worker chama `planejarCompetenciasSiga` com o mês
corrente (`AAAA-MM`) e cria:

- SAIDA nos modelos `55` e `65`, com `origem: 'automatico'`;
- ENTRADA no modelo `65`, com `origem: 'automatico-entrada'`.

Quando `somentePlanejar` é verdadeiro, o worker registra `dfe.siga_automatica.tick` com
`{ empresas, planejadas, somentePlanejar: true }` e retorna. Caso contrário, chama
`processarCompetenciasSiga`, registra as contagens do resultado e devolve o intervalo até o
próximo giro:

```ts
intervalo = Math.min(tickMs, Math.max(30_000, Date.parse(proximaEm) - Date.now()))
```

Sem `proximaEm`, o intervalo é `tickMs`. Assim, um backoff de 5 min passa a valer 5 min de verdade,
em vez de esperar o teto de 6 h. Erros não derrubam o loop: o giro volta no teto normal.

### 3.2 Fila `dfe_siga_competencias`

A migração v52 cria a tabela; a v55 adiciona `tipo_operacao` e troca a chave única para
`(company_id, modelo, competencia, tipo_operacao)`. Cada linha guarda `status`, `origem`,
`attempts`, `next_retry_at`, `last_error`, `chaves`, `enfileiradas`, `documentadas`, `locked_at` e
`locked_until`. Os status são `pendente`, `executando`, `concluido`, `parcial`, `sem-dados`, `erro`
e `cancelado`.

`planejarCompetenciasSiga` é idempotente: `ensure` não reabre linha existente. Ele itera mês a mês
por `mesesDoPeriodo(periodoIni, periodoFim, 240)` e ignora qualquer competência maior que o mês
corrente. `tiposOperacao` assume `['SAIDA']` quando omitido.

O runner `processarCompetenciasSiga` começa com `recoverStale` (linhas `executando` com lock
vencido voltam a `pendente` e consomem uma tentativa) e `listDue`, que considera linhas `pendente`
sem prazo futuro e linhas `parcial`/`erro` com `next_retry_at` vencido. O padrão de `limite` é 40.
As linhas devidas são agrupadas por empresa.

### 3.3 Execução por empresa

Para cada empresa com linhas devidas, o runner resolve o cliente e o CNPJ-âncora, cria a fonte e
verifica o orçamento durável de recuperação. Cliente ausente, âncora ausente ou fonte indisponível
encerram cada linha como `erro`, com backoff e motivo; a rodada segue para a próxima empresa.

Se `recuperacaoRepo.podeTentar` nega o acesso, `adiarEmpresa` move as linhas abertas para
`proxima_em` sem consumir tentativa, e a empresa entra como `adiadas` no resumo. Quando pode tentar,
o runner toma `withCompanyLease` com TTL de 10 min e renova o lease depois de cada mês.
`competenciasRepo.claim` faz o *compare-and-set* da linha para `executando`; outra lane concorrente
simplesmente não a reivindica.

Cada linha vira uma chamada `executarColetaSiga` com um único mês, um único modelo, a direção da
linha, `manterSessao: true`, `formatoArquivo: 'XLSX'` e a raiz do acervo. A finalização segue estas
regras:

| Situação | `status` | `attempts` | `nextRetryAt` |
| --- | --- | --- | --- |
| Competência igual ou posterior ao mês corrente | `parcial` | 0 | 03:00 do dia seguinte |
| Coleta incompleta (`itens-parcial`, `itens-total-N-sem-chaves`) | `parcial` | 0 | 03:00 do dia seguinte |
| Mês fechado com chaves ou XML importado | `concluido` | 0 | nulo |
| Mês fechado sem chaves e sem XML | `sem-dados` (com o diagnóstico do SIGA em `last_error`) | 0 | nulo |
| Falha comum | `erro` | `attempts + 1` | maior entre backoff da linha e recuperação |
| Seleção de contribuintes vazia, 1ª ou 2ª vez | `erro` | `attempts + 1` | maior entre backoff e recuperação (classe `CONTRATO`, 6 h) |
| Seleção de contribuintes vazia, 3ª conferência | `sem-dados` em todas as linhas abertas | 0 | nulo |

`amanhaCedo` soma 24 h ao instante atual e ajusta a hora local para 03:00; o prazo é gravado em
ISO. O mês corrente nunca é fechado como `concluido`: novas notas continuam chegando. O sucesso de
um mês zera a recuperação da empresa com `registrarSucesso`; o contador `documentadas` recebe
`chaves.length + xmlsImportados`.

`SigaNaoContribuinteError` não encerra o mês na primeira ocorrência: a seleção de contribuintes
pode ficar vazia por sessão não autenticada, atraso da SPA ou clique que não navegou. Cada veredito
consome uma tentativa de todas as linhas abertas da empresa, registra a falha como `CONTRATO` em
`dfe_siga_recuperacao` (6 h) e agenda a próxima conferência. Somente a terceira conferência
independente encerra as linhas como `sem-dados` com o motivo confirmado; um sucesso no meio zera o
ciclo. Outra falha conta uma vez por empresa por rodada em `dfe_siga_recuperacao`, aplica
`mascararSegredos` à mensagem e grava `last_error` com no máximo 300 caracteres.

Ao final de cada empresa, `fonte.encerrar(companyId)` fecha a sessão mantida; falha ao fechar é
ignorada. Se o lease estiver ocupado, o resumo marca `empresa ocupada por outra coleta` e o próximo
giro é em 60 s. Se a fila devida atingir o `limite`, o próximo giro é em 30 s. Quando nada está devido,
`competenciasRepo.proximaRetomada` fornece o menor prazo futuro das linhas retomáveis.

Com `processados > 0`, `erros > 0` ou `adiadas > 0`, o runner emite `dfe.siga_competencias.lote`,
grava a auditoria `dfe.siga_competencias` e publica `dfe:progress` com
`{ origem: 'siga-competencias', ...resumo }`. O resultado devolvido contém `processados`,
`concluidos`, `parciais`, `erros`, `semDados`, `adiadas`, `proximaEm`, `chaves`, `enfileiradas` e
`porEmpresa`.

## 4. Sessão isolada, autenticação e token

O builtin `builtin-siga-sefaz-ce` em `shared/builtins.ts` define a URL base
`https://siga.sefaz.ce.gov.br/ui/`, os domínios permitidos (SIGA, `sefaz.ce.gov.br`,
`*.sefaz.ce.gov.br` e `sso.sefaz.ce.gov.br`), autenticação por certificado ou senha e, por padrão,
certificado. A receita usa o broker Keycloak em `sso.sefaz.ce.gov.br`, com clique único no seletor
`#social-certificado-digital`, e termina em `/ui/selecao-contribuinte`.

A fonte abre uma sessão isolada invisível, dedicada ao cliente e ao certificado:

```ts
sessions.open({
  serviceId: BUILTIN_SERVICE_IDS.sigaSefazCe,
  clientId,
  certificateId,
  authMethod: 'certificate',
  forceNew: true,
  background: true,
  captureAuthorization: true,
  injectScripts: [SIGA_TOKEN_HOOK_SCRIPT],
})
```

`siga-driver.ts` conduz a página em ciclo adaptativo PERCEBER → DECIDIR → AGIR → VERIFICAR. As
fases são `sso`, `broker`, `callback`, `selecao`, `contribuinte`, `downloads` e `desconhecida`; o
alvo é `/ui/contribuinte/<cnpj>/downloads-assincronos`. Os guardrails nunca resolvem captcha, não
pagam DAE, não aceitam termos e não revelam a janela. Lista de contribuintes vazia ou sem o CNPJ
alvo gera `SigaNaoContribuinteError` (`siga-nao-contribuinte`).

O Bearer da SPA é capturado sem criar credencial. O hook `SIGA_TOKEN_HOOK_SCRIPT` roda só no frame
principal, guarda o valor em um slot não enumerável e apenas em memória (`window.__pvSigaToken`),
aceita somente um JWT (JSON Web Token) vivo com `exp` não regressivo e observa apenas chamadas da
mesma origem em `/api/v1` ou a resposta do host `sso.sefaz.ce.gov.br` em
`/protocol/openid-connect/token`. O main replica a captura em `webRequest`, expõe contadores e a
expiração, e reaplica o header nos scripts da coleta; nada disso vai para banco ou log. O hook é
limpo em `pagehide`. `mascararSegredos` remove Bearer, JWT, `access_token`, `refresh_token`,
`id_token`, `session_code`, `JSESSIONID`, `token`, `code` e `Cookie` de mensagens e respostas antes
de virarem diagnóstico.

`esperarAutenticada` aguarda o status `authenticated` por até `authTimeoutMs`; diálogos seguros
são dispensados por `planejarAcaoSiga` (`dispensar-aviso`). Estados `manual` e `error` disparam
limpeza da partição isolada por meio de `limparArmazenamento`, no máximo duas vezes, antes de
falhar com `siga-sessao-nao-autenticada`. `garantirToken` segue uma ordem fixa:

1. com Bearer válido, renova de forma proativa quando `exp` está a 60 s ou menos de expirar;
2. sem Bearer, navega até Downloads e recarrega a rota para reinicializar o Keycloak; se o reload
   cair no SSO, reconduz pelo certificado;
3. espera 8 s pelo token; se não aparecer, limpa a partição, refaz o login e espera 12 s;
4. sem token após a última espera, falha com `siga-sessao-sem-token`.

A fonte nunca chama a API sem Bearer comprovado. Valores padrão de `createSigaSessaoFonte`:

| Parâmetro | Valor |
| --- | --- |
| `authTimeoutMs` / `authPollMs` | 120 s / 2 s |
| `downloadTimeoutMs` / `downloadPollMs` | 2 min / 5 s |
| `maxMeses` / `maxPaginasItens` | 36 / 50 páginas |
| `tokenWaitMs` / `tokenWaitAfterResetMs` | 8 s / 12 s |
| Tentativas de sessão | 2 (`TENTATIVAS_SESSAO`) |
| Recuperações duras da partição | 2 (`MAX_RECUPERACOES_SESSAO`) |

A interface `SigaSessaoFonteDeps` traz um comentário antigo de 5 min para `downloadTimeoutMs`; o
código usa 2 min. O comentário é defasado, não o comportamento.

Quando `manterAberta` é verdadeiro, a fonte guarda uma sessão por empresa em `sessoesMantidas` e a
reutiliza entre competências. Uma falha transitória (`erroTransitorioSiga`, códigos
`siga-sessao`, `siga-contribuinte`, `siga-lista` e `siga-download-timeout`) permite até duas
tentativas somente em sessão não reutilizada; a cache é descartada no erro. `encerrar(companyId)`
fecha a sessão mantida e é idempotente.

## 5. Aquisição dos dados no SIGA

Para cada mês, modelo e direção, `obterMes` executa duas etapas. O fluxo automático sempre pede
`formatoArquivo: 'XLSX'`; a listagem JSON é o caminho preferido para obter chaves.

### 5.1 Listagem por documento (JSON)

A fonte chama `GET /api/v1/unidades/<cnpj-14-digitos>/documentos-fiscais/<nf-e|nfc-e>` com
`size`, `page`, `sort=datEmissao,desc`, `dat-referencia=AAAA-MM` e
`tipo-operacao=SAIDA|ENTRADA`. O CNPJ vai sem pontuação no path da API; a rota da SPA usa o CNPJ
formatado.

`VARIANTES_ITENS` tenta `100/1-based`, `50/1-based`, `10/1-based` e `10/0-based`, nessa ordem. A
primeira variante que responde define o tamanho e a base da paginação; a busca para nas respostas
401, 429 e 503, porque tentar as outras só agravaria o bloqueio. Um 401 renova o Bearer uma vez e
repete a página. A extração usa `maiorListaDeObjetos`, que reconhece `data`, `content`, `itens`,
`items`, `results` e `documentos`, e, na ausência dessas chaves, escolhe o maior array de objetos.
A paginação segue até `maxPaginasItens` (50). Se uma página posterior falhar, a fonte preserva os
itens acumulados e o motivo da falha.

Quando a listagem termina sem falha, `obterMes` devolve um `SigaXlsxArquivo` com `itens`,
`nomeArquivo: siga-<slug>-itens-<periodo>.json` e, quando `totalElements > 0` mas nenhum item foi
extraído, o aviso `itens-total-N-sem-chaves`. Zero itens com total zero não é erro: um mês pode não
ter notas.

### 5.2 Exportação XLSX assíncrona

A exportação é o fallback quando a listagem falha. A fonte tira um snapshot de
`GET /api/v1/solicitacoes?sort=criacao,desc&size=200`, com uma renovação em 401. Falha de lista
nunca vira lista vazia: nesse caso a solicitação é encerrada com `siga-lista-falhou`, para não
confundir um pedido antigo com o novo.

`avaliarSolicitacao` e `casarSolicitacao` reaproveitam pedido existente e não expirado: CNPJ igual
ou de mesma raiz-8, prefixo do período, modelo lido da descrição ou do nome do arquivo (modelo
desconhecido é aceito; modelo diferente é recusado) e direção igual à desejada. Solicitação legada
sem `tipo-operacao` só serve para SAIDA. A expiração vem do campo `expiracao` do SIGA (2 dias).

Sem pedido correspondente, a fonte envia
`POST /api/v1/unidades/<cnpj>/documentos-fiscais/<slug>/download?formato-arquivo=XLSX&tipo-operacao=...&dat-referencia=...`
com corpo `{ descricao }`, no formato `AurumBit - coleta automatica de {entrada|saida} {NF-e|NFC-e}
{periodo}`. Um 401 renova o token uma vez. Resposta síncrona com base64 já devolve os bytes. Em
409, a fonte procura o pedido na fila por até `min(downloadTimeoutMs, 60_000)`; sem correspondência
lança `siga-solicitacao-duplicada` com diagnóstico sem segredos. Quando o formato pedido é XML e a
recusa não é 401 nem 409, a fonte repete a solicitação em XLSX — o coletor detecta o tipo real
pelos bytes, não pela extensão.

O polling verifica a solicitação a cada `downloadPollMs`: pronta baixa
`GET /api/v1/solicitacoes/<id>/download` em base64; em erro lança `siga-solicitacao-falhou`; se
desaparecer da fila, `siga-solicitacao-sumiu`; se vencer `downloadTimeoutMs`,
`siga-download-timeout`. Se a exportação falhar depois de uma listagem parcial, os itens
acumulados voltam com `aviso: itens-parcial (<motivo>)`. Sem itens e sem exportação, a fonte lança
`siga-exportacao-e-itens-falharam`.

### 5.3 Códigos de erro da fonte

| Código | Causa |
| --- | --- |
| `siga-certificado-ausente` | Empresa sem certificado vinculado |
| `siga-nao-contribuinte` | Empresa ausente na seleção do SIGA |
| `siga-sessao-sem-token` / `siga-sessao-nao-autenticada` | Sessão sem Bearer ou sem login |
| `siga-sessao-timeout` / `siga-contribuinte-nao-abriu` | Receita ou rota não concluída |
| `siga-lista-falhou` | Fila de downloads indisponível |
| `siga-exportacao-falhou` | POST recusado |
| `siga-solicitacao-duplicada` | 409 sem pedido correspondente na fila |
| `siga-solicitacao-sumiu` / `siga-solicitacao-falhou` | Pedido cancelado ou em erro |
| `siga-download-timeout` | Arquivo não ficou pronto no prazo |
| `siga-exportacao-e-itens-falharam` | Exportação e listagem falharam |
| `siga-contrato` | Resposta da API fora da forma do cliente tipado (`siga-api-client.ts`, Zod) |

O cliente tipado (`siga-api-client.ts`) valida com Zod toda resposta dos scripts
intra-página antes do uso: forma inesperada vira `siga-contrato` (classe
`CONTRATO`, sem limpar a partição), nunca um cast confiado. Na fila de
solicitações, só sinônimos conhecidos de conclusão baixam o arquivo; status
desconhecido é `desconhecida` e fail-closed (aguarda até o timeout, com o status
bruto no erro).

## 6. Parsing e validação fail-closed

`executarColetaSiga` em `dfe-siga-coleta.ts` começa por `classificarArquivoSiga`, que decide pelo
conteúdo: XML solto começa com `<`; ZIP com `[Content_Types].xml` ou entradas em `xl/` é XLSX; ZIP
de XMLs fora de `xl/` é lote fiscal; qualquer outro caso é `outro`. Arquivo com `itens` já é JSON e
não passa pela classificação.

Lote fiscal entra no acervo por `ingestEmittedBatch(db, rootPath, companyId, files, { consultaCnpj:
cnpj })`, o mesmo caminho validado da importação de emitidas, com assinatura, posse e
idempotência. Na direção ENTRADA o lote não é ingerido pelo SIGA
(`xml-de-entrada-nao-ingerido-pelo-siga`); sem raiz de armazenamento, o arquivo é ignorado com
`xml-do-siga-sem-raiz-de-armazenamento`. O fluxo automático pede XLSX, então o lote fiscal é
apenas uma possibilidade de resposta do backend.

JSON e XLSX passam por `parseSigaItens` e `parseSigaXlsx` em `dfe-siga-xlsx.ts`. Ambos são
*fail-closed*: sem CNPJs permitidos ou sem coluna de chave, lançam `SigaXlsxError`
(`cnpjs-permitidos-ausentes` ou `coluna-chave-nao-encontrada`); XLSX ilegível, sem planilha ou sem
linhas geram `xlsx-invalido`, `xlsx-sem-planilha` e `xlsx-vazio`. A extração recursiva do JSON
varre objetos e reconhece strings de 44 dígitos; números com 15 ou mais dígitos são recusados como
`chave-numerica`, porque perdem precisão. Cada candidato passa pelas mesmas validações do XLSX:

| Regra | Motivo da rejeição |
| --- | --- |
| 44 dígitos | `tamanho` |
| DV módulo-11 sobre os 43 primeiros dígitos | `dv-invalido` |
| Modelo na posição 21–22 igual a 55 ou 65 | `modelo-nao-aceito` |
| Modelo igual ao solicitado na chamada | `modelo-nao-solicitado` |
| Mês da chave entre 01 e 12 | `competencia-invalida` |
| Competência dentro do período pedido | `fora-do-periodo` |
| SAIDA com emitente fora de `cnpjsPermitidos` | `emitente-divergente` |

A situação vem de colunas ou campos com `situacao`, `status`, `condicao`, `cancel`, `deneg` ou
`resultado`, e segue a precedência `cancelada > autorizada > desconhecida > denegada`; conflito
entre duas situações conhecidas gera o diagnóstico `situacao-conflitante`, e cabeçalho repetido no
meio do arquivo gera `cabecalho-repetido-ignorado`. O parser do XLSX detecta dois layouts:

- `indicadores`: cabeçalho com `qtd nf-e emitidas` ou `qtd nf-e emitidas autorizadas`. Só produz
  agregados por mês, tipo e situação, com diagnóstico `sem-coluna-chave`. Esse layout é oráculo de
  conciliação e **nunca** fonte de chaves; a planilha real de Indicadores tem zero chaves;
- `analitico`: exige coluna cujo nome contenha `chave`, procura situação e valor e devolve chaves
  únicas com número, série, situação, valor em centavos e linha de origem.

Os resultados incluem `chavesUnicas`, `ocorrencias`, `duplicadas`, `rejeitadas` (com valor
mascarado) e `diagnosticos`. O XLSX bruto não é persistido; o resumo guarda nome, tamanho e SHA-256
do arquivo. `correlacaoArquivo` devolve os 12 primeiros hexadecimais do SHA-256 para correlação em
log, sem chave completa.

## 7. Enfileiramento e documentos

`executarColetaSiga` percorre os arquivos devolvidos pela fonte e acumula, por modelo, contagens de
chaves únicas, enfileiradas, já existiam, canceladas, denegadas, duplicadas, rejeitadas, XMLs
importados e rejeitados, além de diagnósticos. A sessão é fechada no `finally` quando
`manterSessao` é falso; quando é verdadeiro, o runner a encerra ao fim do lote da empresa.

Para cada chave válida:

1. chave `denegada` conta em `denegadas` e não é enfileirada, pois não tem XML autorizado;
2. chave `cancelada` conta em `canceladas` e segue para a fila;
3. documento já arquivado com `xmlPath` e status fora de `RESUMO`, `AGUARDANDO_CIENCIA` e
   `COLETANDO` conta em `jaExistiam` e não volta à fila;
4. as demais entram em `dfe_chave_jobs` por `chaveJobsRepo.enqueue`, com `origem: 'siga-xlsx'` na
   SAIDA e `siga-xlsx-entrada` na ENTRADA. A chave é normalizada para 44 dígitos e o par
   `(company_id, chave_acesso)` é único.

`enqueue` é idempotente: chave ativa é duplicata, chave em estado de espera ou erro só reabre com
`reabrir: true`, e chave `baixado` permanece baixada. O enfileiramento usa o CNPJ-âncora da empresa;
a proveniência da direção fica em `origem`.

No caminho IPC sob demanda, `runSigaAutomaticoTick` ainda chama `registrarDocumentoPendente` para
cada chave devolvida: `documentsRepo.upsert` cria ou confirma o documento com modelo `55`/`65`,
tipo `NF-e`/`NFC-e`, `emitenteCnpj` e status `CANCELADO` para cancelada, `DENEGADO` para denegada e
`COLETANDO` para as demais. `resolverStatusPersistido` impede que um status terminal regrida. No
caminho automático do runner, esse upsert não acontece: o documento nasce ou é atualizado na
ingestão do XML e nos demais fluxos de documentos; a coleta de chaves grava apenas a linha de
competência e o job.

`SigaFonteNaoCalibradaError` (`siga-fonte-nao-calibrada`) é lançada quando `executarColetaSiga`
recebe fonte ausente: nenhuma chave entra na fila. `runSigaAutomaticoTick` evita a exceção e
devolve `status: 'não-calibrada'` quando não há fonte; o worker, por sua vez, deriva a fonte das
sessões e, sem elas, apenas retorna `tickMs`.

## 8. Recuperação de XML e verificação de status

A fila `dfe_chave_jobs` é drenada por `runChaveRecoveryTick` em `dfe-chave-recovery.ts`, lane do
mesmo worker serial `startDfePortalWorker`. O worker roda a cada 2 min (boot de 60 s em produção),
processa até dez chaves por tick em produção (a janela de 10 consultas/h do SVRS é o limite real e
o lote para ao esgotá-la) e mantém as lanes em série para compartilhar o mesmo certificado A1. O módulo desligado ou o cofre bloqueado encerram o tick sem consumo de tentativa.

O tick repete `reabrirBloqueiosSvrs`, reseta `consultando` mais antigo que 10 min, seleciona
`listDue` com no máximo 5 jobs por execução (teto 50) e toma cada job por *compare-and-set*, com
lease de empresa. `backfillPortalJobsToChaves` e `backfillDocumentosResumoToChaves` migram,
respectivamente, jobs não terminais do portal antigo e documentos próprios com apenas resumo no
acervo, cinco por tick.

O transporte preferido usa um certificado cujo CNPJ difere do emitente da chave (posições 7–20) e
do CNPJ da empresa; sem certificado, o job vira `erro` com backoff. Para CNPJ diferente do emitente
e modelo 55, o app consulta o DF-e por chave, respeitando o backoff de 656 por CNPJ e interrompendo
o lote se a janela estiver aberta. Nota própria (641) e NFC-e (modelo diferente de 55) não passam
pelo DF-e: o Portal SVRS é a via primária por mTLS (autenticação mútua por TLS) com o A1. O mesmo
portal é tentado quando o DF-e devolve `sem-acesso`, `nao-distribuivel` ou `nao-encontrado`. O XML
obtido passa por `ingerirXmlCompletoDfe` e vira documento no acervo.

| Desfecho | Status do job | Retomada |
| --- | --- | --- |
| XML completo arquivado | `baixado` | terminal |
| Evento absorvido da distribuição | `evento` | terminal |
| Resumo (`resNFe`) | `aguardando_ciencia` | 24 h |
| 641, indisponível para o emitente | `sem_acesso` | 48 h |
| Modelo não distribuível | `nao_distribuivel` | 72 h |
| 656 ou bloqueio de IP no SVRS | `bloqueado` | janela compartilhada ou 1 h |
| Não encontrado | `erro` até 3 tentativas, depois `nao_encontrado` | backoff |
| Outro `cStat` | `erro` até 5 tentativas ou classe terminal | `classificarCStat` |

Quando a DF-e é inútil por contrato (nota própria ou modelo ≠ 55), o desfecho do
Portal SVRS `SvrsDownloadXmlResult` (união discriminada em
`svrs-download-xml-client.ts`) decide o status do job — nunca um genérico derivado
do modelo:

| Desfecho do SVRS (via primária) | Status do job | Retomada |
| --- | --- | --- |
| `captcha` | `requer_humano` (`cstat: captcha-svrs`, lote interrompido) | só retomada explícita na Central (seção “Captcha / requer humano”, grupo SVRS) |
| `nao-encontrado` | `erro` até 3 tentativas, depois `nao_encontrado` (`cstat: svrs`) | backoff |
| `sem-acesso` | `sem_acesso` (`cstat: svrs`, motivo do portal em `last_error`) | 48 h |
| `erro` (rede/5xx) | `erro` | backoff curto de tentativa |
| `bloqueado` | `bloqueado` | `bloqueadoAte` real do resultado |

O backoff por tentativa é 1 h, 4 h, 12 h, 24 h e 72 h. Estados de espera longa
(`aguardando_ciencia`, `sem_acesso`, `nao_distribuivel`, `bloqueado`) voltam à fila enquanto
`attempts < 30`. A janela do SVRS é durável: 10 consultas por hora por IP em
`dfe_portal_consumo`, com circuit breaker no processo; o limite oficial não é publicado e a margem
é conservadora.

A lane de status usa `runDfeStatusTick` com `consSitNFe` (consulta de situação da NF-e) e no máximo
20 consultas por tick, com ritmo de 1,5 s. Ela garante linhas a partir dos documentos, recupera
linhas presas, absorve eventos e nunca faz status local regredir quando a SEFAZ confirma
autorização. `processarStatusDoCaso` é o ponto usado pelo orquestrador.

No modo `on`, o orquestrador chama `processarChaveDoCaso` no lugar do tick: ele não escolhe jobs por
`listDue` nem toma lease de empresa, porque o ledger já é o dono do agendamento. A fila continua
sendo o transporte da tentativa.

## 9. Modos de orquestração

`electron/main/index.ts` lê `AURUMBIT_ORQUESTRADOR`: `on`, `off` ou, na ausência da variável,
`shadow`. Tudo o que segue só é ligado quando `dfeModuleEnabled !== false`.

| Modo | SIGA worker | Lanes de chave e status | Orquestrador |
| --- | --- | --- | --- |
| `off` | Planeja e drena | Ativas | Não inicia |
| `shadow` (padrão) | Planeja e drena | Ativas | Materializa casos; não despacha |
| `on` | Só planeja (`somentePlanejar`) | Desligadas | Despacha especialistas |

No modo `on`, `startDfePortalWorker` mantém `enablePortalCe: false`, desliga
`enableChaveRecovery` e `enableStatusCheck` e continua migrando o legado para `dfe_chave_jobs`. O
orquestrador roda com tick de 60 s e boot de 90 s, com `ipPortal: () => null` (orçamento
conservador). `criarEspecialistas` em `orquestrador/adaptadores.ts` liga:

- `coleta-competencias` a `processarCompetenciasSiga`;
- `aquisicao-xml` a `processarChaveDoCaso`;
- `verificacao-status` a `processarStatusDoCaso`;
- reparo de sessão, reparo de contrato, censo de erros, guardião de integridade, reconciliador,
  verificador e sessão SIGA.

O oráculo de conciliação devolve `null`: não há oráculo persistido para provar cobertura. O
despachante materializa casos e retorna o resumo em `shadow` antes de qualquer ação externa; em
`on`, escolhe a ação pela política pura, reserva orçamento por dimensão e grava cada desfecho na
trilha de auditoria encadeada por hash. As tabelas do orquestrador (v56) são `dfe_coleta_casos`,
`dfe_coleta_eventos`, `dfe_erro_censo`, `dfe_orcamentos` e `dfe_leases`.

## 10. Recuperação de falhas por classe

`classificarFalhaSiga` em `dfe-siga-sessao-fonte.ts` é determinística: o código explícito vence o
texto, e o texto decide na ausência de código. As classes são `SESSAO`, `CERTIFICADO`, `CAPTCHA`,
`THROTTLE`, `CONTRATO`, `TRANSIENTE` e `DESCONHECIDO`. Códigos de sessão (`siga-sessao-sem-token`,
`siga-sessao-nao-autenticada`, `siga-sessao-timeout`, `siga-contribuinte-nao-abriu`) viram `SESSAO`;
`siga-certificado-ausente` vira `CERTIFICADO`. HTTP 401/403 e menção a bearer apontam para
`SESSAO`; 429 e "consumo indevido" para `THROTTLE`; 5xx, timeout e rede instável para
`TRANSIENTE`; captcha para `CAPTCHA`; certificado ou e-CNPJ para `CERTIFICADO`; planilha, XLSX,
layout, parse ou exportação para `CONTRATO`.

`dfe_siga_recuperacao` (migração v57, coluna `classe` na v58) guarda por empresa `fase`, `classe`,
`motivo`, `ciclos`, `epoca` e `proxima_em`. Somente `SESSAO` e `CERTIFICADO` avançam a cascata:

| Ciclos consecutivos | Fase | Espera |
| --- | --- | --- |
| 0 | `sadio` | — |
| 1 | `renovando` | 5 min |
| 2 | `reiniciando` | 15 min |
| 3–4 | `reciclando` | 1 h, 6 h |
| 5 ou mais | `estacionado` | 6 h |

As demais classes mantêm os ciclos e têm prazo próprio: `CAPTCHA` estaciona 24 h, `CONTRATO`
estaciona 6 h, `THROTTLE` recicla 1 h, `TRANSIENTE` renova 5 min e `DESCONHECIDO` renova 15 min.
Uma planilha com layout novo não conserta sessão limpando cookies, por isso não escala a cascata.

`podeTentar` libera a empresa quando não há linha ou quando `proxima_em` venceu. `registrarFalha`
faz *upsert* do estado; `registrarSucesso` volta a `sadio`, zera classe e ciclos e abre época nova
quando a empresa sai de `reciclando` ou `estacionado`. Empresa sem linha não cria registro de saúde.
No runner, uma falha por empresa por rodada alimenta o estado, e o prazo efetivo da linha é o maior
entre o backoff da competência e `proxima_em`.

## 11. Observabilidade, auditoria e IPC

Os eventos estruturados do caminho SIGA são:

| Evento | Quando |
| --- | --- |
| `dfe.siga_automatica.tick` | Resumo do tick, com e sem processamento |
| `dfe.siga_automatica.empresa` | Uma linha por empresa, com contagens e diagnósticos |
| `dfe.siga_automatica.nao_contribuinte` / `.failed` | Veredito e falha por empresa |
| `dfe.siga_competencias.lote` | Lote com processados, erros ou adiadas |
| `dfe.siga_competencias.recuperacao` / `.falhou` | Classe, fase, ciclos e prazo da falha |
| `dfe.siga_competencias.nao_contribuinte` | Empresa encerrada como `sem-dados` |
| `dfe.siga.renovacao_sso` / `.sem_token` / `.reinicio_recusado` | Renovação de sessão e token |

Os logs trazem `companyId`, contagens e mensagens mascaradas; não trazem Bearer, cookie, URL com
`session_code` ou chave completa. O diagnóstico de token expõe apenas contadores e expiração.

A trilha de auditoria usa `appendAuditEvent` com encadeamento por hash. O runner grava
`dfe.siga_competencias` com o resumo do lote quando há atividade; o IPC manual grava
`dfe.siga_coleta_manual` com status, modelos, período e contagens por empresa e por modelo. A
auditoria nunca bloqueia o worker: falha ao gravar é capturada no ponto de chamada.

O contrato `IPC.dfe.saidas.sigaRunNow` (`dfe:saidas:sigaRunNow`) aceita um objeto opcional com
`companyId`, `modelos` (`['55' | '65']`, de 1 a 2 itens) e `periodoIni`/`periodoFim` no formato
`AAAA-MM`. O handler exige módulo ativo e gerenciador de sessões; sem sessões, responde
`UNAVAILABLE`. Ele monta a fonte com as sessões reais e o primeiro certificado vinculado, chama
`runSigaAutomaticoTick` e devolve `{ ok: true, ...resultado }`. O resultado traz `status` (`ok`,
`não-calibrada` ou `sem-empresas`), contagens e `porEmpresa`, que alimenta o passo de SAIDA da modal
"Buscar novas notas" em `src/lib/busca-notas.ts`.

`dfe:progress` é o canal de progresso: o runner publica o resumo com `origem: 'siga-competencias'`,
e o worker do portal publica mensagens de etapa do worker fiscal. O painel "Coleta de saída" da
Central assina o canal pelo bridge em tempo real e lê o estado durável por
`dfe:saidas:status` (competências, fila por chave, janela SVRS e ledger do orquestrador); ele
também oferece `dfe:saidas:reabrir` para devolver meses encerrados como `sem-dados` à fila. Cada
veredito de não-contribuinte grava `dfe.siga_veredito_sem_contribuinte` na auditoria com CNPJ,
tentativas e se o veredito foi terminal. O dock de busca mostra o resultado por empresa sem
esperar o tick automático.

## 12. Lacunas de calibração e decisões

> **Atenção.** O que segue descreve incertezas e comentários defasados, não comportamento vigente.
> O marcador `não-calibrada` aparece quando não há fonte derivada das sessões; com sessões, o worker
> instancia a fonte real e tenta a coleta, mas os contratos abaixo ainda precisam de validação
> autenticada ao vivo.

- Os endpoints `/api/v1`, as variantes de paginação, o formato da listagem de itens, o comportamento
  de 409 e a fila de solicitações foram mapeados a partir do bundle público da SPA. A execução
  autenticada de referência é o probe `scripts/spike/siga-xlsx-probe.ts`.
- O layout analítico do XLSX aceita aliases de coluna, mas cabeçalhos, coluna de situação e
  formato de valor da exportação real precisam de confirmação. A planilha de Indicadores
  (`Informações Fiscais - NF-e - Indicadores - 2026.xlsx`) contém apenas agregados e nunca serve
  como fonte de chaves.
- Os dados de calibração ao vivo estão em
  [Calibração da fonte SIGA](../knowledge/siga-calib-gaps.md) e
  [Fonte de token do SIGA](../knowledge/siga-fonte-token.md); o ciclo do Bearer está em
  [Bearer do SIGA](../knowledge/siga-bearer-ciclo.md).
- O modo `on` do orquestrador ainda não tem validação ao vivo; o padrão é `shadow`, e o oráculo de
  conciliação não tem fonte persistida.
- A lane do portal CE com captcha permanece desligada por decisão de 18/12/2026. Jobs antigos
  `dfe_portal_jobs` continuam no banco e são migrados para `dfe_chave_jobs`, cinco por tick.
- A vazão de XML depende do acervo por chave e do limite de 10 consultas/h por IP no SVRS: milhares
  de notas exigem vários dias de app aberto.
- Comentários defasados no código: o cabeçalho de `dfe-siga-automatica.ts` ainda cita
  `dfe_portal_jobs` como destino das chaves e download no portal; a interface
  `SigaSessaoFonteDeps` cita 5 min para downloads onde o código usa 2 min; o comentário do schema
  `dfe_chave_jobs` omite os status `evento`, `aguardando_ciencia`, `sem_acesso`,
  `nao_distribuivel` e `bloqueado`, que o repositório usa.

## 13. Referências

- [Portal SIGA CE e NF-e por chave](../knowledge/portal-siga-ce-nfe-chaves.md)
- [Orquestrador autônomo da coleta de saída](../knowledge/orquestrador-coleta-saida.md)
- [Calibração da fonte SIGA (gaps mapeados)](../knowledge/siga-calib-gaps.md)
- [Fonte de token do SIGA](../knowledge/siga-fonte-token.md)
- [Bearer do SIGA](../knowledge/siga-bearer-ciclo.md)
- [Módulo DF-e](../knowledge/modulo-dfe.md)
- [ADR 0023 — Orquestrador autônomo da coleta de saída](adr/0023-orquestrador-autonomo-coleta-saida.md)
- [Estudo do orquestrador autônomo](estudos/ORQUESTRADOR_AUTONOMO_COLETA_SAIDA.md)
- [Estilo da documentação](ESTILO_DOCUMENTACAO.md)
