# QA e compliance — API reverse SIGA para coleta de notas fiscais

> **Status:** proposta · **Data:** 27/12/2026 · **Público:** desenvolvimento, QA e compliance ·
> **Fonte de verdade:** `docs/FLUXO_COLETA_SAIDA_SIGA.md`, `knowledge/portal-siga-ce-nfe-chaves.md`,
> `knowledge/siga-calib-gaps.md`, `knowledge/siga-bearer-ciclo.md`, `knowledge/siga-fonte-token.md`

Proposta de seção de QA e compliance para o plano de criar uma API reverse do SIGA
(Sistema de Interface Guiada à Autorregularização) da SEFAZ-CE, usada como fonte de
chaves de acesso das notas fiscais de saída. A API reverse substitui a sessão
invisível do navegador por um cliente HTTP tipado gerado a partir do tráfego real do
portal, mantendo o invariante *fail-closed* e a cadeia de auditoria existente.

---

## Sumário

1. [Escopo e premissas](#1-escopo-e-premissas)
2. [Portais e concorrência alvo](#2-portais-e-concorrência-alvo)
3. [Estratégia de testes](#3-estratégia-de-testes)
4. [Cenários críticos](#4-cenários-críticos)
5. [Critérios de saída (go/no-go)](#5-critérios-de-saída-go-no-go)
6. [Evidências necessárias](#6-evidências-necessárias)
7. [Riscos de não-teste e gaps atuais](#7-riscos-de-não-teste-e-gaps-atuais)
8. [Matriz de rastreabilidade](#8-matriz-de-rastreabilidade)
9. [Recomendação](#9-recomendação)

---

## 1. Escopo e premissas

A API reverse SIGA tem como objetivo expor, em um cliente HTTP tipado (TypeScript,
gerado via `reverse-api-engineer`), os endpoints já mapeados do SIGA:

- `GET /api/v1/unidades/{cnpj}/documentos-fiscais/{nf-e|nfc-e}` (listagem por
  documento, paginação);
- `POST /api/v1/unidades/{cnpj}/documentos-fiscais/{modelo}/download`
  (exportação assíncrona XLSX/XML);
- `GET /api/v1/solicitacoes` e `GET /api/v1/solicitacoes/{id}/download`
  (fila e download);
- `GET /api/v1/unidades/{cnpj}/documentos-fiscais/{modelo}/resumos/eventos`
  (resumo/indicadores, oráculo de conciliação).

Premissas que condicionam esta seção:

1. A API reverse **não** cria um servidor central: o cliente roda no processo
   `main` do Electron, com o mesmo cofre A1 e a mesma partição isolada por
   cliente+certificado (ADR 0003).
2. O Bearer do SIGA é emitido pela SPA Keycloak e observado no `main`; o cliente
   HTTP nunca cria, renova ou persiste token (ver `knowledge/siga-bearer-ciclo.md`).
3. A coleta continua *fail-closed*: sem Bearer válido, sem chamada à API; sem
   fonte calibrada, o tick não roda.
4. O XML não vem do SIGA: a fonte de chaves é o SIGA e o XML vem do Portal SVRS
   por mTLS (decisão do dono de 18/12/2026).
5. O XLSX real de Indicadores não é commitado e não serve como fonte de chaves;
   a fixture versionada é XLSX sintético com chaves fake de DV válido.

## 2. Portais e concorrência alvo

**Portais alvo:**

| Portal | Papel na coleta | Limite conhecido |
| --- | --- | --- |
| SIGA CE (`siga.sefaz.ce.gov.br`) | Fonte de chaves de saída (NF-e 55, NFC-e 65) | Bearer Keycloak, partição isolada, 2 dias de expiração da solicitação XLSX |
| Portal SVRS (`dfe-portal.svrs.rs.gov.br`) | Download do XML por chave, mTLS com A1 | 10 consultas/h por IP (janela durável `dfe_portal_consumo`) |
| SSO Keycloak (`sso.sefaz.ce.gov.br`) | Emissão/renovação do Bearer | Desafio humano quando sessão persistida expirada |

**Concorrência alvo:**

- 6 empresas por tick (`maxEmpresas: 6`), com rotação pela sessão SIGA menos recente;
- 1 sessão SIGA por empresa por tick (`manterAberta`), fechada no `finally`;
- 1 A1 por vez por empresa (lease `dfe-company-lease`, TTL 10 min);
- 10 downloads SVRS por hora por IP (circuit breaker no processo + durável);
- 5 jobs por execução de `listDue` (teto 50), 10 chaves por tick na lane de chaves.

Pergunta em aberto para o dono: a API reverse deve manter a sessão invisível
como fallback quando o cliente HTTP falhar (desafio humano no SSO), ou falhar
fechado e agendar retry? Recomendação: manter fallback por 1 release, com
telemetria separada, para não perder cobertura durante a calibração.

## 3. Estratégia de testes

### 3.1 Camadas

| Camada | Ferramenta | Escopo | Comando |
| --- | --- | --- | --- |
| Unitário | Vitest | Parser, validação DV, Zod, idempotência, classificação de erro, token-state, lease CAS | `npm test` |
| Integração | Vitest + SQLite real | Repositórios, migrações v52–v72, orquestrador, reconciliador | `npm test` |
| Stress | Vitest (config stress) | Volume 20k, paginação 20k, soak do orquestrador | `npm run test:stress` |
| Liveness | Vitest (stress) | Soak 72 h, 100% resolvido, limbo por tick | `npm run test:liveness` |
| E2E | Playwright + Electron real | Fluxo completo com sessão SIGA, download SVRS | `npm run test:e2e` |

### 3.2 Convenções de teste para a API reverse

1. Toda chamada HTTP do cliente gerado passa por um transporte injetável
   (`fetchImpl`), nunca `global fetch`, para permitir mock determinístico.
2. Fixtures HAR reais são **sanitizadas** antes de serem versionadas: remover
   `Authorization`, `Cookie`, `JSESSIONID`, `session_code`, `code`,
   `access_token`, `refresh_token`, `id_token`, CNPJ completo (mascarar dígitos)
   e chave de acesso (substituir por fake DV-válido).
3. Nenhum teste toca o portal real em CI: usar servidor HTTP local (msw ou
   `http.createServer`) com respostas gravadas. Testes ao vivo ficam em
   `scripts/spike/` e são executados sob demanda com certificado real.
4. Toda asserção de segurança usa `expect(...).toThrow()` com código estável
   (ex.: `siga-contrato`, `siga-sessao-sem-token`), nunca mensagem livre.
5. Testes de concorrência usam `Promise.all` com N lanes e verificam
   invariantes após a barreira, não ordem de execução.

### 3.3 Gates de CI

- `npm run verify` (typecheck + lint + format:check + unitários) bloqueia merge.
- `npm run test:stress` roda em CI com timeout 180 s por teste.
- `npm run test:liveness` roda em passo dedicado com `if: always()`.
- E2E (`npm run test:e2e`) roda em pipeline separado, com build prévio, e exige
  certificado de teste no cofre (secret de CI).
- Cobertura mínima para o módulo `dfe/siga-api-client` e `dfe-siga-sessao-fonte`:
  ≥ 80% de linhas e 100% dos ramos de erro tipado.

## 4. Cenários críticos

### 4.1 Coleta por competência

| ID | Cenário | Pré-condição | Passos | Resultado esperado |
| --- | --- | --- | --- | --- |
| QA-REV-001 | Mês fechado com chaves | Empresa CE ativa, certificado vinculado, competência 2026-11 concluída | Rodar `processarCompetenciasSiga` para 2026-11 | Status `concluido`, `chaves > 0`, `enfileiradas = chaves válidas`, auditoria `dfe.siga_competencias` gravada |
| QA-REV-002 | Mês corrente nunca fecha | Competência = mês atual | Rodar coleta | Status `parcial`, `nextRetryAt` = 03:00 do dia seguinte, `attempts = 0` |
| QA-REV-003 | Mês sem notas | SIGA devolve 0 itens, total 0 | Rodar coleta | Status `sem-dados` com diagnóstico, terminal, sem retry |
| QA-REV-004 | Seleção vazia 3 vezes | `SigaNaoContribuinteError` em 3 conferências independentes | Rodar 3 ticks | 3ª conferência encerra todas as linhas abertas como `sem-dados`, veredito `dfe.siga_veredito_sem_contribuinte` com evidência |
| QA-REV-005 | Sucesso no meio zera ciclo | Empresa em L3 (reciclando) | Coleta bem-sucedida | `registrarSucesso` volta a `sadio`, zera ciclos e classe, abre época nova |

### 4.2 Paginação

| ID | Cenário | Pré-condição | Passos | Resultado esperado |
| --- | --- | --- | --- | --- |
| QA-REV-006 | Variante 100/1-based | Mock retorna `{data, totalElements}` | Chamar `obterMes` com 250 itens | 3 páginas (100+100+50), `chavesUnicas` correto, sem duplicata |
| QA-REV-007 | Stop em 401/429/503 | Mock responde 429 na 2ª página | Chamar `obterMes` | Preserva itens acumulados, motivo da falha no aviso, não tenta outras variantes |
| QA-REV-008 | 401 renova Bearer uma vez | Token expirado, mock 401 depois 200 | Chamar listagem | Renovação única, página repetida, sucesso |
| QA-REV-009 | Chave numérica de 15+ dígitos | JSON com chave como número | Parse | Rejeitada como `chave-numerica`, nunca aceita por perda de precisão |
| QA-REV-010 | Limite de 50 páginas | Mock sempre retorna mais páginas | Chamar `obterMes` | Para em `maxPaginasItens`, aviso de truncamento, sem loop infinito |

### 4.3 Bearer 401

| ID | Cenário | Pré-condição | Passos | Resultado esperado |
| --- | --- | --- | --- | --- |
| QA-REV-011 | Bearer ausente não chama API | `tokenAtual()` nulo, página sem global | `garantirToken` | Navega a Downloads, recarrega, espera 8 s; sem token, limpa partição e refaz login; sem token final, `siga-sessao-sem-token` |
| QA-REV-012 | 401 atrasado não apaga token novo | Geração G1 usada, renovação G2 já feita | 401 da G1 chega | `esquecerAuthorization(id, G1)` não apaga G2 (CAS por geração) |
| QA-REV-013 | Hook não regride token | Hook v2 recebe JWT com `exp` menor | Observar resposta do token endpoint | Token não regride, slot não-enumerável preservado |
| QA-REV-014 | `mascararSegredos` cobre JWT | Mensagem com Bearer e `refresh_token` | Logar erro | Segredos substituídos por `***`, contadores preservados |
| QA-REV-015 | Portão exige Bearer antes da API | Mock API sem header | Chamar `authorizationFor` | Requisição sai sem `Authorization` → classificação "Bearer ausente", nunca 401 garantido |

### 4.4 Sessão expirada

| ID | Cenário | Pré-condição | Passos | Resultado esperado |
| --- | --- | --- | --- | --- |
| QA-REV-016 | Sessão persistida expirada | Cookie Keycloak vencido | Abrir sessão worker | `manual` recuperável: limpa partição, refaz login por certificado, até 2 recuperações; depois reabre sessão nova |
| QA-REV-017 | Desafio humano não resolvido | Portal exige captcha/2FA | Sessão worker | Empresa reagendada sozinha, sem janela ao usuário, backoff aplicado, nunca resolve captcha |
| QA-REV-018 | Orçamento de reinício duro | 2 reinícios em 1 h já usados | 3º reinício | Lança `CONFLICT`, fonte converte em `siga-sessao-sem-token`, sem gastar chamada na API |
| QA-REV-019 | Sessão invisível não aparece na UI | `background: true` | Listar sessões | `listVisible()` filtra; toasts de erro suprimidos; cartão não aparece na tela Sessões |
| QA-REV-020 | Fechamento de sessão no finally | Erro no meio da coleta | Executar `executarColetaSiga` | `fonte.encerrar(companyId)` chamado, idempotente, falha ao fechar ignorada |

### 4.5 Captcha

| ID | Cenário | Pré-condição | Passos | Resultado esperado |
| --- | --- | --- | --- | --- |
| QA-REV-021 | Portal SVRS retorna captcha | Mock SVRS com `captcha` | Download por chave | Job `requer_humano`, `cstat: captcha-svrs`, lote interrompido, retomada só explícita na Central |
| QA-REV-022 | Cliente nunca resolve captcha | Código do cliente | Inspeção estática + teste | Nenhuma chamada a solver, OCR ou serviço externo; `enablePortalCe: false` em produção |
| QA-REV-023 | Captcha estaciona 24 h | Falha de classe CAPTCHA | `registrarFalha` | Fase `estacionado`, prazo 24 h, ciclos não escalados (só SESSAO/CERTIFICADO escalaram) |

### 4.6 Bloqueio de IP

| ID | Cenário | Pré-condição | Passos | Resultado esperado |
| --- | --- | --- | --- | --- |
| QA-REV-024 | Janela durável 10/h | 10 consultas feitas | 11ª consulta | Bloqueio, job `bloqueado`, `next_retry_at` real, lane de chaves pausa |
| QA-REV-025 | Escalonamento 1h→6h | Recusas consecutivas | 4 recusas | Bloqueio escala 1h→2h→4h→6h (teto), nunca reinicia em 1h |
| QA-REV-026 | Bloqueio antigo não reclassifica | `sem_acesso` antigo por IP | `reabrirBloqueiosSvrs` | Reclassifica para `bloqueado` com retry vencido, não perde job |
| QA-REV-027 | Limite adaptativo pós-bloqueio | Bloqueio registrado | `limiteSvrsEfetivo` | Reduz janela para 1/h por 24 h, volta ao teto depois; instalação limpa começa no teto |
| QA-REV-028 | dueWhere não topa bloqueado | Job `bloqueado` com lock futuro | `listDue` | Job com `nextRetryAt` futuro não aparece no topo da fila |

### 4.7 Idempotência

| ID | Cenário | Pré-condição | Passos | Resultado esperado |
| --- | --- | --- | --- | --- |
| QA-REV-029 | Enqueue idempotente | Chave já ativa | `enqueue` novamente | Duplicata, não reabre; contador `jaExistiam` |
| QA-REV-030 | Chave `baixado` permanece | Job `baixado` | `enqueue` com `reabrir` | Permanece `baixado`, terminal |
| QA-REV-031 | Chave em erro reabre | Job `erro` com retry vencido | `enqueue` com `reabrir: true` | Reabre sem zerar backoff por acidente |
| QA-REV-032 | Competência idempotente | Linha existente | `planejarCompetenciasSiga` | `ensure` não reabre linha existente |
| QA-REV-033 | Documento não rebaixa | Documento COMPLETO | Re-coletar chaves | Status monotônico: COMPLETO não volta a COLETANDO |
| QA-REV-034 | Evento terminal não regride | Documento CANCELADO | Evento posterior | Permanece CANCELADO, nunca regride |

### 4.8 XMLDSig

| ID | Cenário | Pré-condição | Passos | Resultado esperado |
| --- | --- | --- | --- | --- |
| QA-REV-035 | Documento com XMLDSig válido | XML com Signature RSA-SHA256 | `validarXmlDfe` | Ingestão aceita, documento arquivado |
| QA-REV-036 | Documento sem Signature | XML sem Signature | `validarXmlDfe` | Rejeitado, quarentena com motivo `xml-sem-assinatura` (ou equivalente) |
| QA-REV-037 | Evento com Signature | XML de evento com Signature | `ingerirEventoDfe` | Aceito; escopo da Signature resolve Id repetido evento/retEvento |
| QA-REV-038 | CNPJ divergente na Signature | Certificado embutido de outro CNPJ | `validarXmlDfe` | Rejeitado por posse (`dfe-ownership`), quarentena |
| QA-REV-039 | DOCTYPE/ENTITY | XML com `<!DOCTYPE` | `validarXmlDfe` | Rejeitado antes do parse, teto de bytes respeitado (50 MB XML, 128 MB DF-e, 32 MB portal) |
| QA-REV-040 | DV módulo-11 inválido | Chave com DV errado | `normalizeChaveNfe` → ingestão | Entra na fila (enfileiramento aceita 44 dígitos), rejeitada/quarentenada no download |

## 5. Critérios de saída (go/no-go)

### 5.1 Piloto (1 empresa CE, 1 certificado A1)

**Bloqueantes (NO-GO se falhar):**

1. Uso de certificado sem autorização registrada na trilha (proveniência ausente em
   `dfe_chave_jobs` ou `dfe_portal_jobs`).
2. Vazamento entre sessões (partição compartilhada ou Bearer de empresa A usado
   em empresa B).
3. Perda ou adulteração de evento de auditoria (hash chain quebrada não detectada).
4. XML ingerido sem XMLDSig válido ou com DV inválido.
5. Captcha resolvido automaticamente ou DAE pago.
6. Nota de terceiro ingerida sob empresa que apenas consultou (violação de posse).

**Não bloqueantes, mas com plano de ação:**

- Lentidão na fila (dreno < 10 chaves/tick) → otimizar `maxPerTick` ou janela.
- Mensagens pouco claras no dock de progresso → revisar microcopy.
- Cobertura parcial de portais (apenas CE) → roadmap de outros UFs.

**Critério de GO COM RESSALVAS para piloto:**

- Matriz UX/XLSX/download/concorrência/reconciliação verde.
- Calibração de 1 chave NF-e (55) e, se emite NFC-e, 1 chave NFC-e (65) com
  XMLDSig válido e DV correto.
- Soak de 72 h sem bloqueio de IP nem captcha.
- 0 limbo (`pendentes`/`estacionados` = 0 no liveness).

### 5.2 Produção

**Bloqueantes adicionais:**

1. Modo `on` do orquestrador validado ao vivo (hoje padrão é `shadow`).
2. Oráculo de conciliação com fonte persistida (hoje retorna `null`).
3. Liveness verde em CI por 3 execuções consecutivas.
4. Retenção LGPD definida e aplicada (mínimo de dados do cliente no dashboard,
   acesso controlado, prazo de retenção).
5. A3/token/HSM documentado como não suportado (ou suportado com evidência).

**Critério de GO para produção:** todos os bloqueantes de piloto e produção verdes,
mais 30 dias de operação com ≥ 99% de XML válido e 0 limbo.

## 6. Evidências necessárias

| Tipo | Conteúdo | Onde armazenar |
| --- | --- | --- |
| Amostra sanitizada | XLSX analítico real com header real e valores trocados; HAR do SIGA sem segredos | `tests/fixtures/` (gitignored se contém volume fiscal) ou `docs/evidencias/` |
| Log de auditoria | `dfe.siga_competencias`, `dfe.siga_coleta_manual`, `dfe.siga_veredito_sem_contribuinte` | Exportação JSON da trilha encadeada por hash |
| Métricas | K1 cobertura XML, K2 notas saudáveis, K3 limbo, K4 duplicidade, K7 janela SVRS, K8 bloqueio IP, K9 captcha, K10 taxa de resolução no soak | Dashboard de autonomia (`dfe:saidas:status`) + relatório |
| Verificação de hash chain | Saída de `verificarCadeia` com 0 quebras | `docs/evidencias/` |
| Teste de concorrência | Log do stress com N lanes e invariantes após barreira | `docs/qa/QA-STRESS-REPORT.md` |
| Calibração ao vivo | 1 chave NF-e + 1 NFC-e com XMLDSig válido, DV correto, protocolo SVRS | `docs/evidencias/` |

Regra: nenhuma evidência contém segredo (Bearer, cookie, chave de acesso completa,
CNPJ completo). Usar `mascararSegredos` e `correlacaoArquivo` (12 hex do SHA-256).

## 7. Riscos de não-teste e gaps atuais

| # | Risco | Impacto | Mitigação |
| --- | --- | --- | --- |
| R1 | Parser XLSX sem fixture real: cabeçalhos e coluna de situação da exportação real não confirmados | Coleta silenciosa com 0 chaves | Teste de contrato com XLSX sintético nos 2 layouts (indicadores + analítico) + calibração ao vivo obrigatória antes do piloto |
| R2 | Concorrência não coberta por teste automatizado de N empresas simultâneas com mesmo certificado | Race em lease, Bearer pisado por lane | Stress test com 6 lanes compartilhando partição, verificando geração CAS e trava de partição |
| R3 | Reconciliação status Parcial XLSX×jobs×docs inexistente (atual é NSU) | Invariante "100% saudável" falso | Novo teste de reconciliação por competência, com tolerância zero |
| R4 | 429 do portal vira erro genérico por job sem circuit-breaker | Bloqueio de IP não escalado | Teste de integração com mock 429 verificando `bloqueado` + `bloqueadoAte` real |
| R5 | Lease por `companyId` em memória, não por certificado | Matriz/filial com mesmo certificado colidem | Migrar para lease durável `dfe_leases` (dimensão `empresa`/certificado) + teste de colisão |
| R6 | `ja_arquivado` sem teste | Re-coleta rebaixa nota completa | Teste unitário do ramo `jaExistiam` |
| R7 | Audit/run com falha engolida (`dfe-portal-download.ts:114-116,140-142`) | Perda de evidência | Teste verificando que falha ao gravar auditoria não bloqueia worker, mas é logada |
| R8 | API reverse pode divergir do contrato real (Zod) | `siga-contrato` em produção | Teste de contrato com fixture HAR sanitizada; calibração ao vivo no spike |
| R9 | Token nunca persistido, mas log pode vazar | Violação LGPD/segredo | Teste de redação: Bearer/JWT/cookie ausentes em todo log e auditoria |
| R10 | Modo `on` do orquestrador não validado ao vivo | Despacho pode estacionar tudo | Liveness em shadow primeiro; gate de produção exige 3 runs verdes |

## 8. Matriz de rastreabilidade

| Req | Risco | Controle | Teste | Resultado | Severidade | Evidência |
| --- | --- | --- | --- | --- | --- | --- |
| RNF-SEC-01 (certificado só com autorização registrada) | Uso não autorizado | Proveniência em job + auditoria append-only | QA-REV-029 a QA-REV-034 | A preencher | Bloqueante | Trilha encadeada |
| RNF-SEC-02 (isolamento de sessão) | Vazamento entre usuários | Partição por cliente+certificado, `listVisible` | QA-REV-019, QA-REV-012 | A preencher | Bloqueante | Teste de concorrência |
| RNF-SEC-03 (Bearer nunca persistido) | Vazamento de segredo | Memória por partição, `mascararSegredos` | QA-REV-013, QA-REV-014, QA-REV-015 | A preencher | Bloqueante | Log redigido |
| RNF-AUD-01 (completude da trilha) | Evento não registrado | `appendAuditEvent` fail-closed na lane | QA-REV-001, QA-REV-007 | A preencher | Bloqueante | Exportação JSON |
| RNF-AUD-02 (imutabilidade) | Adulteração não detectada | Hash chain + trigger no-update/no-delete | Verificação de hash chain | A preencher | Bloqueante | Saída de `verificarCadeia` |
| RNF-AUD-03 (correlação externa) | Protocolo do portal não ligado | `source_ref` = coletaId, protocolo SVRS | QA-REV-024 a QA-REV-028 | A preencher | Bloqueante | Job com `bloqueadoAte` |
| RNF-COMP-01 (consulta vs assinatura) | Assinatura sem mandato | Mandato/autorização exigido antes de assinar | Verificação de mandato | A preencher | Bloqueante | Registro de mandato |
| RNF-FUNC-01 (coleta por competência) | Mês fechado errado | Máquina de estados fechada (9 estados, 3 terminais) | QA-REV-001 a QA-REV-005 | A preencher | Bloqueante | Banco + auditoria |
| RNF-FUNC-02 (paginação) | Perda de itens | Variantes + stop em 401/429/503 | QA-REV-006 a QA-REV-010 | A preencher | Não bloqueante | Contagem de chaves |
| RNF-FUNC-03 (XMLDSig) | XML inválido aceito | `validarXmlDfe` + quarentena | QA-REV-035 a QA-REV-040 | A preencher | Bloqueante | Quarentena |
| RNF-RES-01 (idempotência) | Duplicidade | `enqueue` idempotente + unicidade `(company, chave)` | QA-REV-029 a QA-REV-034 | A preencher | Bloqueante | Contador de duplicatas |
| RNF-RES-02 (bloqueio de IP) | Banimento do portal | Janela durável + escalonamento + circuit breaker | QA-REV-024 a QA-REV-028 | A preencher | Bloqueante | `dfe_portal_consumo` |
| RNF-RES-03 (captcha) | Resolução automática | Recusa explícita, `requer_humano` | QA-REV-021 a QA-REV-023 | A preencher | Bloqueante | Job `requer_humano` |
| RNF-LGPD-01 (minimização) | Exposição de dados | Dashboard sem CNPJ completo, acesso controlado | Inspeção de UI + teste | A preencher | Não bloqueante | Screenshot sanitizado |
| RNF-PERF-01 (vazão) | Dreno insuficiente | 10 chaves/tick, janela SVRS | Soak 72 h | A preencher | Não bloqueante | Métricas K7/K10 |

## 9. Recomendação

**NO-GO hoje** para prometer o fluxo "API reverse SIGA → chaves → XML" em
produção. O código atual já entrega a coleta por sessão invisível com testes
unitários e stress passando (2225 unitários, 26 stress, 5 liveness em 22/12/2026),
mas a API reverse ainda não existe e os gaps R1–R10 não estão cobertos por teste
automatizado.

**GO COM RESSALVAS para piloto** após:

1. Implementar o cliente HTTP tipado com transporte injetável e Zod fail-closed
   (já previsto em `siga-api-client.ts`).
2. Cobrir QA-REV-001 a QA-REV-040 com testes automatizados (unit + integração).
3. Calibrar 1 chave NF-e (55) e 1 NFC-e (65) ao vivo com XMLDSig válido.
4. Executar soak de 72 h em shadow com 0 bloqueio de IP e 0 captcha.
5. Aprovar retenção LGPD e proveniência nos jobs.

**GO para produção** apenas após 30 dias de operação com ≥ 99% de XML válido,
0 limbo e modo `on` validado ao vivo.

---

**Referências:** [Fluxo de coleta de saída pelo SIGA](../FLUXO_COLETA_SAIDA_SIGA.md) ·
[Portal SIGA CE e NF-e por chave](../knowledge/portal-siga-ce-nfe-chaves.md) ·
[Calibração da fonte SIGA](../knowledge/siga-calib-gaps.md) ·
[Ciclo do Bearer do SIGA](../knowledge/siga-bearer-ciclo.md) ·
[Fonte de token do SIGA](../knowledge/siga-fonte-token.md) ·
[Reverse API Engineer](../knowledge/reverse-api-engineer.md) ·
[ADR 0003 — isolamento de sessão](../adr/0003-session-isolation-and-certificate-selection.md) ·
[ADR 0013 — fila, lease e idempotência](../adr/0013-nfse-fila-lease-idempotencia.md) ·
[ADR 0017 — fail-closed de auditoria](../adr/0017-nfse-fail-closed-auditoria.md) ·
[ADR 0023 — orquestrador autônomo](../adr/0023-orquestrador-autonomo-coleta-saida.md)