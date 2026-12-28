# QA e compliance — Fluxo de coleta DF-e (CNPJ autorizado, e-CNPJ por outros, saúde contínua)

> **Status:** proposta · **Data:** 28/12/2026 · **Público:** desenvolvimento, QA e compliance
> **Fonte de verdade:** `knowledge/modulo-dfe.md`, `knowledge/portal-siga-ce-nfe-chaves.md`,
> `knowledge/siga-api-reverse-certificados-portais.md`, `knowledge/testes-qualidade.md`,
> `docs/qa/QA-COMPLIANCE-API-REVERSE-SIGA.md`, `electron/main/dfe/dfe-ownership.ts`,
> `electron/main/dfe/dfe-company-lease.ts`, `electron/main/dfe/dfe-sync.ts`,
> `electron/main/dfe/dfe-sync-outcome.ts`, `electron/main/dfe/dfe-integrity-worker.ts`

## 1. Escopo e premissas

Este documento cobre o **fluxo de coleta DF-e** (entrada pela distribuição nacional, saída pelo
SIGA/portal) sob três eixos obrigatórios de QA/compliance:

1. **CNPJ autorizado** — coleta para contabilidade autorizada por clientes (multi-CNPJ por
   certificado, matriz/filial, escritório contábil).
2. **e-CNPJ autorizado por outros** — cruzamento robusto de polos, isolamento por empresa e
   completude da coleta (nota de terceiro nunca arquivada sob quem só consultou).
3. **Saúde contínua da coleta sem bloqueios** — concorrência, rate limit, retry, recovery e
   idempotência.

Premissas (não negociáveis, herdadas de ADR 0003/0013/0017/0023):

1. O certificado é **A1 (PFX) exportável**; A3/HSM/PKCS#11 não suportados. Sem A1 exportável,
   não há mTLS nem nonce.
2. Posse ≠ acesso: `autXML` não dá posse. Documento só é arquivado sob empresa dona de polo real
   (emitente/destinatário/tomador/remetente/expedidor/recebedor).
3. Certificado só entra por vínculo explícito `certificate_clients` + mesma raiz-8 (matriz/filial).
4. Partição persistente `persist:client:<clientId>:cert:<certificateId>`; um A1 por vez por empresa
   via lease durável (`dfe_leases`, dimensão `empresa`, fencing, TTL).
5. Limite de 15 sessões simultâneas por contribuinte (RFB/GOV.BR): reserva/fila, não concorrência
   livre; pool mTLS máximo 5 sockets.
6. Coleta *fail-closed*: sem Bearer válido, sem chamada à API; sem fonte calibrada, tick não roda.
7. Auditoria append-only com hash chain; redaction de segredos; imutável inclusive para admin.

## 2. Portais e concorrência alvo (definidos)

| Portal | Papel | Limite conhecido |
|---|---|---|
| Distribuição nacional (NFeDistribuicaoDFe) | Entrada por CNPJ (NSU) | 20 consultas/h por chave CNPJ, 656 em consumo indevido |
| Portal SVRS (`dfe-portal.svrs.rs.gov.br`) | Download de XML por chave (mTLS A1) | 10 consultas/h por IP (janela durável `dfe_portal_consumo`) |
| SIGA CE (`siga.sefaz.ce.gov.br`) | Fonte de chaves de saída (55, 65) | Bearer Keycloak, partição isolada, 2 dias de expiração da solicitação XLSX |
| SSO Keycloak (`sso.sefaz.ce.gov.br`) | Emissão/renovação do Bearer | Desafio humano quando sessão persistida expirada |
| e-CAC / GOV.BR | Referência de limite de sessões | 15 sessões simultâneas por contribuinte |

**Concorrência alvo:**

- 6 empresas por tick (`maxEmpresas: 6`), rotação pela sessão SIGA menos recente;
- 1 sessão SIGA por empresa por tick (`manterAberta`), fechada no `finally`;
- 1 A1 por vez por empresa (lease, TTL 5 min, renovável);
- 10 downloads SVRS/hora/IP (circuit breaker no processo + durável);
- 5 jobs por execução de `listDue` (teto 50), 10 chaves por tick na lane de chaves;
- 15 sessões simultâneas por contribuinte → reserva/fila.

## 3. Eixo 1 — CNPJ autorizado (contabilidade autorizada, multi-CNPJ por certificado)

### 3.1 Cenários de teste

| ID | Camada | Cenário | Pré-condição | Passos | Resultado esperado |
|---|---|---|---|---|---|
| QA-DFE-001 | Unit | Certificado e-CNPJ vinculado a N clientes (matriz+filial) é candidato para todos | Vínculos `certificate_clients` para matriz e filial (mesma raiz-8) | `listDfeCertificateCandidates(db, companyId)` para cada empresa | Certificado aparece para matriz e filial; não aparece para empresa de outra raiz |
| QA-DFE-002 | Unit | Certificado sem vínculo não é candidato mesmo com mesma raiz-8 | Certificado cadastrado, sem `certificate_clients` | `listDfeCertificateCandidates` | Lista vazia; erro `siga-certificado-ausente` se tentar coletar |
| QA-DFE-003 | Unit | Certificado de outra raiz vinculado não é candidato | Vínculo para empresa de raiz diferente | `listDfeCertificateCandidates` | Lista vazia (vínculo rejeitado por raiz-8) |
| QA-DFE-004 | Unit | Consulta por múltiplos CNPJs gera proveniência por empresa | Sync por empresa com certificado compartilhado | `syncCompany` para cada empresa | `consultaCnpj` preservado por empresa; `consultaCnpj` do certificado = CNPJ do titular |
| QA-DFE-005 | Integration | Escritório contábil com 1 e-CNPJ e 5 clientes: coleta por empresa sem vazamento | 5 clientes PJ ativos, 1 certificado vinculado a todos (raiz-8 compatível ou cliente PF) | `syncAllCompanies` | 5 desfechos individuais em `perCnpj`; documentos arquivados sob o dono de polo, nunca sob o contador; `consultaCnpj` = CNPJ do contador |
| QA-DFE-006 | Integration | Documento emitido pela empresa consultada (emitente == consultaCnpj) é SAÍDA | XML com emitente = consultaCnpj | `resolveDirecao` | Direção `SAIDA`, mesmo com cadastro PF/CPF |
| QA-DFE-007 | Integration | Empresa sem certificado é pulada sem abortar o lote | Mix de empresas com/sem certificado | `syncAllCompanies` | `status: 'no_certificate'` para a empresa; demais processadas; `companiesSynced >= N-1` |
| QA-DFE-008 | Integration | Proveniência preservada em re-coleta | Documento já arquivado com `consultaCnpj` | Re-sync | `consultaCnpj` não é sobrescrito nem apagado |
| QA-DFE-009 | E2E | Seleção de certificado no cofre por thumbprint SHA-256 para multi-CNPJ | Cofre com 2 certificados | Abrir sessão SIGA para empresa A e B | Certificado correto selecionado por thumbprint; sem fallback por sujeito; host fora da allowlist → `host-not-allowed` |
| QA-DFE-010 | E2E | Limite de 15 sessões por contribuinte respeitado | 16 empresas com mesmo contribuinte | Tentar abrir 16 sessões | 16ª entra na fila/reserva; sem erro opaco; mensagem clara "contribuinte com limite de sessões" |

### 3.2 Critérios de aceite (Eixo 1)

- [ ] Certificado vinculado a N clientes aparece como candidato apenas onde o vínculo + raiz-8 permitem.
- [ ] Coleta multiempresa não mascara falha de um CNPJ como sucesso de outro (`perCnpj` com desfecho individual).
- [ ] `consultaCnpj` preservado em todas as re-coletas (proveniência).
- [ ] 16ª sessão do mesmo contribuinte não derruba as demais (fila/reserva, mensagem clara).

## 4. Eixo 2 — e-CNPJ autorizado por outros (cruzamento robusto, isolamento, completude)

### 4.1 Cenários de teste

| ID | Camada | Cenário | Pré-condição | Passos | Resultado esperado |
|---|---|---|---|---|---|
| QA-DFE-011 | Unit | Nota de BETA recebida pelo certificado de ALPHA (autXML) arquivada em BETA | XML com emitente=BETA, dest=terceiro, autXML=ALPHA | `syncCompany(db, alpha.id, ALPHA, ...)` | `qtdDocumentos=1`; 0 docs em ALPHA; 1 doc em BETA; `consultaCnpj=ALPHA` |
| QA-DFE-012 | Unit | Nota de terceiro não cadastrado não é arquivada sob quem consultou (quarentena) | XML com emitente=EXT, dest=TERC, autXML=ALPHA | `syncCompany(db, alpha.id, ALPHA, ...)` | `qtdDocumentos=0`; `qtdQuarentena=1`; 0 docs no banco |
| QA-DFE-013 | Unit | autXML não dá posse a quem apenas consultou | XML com autXML=ALPHA, emitente/dest não cadastrados | `syncCompany` | Quarentena com motivo `attribution_mismatch` (ou equivalente); nunca arquiva sob ALPHA |
| QA-DFE-014 | Unit | Resolução de dono por polos: preferência à empresa da consulta se ela é dona de algum polo | Partes incluem CNPJ da empresa da consulta | `resolveDfeOwnerCompanyId` | Retorna `preferredCompanyId` |
| QA-DFE-015 | Unit | Resolução de dono: CNPJ exato do cadastro de polo | Partes com CNPJ de empresa cadastrada | `resolveDfeOwnerCompanyId` | Retorna empresa do polo exato |
| QA-DFE-016 | Unit | Resolução de dono: CNPJ de certificado vinculado | Partes com CNPJ de certificado vinculado | `resolveDfeOwnerCompanyId` | Retorna empresa vinculada |
| QA-DFE-017 | Unit | Resolução de dono: sem dono cadastrado → null (não arquiva sob quem consultou) | Partes sem CNPJ cadastrado/vinculado | `resolveDfeOwnerCompanyId` | `null`; documento não arquivado |
| QA-DFE-018 | Unit | `companyOwnsCnpj` retorna false para CNPJ de outra raiz não vinculado | Ownership sem vínculo | `companyOwnsCnpj` | `false` |
| QA-DFE-019 | Integration | Cruzamento robusto: documento com emitente=destinatário (NF própria) não rebaixa direção | XML com emitente=destinatário=empresa | Ingestão | Direção `SAIDA` (emitente == consulta); não vira ENTRADA por inferência |
| QA-DFE-020 | Integration | Completude monotônica: re-coleta não rebaixa documento COMPLETO para COLETANDO | Documento COMPLETO + re-coleta de chaves | Re-sync | Status permanece COMPLETO; `COLETANDO < RESUMO < AGUARDANDO_CIENCIA < COMPLETO` |
| QA-DFE-021 | Integration | Evento terminal não regride: CANCELADO permanece CANCELADO | Documento CANCELADO + evento posterior | Aplicar evento | Permanece CANCELADO |
| QA-DFE-022 | Integration | Evento sem nota fica pendente e reconcilia quando a nota chega | Evento chega antes da nota | Ingestão de evento, depois da nota | Evento aplicado na reconciliação (início de sync e ronda do worker) |
| QA-DFE-023 | Integration | Quarentena preserva XML cru com motivo e não trava a fila | XML com parse nulo/schema desconhecido/divergência | Sync | Item em `dfe_quarantine` com XML cru + motivo; fila segue |
| QA-DFE-024 | Integration | Reconciliação de vínculo promove documento em coleta quando arquivo é nfeProc da mesma chave | Documento COLETANDO + arquivo nfeProc completo | Worker | Documento promovido a COMPLETO |
| QA-DFE-025 | E2E | Isolamento de sessão: usuário A não vê dados/estado/clipboard do usuário B | 2 operadores, 2 empresas | Abrir Central em paralelo | Dados isolados por partição; `listVisible` filtra sessões de background; sem vazamento de cookie/Bearer |
| QA-DFE-026 | E2E | Partição persistente por cliente+certificado sobrevive a reinício do app | Sessão autenticada | Fechar e reabrir app | Cookies JSESSIONID/KEYCLOAK preservados; Bearer capturado da SPA |

### 4.2 Critérios de aceite (Eixo 2)

- [ ] Nota de terceiro (sem polo cadastrado) nunca é arquivada sob quem consultou; vai para quarentena.
- [ ] autXML não dá posse (teste de isolamento verde).
- [ ] Completude monotônica: COMPLETO não regride; CANCELADO/DENEGADO terminais.
- [ ] Evento sem nota reconcilia quando a nota chega.
- [ ] Isolamento de sessão: zero vazamento de dados/estado/clipboard entre usuários.

## 5. Eixo 3 — Saúde contínua da coleta sem bloqueios

### 5.1 Concorrência

| ID | Camada | Cenário | Pré-condição | Passos | Resultado esperado |
|---|---|---|---|---|---|
| QA-DFE-027 | Unit | Lease por empresa: ocupado retorna null, nunca espera | Lease ativo para empresa X | `withCompanyLease` para X | Retorna `null`; marca "empresa ocupada por outra coleta" |
| QA-DFE-028 | Unit | Lease TTL expira e libera recurso | Lease com TTL curto | Aguardar TTL | Recurso liberado; nova aquisição OK |
| QA-DFE-029 | Unit | Liberação no finally mesmo com erro | Erro no meio da coleta | `executarColetaSiga` | `fonte.encerrar(companyId)` chamado; idempotente; falha ao fechar ignorada |
| QA-DFE-030 | Unit | Ordem de aquisição cert→empresa evita deadlock | 2 empresas, 1 certificado compartilhado | Aquisição concorrente | Sem deadlock; uma obtém lease, outra retorna null |
| QA-DFE-031 | Stress | 6 empresas simultâneas com mesmo certificado (matriz/filial) | 6 lanes compartilhando partição | `Promise.all` com 6 lanes | Geração CAS do Bearer preservada; trava de partição; sem pisa de token; invariantes após barreira |
| QA-DFE-032 | Stress | 15 sessões simultâneas por contribuinte → bloqueio controlado | 16 tentativas de sessão | Abrir 16 sessões | 16ª bloqueada com mensagem clara, não erro opaco; demais operam |
| QA-DFE-033 | Unit | Revogação de permissão durante sessão ativa → efeito imediato | Permissão revogada mid-session | Tentar operação | Operação recusada imediatamente; sessão não continua com privilégio antigo |

### 5.2 Rate limit

| ID | Camada | Cenário | Pré-condição | Passos | Resultado esperado |
|---|---|---|---|---|---|
| QA-DFE-034 | Unit | Janela durável 10/h no SVRS: 11ª consulta bloqueada | 10 consultas feitas | 11ª consulta | Bloqueio; job `bloqueado`; `next_retry_at` real; lane de chaves pausa |
| QA-DFE-035 | Unit | Escalonamento 1h→6h em recusas consecutivas | 4 recusas | `registrarFalha` 4× | Bloqueio escala 1h→2h→4h→6h (teto), nunca reinicia em 1h |
| QA-DFE-036 | Unit | dueWhere não topa job bloqueado com lock futuro | Job `bloqueado` com `nextRetryAt` futuro | `listDue` | Job não aparece no topo da fila |
| QA-DFE-037 | Unit | Limite adaptativo pós-bloqueio | Bloqueio registrado | `limiteSvrsEfetivo` | Reduz janela para 1/h por 24h, volta ao teto depois; instalação limpa começa no teto |
| QA-DFE-038 | Unit | 429 do portal vira `bloqueado` + `bloqueadoAte` real (circuit breaker) | Mock 429 | Download por chave | Job `bloqueado`, lote interrompido, retry real |
| QA-DFE-039 | Unit | 656 da distribuição preserva cursor e não atualiza `lastSyncAt` | Resposta 656 | Sync | `ultNsu`/`lastSyncAt` preservados; backoff aplicado |
| QA-DFE-040 | Unit | 656 não é contado como erro de pulo local | Backoff/cooldown local | Sync | Pulso local não entra em `errors`; `cStat` honesto (null quando não houve resposta) |

### 5.3 Retry e recovery

| ID | Camada | Cenário | Pré-condição | Passos | Resultado esperado |
|---|---|---|---|---|---|
| QA-DFE-041 | Unit | Bloqueio antigo (`sem_acesso`) reclassificado por `reabrirBloqueiosSvrs` | Job `sem_acesso` antigo por IP | `reabrirBloqueiosSvrs` | Reclassifica para `bloqueado` com retry vencido, não perde job |
| QA-DFE-042 | Unit | Captcha vira `requer_humano` com retry de 6h, backoff 1h→72h, máx 5 tentativas | Falha de classe CAPTCHA | `registrarFalha` | Fase `estacionado`, prazo 24h; ciclos não escalados (só SESSAO/CERTIFICADO escalaram) |
| QA-DFE-043 | Unit | Cliente nunca resolve captcha (inspeção estática) | Código do cliente | Inspeção + teste | Nenhuma chamada a solver/OCR/serviço externo; `enablePortalCe: false` em produção |
| QA-DFE-044 | Unit | Reapers: `consultando` preso (CAS + estacionamento no teto) | Job `consultando` travado | Reaper | Estaciona no teto; não perde job |
| QA-DFE-045 | Unit | Reapers: portal `baixando`/`pendente` antigo | Job antigo | Reaper | Retomado ou estacionado conforme regra |
| QA-DFE-046 | Unit | Reapers: documento COLETANDO sem job retoma se há e-CNPJ; senão censo + promoção a RESUMO | Doc COLETANDO sem job | Reaper | Retoma se e-CNPJ válido; senão promove a RESUMO |
| QA-DFE-047 | Unit | Backfill de resumo para chaves: só nota própria, só com xml_path, sem job existente, só empresa com e-CNPJ | Docs COLETANDO com resumo | `backfillDocumentosResumoToChaves` | Re-enfileira em `dfe_chave_jobs` com origem `documento-resumo`, 5 por tick |
| QA-DFE-048 | Integration | Recovery durável por empresa com cascata L1–L4 | Empresa em L3 (reciclando) | Coleta bem-sucedida | `registrarSucesso` volta a `sadio`, zera ciclos e classe, abre época nova |
| QA-DFE-049 | Integration | Sessão persistida expirada: limpa partição, refaz login por certificado, até 2 recuperações; depois reabre sessão nova | Cookie Keycloak vencido | Abrir sessão worker | `manual` recuperável até 2×; depois sessão nova |
| QA-DFE-050 | Integration | Orçamento de reinício duro: 3º reinício em 1h lança CONFLICT | 2 reinícios em 1h | 3º reinício | `CONFLICT`; fonte converte em `siga-sessao-sem-token`; sem chamada à API |
| QA-DFE-051 | Integration | Desafio humano não resolvido: empresa reagendada sozinha, sem janela ao usuário, backoff aplicado, nunca resolve captcha | Portal exige captcha/2FA | Sessão worker | Empresa reagendada; backoff; sem janela; sem resolução de captcha |
| QA-DFE-052 | E2E | Soak 72h: 100% resolvido, 0 limbo, 0 bloqueio de IP, 0 captcha | Ambiente com certificado real | Soak | KPIs verdes; liveness verde |

### 5.4 Idempotência

| ID | Camada | Cenário | Pré-condição | Passos | Resultado esperado |
|---|---|---|---|---|---|
| QA-DFE-053 | Unit | Enqueue idempotente: chave já ativa → duplicata, não reabre | Chave já ativa | `enqueue` novamente | Duplicata; contador `jaExistiam` |
| QA-DFE-054 | Unit | Chave `baixado` permanece `baixado` (terminal) | Job `baixado` | `enqueue` com `reabrir` | Permanece `baixado` |
| QA-DFE-055 | Unit | Chave em erro reabre sem zerar backoff por acidente | Job `erro` com retry vencido | `enqueue` com `reabrir: true` | Reabre; backoff preservado |
| QA-DFE-056 | Unit | Competência idempotente: `ensure` não reabre linha existente | Linha existente | `planejarCompetenciasSiga` | Linha existente preservada |
| QA-DFE-057 | Unit | Documento não rebaixa em re-coleta de chaves | Documento COMPLETO | Re-coletar chaves | Status monotônico preservado |
| QA-DFE-058 | Unit | Evento terminal não regride | Documento CANCELADO | Evento posterior | Permanece CANCELADO |
| QA-DFE-059 | Unit | `ja_arquivado`: chave já arquivada com XML não volta à fila | Documento com XML arquivado | `executarColetaSiga` | Não gera job; idempotência |
| QA-DFE-060 | Unit | DV módulo-11 inválido: entra na fila, rejeitada/quarentenada no download | Chave com DV errado | `normalizeChaveNfe` → ingestão | Enfileiramento aceita 44 dígitos; rejeitada no download/quarentena |
| QA-DFE-061 | Unit | Chave numérica de 15+ dígitos (JSON) rejeitada como `chave-numerica` | JSON com chave como número | Parse | Rejeitada; nunca aceita por perda de precisão |

### 5.5 XMLDSig e ingestão

| ID | Camada | Cenário | Pré-condição | Passos | Resultado esperado |
|---|---|---|---|---|---|
| QA-DFE-062 | Unit | Documento com XMLDSig válido aceito | XML com Signature RSA-SHA256 | `validarXmlDfe` | Ingestão aceita, documento arquivado |
| QA-DFE-063 | Unit | Documento sem Signature rejeitado | XML sem Signature | `validarXmlDfe` | Rejeitado; quarentena `xml-sem-assinatura` |
| QA-DFE-064 | Unit | Evento com Signature aceito; escopo resolve Id repetido | XML de evento com Signature | `ingerirEventoDfe` | Aceito; escopo da Signature resolve Id repetido evento/retEvento |
| QA-DFE-065 | Unit | CNPJ divergente na Signature rejeitado por posse | Certificado embutido de outro CNPJ | `validarXmlDfe` | Rejeitado por posse (`dfe-ownership`); quarentena |
| QA-DFE-066 | Unit | DOCTYPE/ENTITY rejeitado antes do parse; tetos de bytes | XML com `<!DOCTYPE` | `validarXmlDfe` | Rejeitado antes do parse; tetos respeitados (50 MB XML, 128 MB DF-e, 32 MB portal) |
| QA-DFE-067 | Unit | Redação: Bearer/JWT/cookie ausentes em todo log e auditoria | Mensagem com segredos | Logar erro | Segredos substituídos por `***`; contadores preservados |

## 6. Matriz de risco e cobertura atual vs gaps

| # | Risco | Impacto | Cobertura atual | Gap | Mitigação |
|---|---|---|---|---|---|
| R1 | Parser XLSX sem fixture real (cabeçalhos/coluna de situação não confirmados) | Coleta silenciosa com 0 chaves | Unit com XLSX sintético (`dfe-siga-xlsx.test.ts`) | Fixture real sanitizada ausente | Calibração ao vivo obrigatória antes do piloto |
| R2 | Concorrência não coberta por teste automatizado de N empresas simultâneas com mesmo certificado | Race em lease, Bearer pisado por lane | `dfe-company-lease.test.ts`, `dfe-orquestrador-leases.test.ts` | Stress com 6 lanes compartilhando partição (QA-DFE-031) ainda não implementado | Criar stress test com `Promise.all` + barreira |
| R3 | Reconciliação status Parcial XLSX×jobs×docs inexistente (atual é NSU) | Invariante "100% saudável" falso | `dfe-reconciliation.test.ts` (NSU) | Reconciliação por competência com tolerância zero | Novo teste de reconciliação por competência |
| R4 | 429 do portal vira erro genérico por job sem circuit-breaker | Bloqueio de IP não escalado | `dfe-portal-consumo.test.ts` | Integração com mock 429 verificando `bloqueado` + `bloqueadoAte` real | QA-DFE-038 |
| R5 | Lease por `companyId` em memória (não por certificado) | Matriz/filial com mesmo certificado colidem | `dfe-company-lease.ts` (durável `dfe_leases`) | Teste de colisão de certificado compartilhado | Migrar/testar lease por certificado |
| R6 | `ja_arquivado` sem teste | Re-coleta rebaixa nota completa | `dfe-idempotencia.test.ts` | Ramo `jaExistiam` não coberto | QA-DFE-059 |
| R7 | Audit/run com falha engolida (`dfe-portal-download.ts:114-116,140-142`) | Perda de evidência | `dfe-fila-tentativas.test.ts` | Falha ao gravar auditoria não testada como "não bloqueia worker, mas é logada" | Teste específico |
| R8 | API reverse pode divergir do contrato real (Zod) | `siga-contrato` em produção | `dfe-siga-sessao-fonte.test.ts` | Fixture HAR sanitizada ausente | Teste de contrato com HAR sanitizado |
| R9 | Token nunca persistido, mas log pode vazar | Violação LGPD/segredo | `dfe-siga-token-hook.test.ts` | Teste de redação end-to-end (Bearer/JWT/cookie em todo log e auditoria) | QA-DFE-067 + inspeção |
| R10 | Modo `on` do orquestrador não validado ao vivo | Despacho pode estacionar tudo | `dfe-orquestrador-*.test.ts` (shadow) | Liveness em `on` ausente | Liveness em shadow primeiro; gate de produção exige 3 runs verdes |
| R11 | 15 sessões simultâneas por contribuinte não testado | Erro opaco ou banimento | `dfe-multiclient-smoke.test.ts` | Teste de fila/reserva para 16ª sessão | QA-DFE-010, QA-DFE-032 |
| R12 | Isolamento de sessão (clipboard/dados) não coberto por teste | Vazamento entre usuários | `dfe-company-isolation.test.ts` | Teste E2E de isolamento de UI/clipboard | QA-DFE-025 |
| R13 | Proveniência (`consultaCnpj`) não verificada em re-coleta | Perda de evidência | `dfe-reconciliation.test.ts` | Teste de preservação em re-sync | QA-DFE-008 |
| R14 | Completude monotônica não testada em integração | Rebaixamento de status | `dfe-transicoes.test.ts` | Teste de re-coleta não rebaixando | QA-DFE-020 |
| R15 | Redação de segredos não coberta por teste automatizado | Vazamento de Bearer/JWT/cookie/PFX | `mascararSegredos` (impl) | Teste com payload contendo segredos | QA-DFE-067 |

## 7. Critérios de saída (go/no-go) e métricas de saúde

### 7.1 Bloqueantes (NO-GO se falhar)

1. Uso de certificado sem autorização registrada na trilha (proveniência ausente em `dfe_chave_jobs`/`dfe_portal_jobs`).
2. Vazamento entre sessões (partição compartilhada ou Bearer de empresa A usado em empresa B; clipboard/dados).
3. Perda ou adulteração de evento de auditoria (hash chain quebrada não detectada).
4. XML ingerido sem XMLDSig válido ou com DV inválido.
5. Captcha resolvido automaticamente ou DAE pago.
6. Nota de terceiro ingerida sob empresa que apenas consultou (violação de posse).
7. 16ª sessão do mesmo contribuinte derrubando as demais (sem fila/reserva).
8. Redação de segredos falhando (Bearer/JWT/cookie/PFX em log/auditoria).

### 7.2 Não bloqueantes (com plano de ação)

- Lentidão na fila (dreno < 10 chaves/tick) → otimizar `maxPerTick` ou janela.
- Mensagens pouco claras no dock de progresso → revisar microcopy.
- Cobertura parcial de portais (apenas CE) → roadmap de outros UFs.
- Testes intermitentes de pool com timeout curto → elevar timeout ou fake timers.

### 7.3 Critério de GO COM RESSALVAS (piloto)

- Matriz de cenários QA-DFE-001..067 verde (unit + integração).
- Calibração de 1 chave NF-e (55) e, se emite NFC-e, 1 chave NFC-e (65) com XMLDSig válido e DV correto.
- Soak de 72h sem bloqueio de IP nem captcha; 0 limbo.
- Isolamento de sessão validado (E2E).
- Redação de segredos validada (teste automatizado).

### 7.4 Critério de GO (produção)

- Todos os bloqueantes de piloto verdes.
- Modo `on` do orquestrador validado ao vivo.
- Oráculo de conciliação com fonte persistida (não `null`).
- Liveness verde em CI por 3 execuções consecutivas.
- Retenção LGPD definida e aplicada (minimização de dados no dashboard, acesso controlado, prazo de retenção).
- A3/HSM documentado como não suportado (ou suportado com evidência).
- 30 dias de operação com ≥ 99% de XML válido e 0 limbo.

### 7.5 Métricas de saúde (KPIs)

| KPI | Definição | Meta |
|---|---|---|
| K1 Cobertura XML | % de documentos com XML arquivado | ≥ 99% |
| K2 Notas saudáveis | % de empresas sem limbo | 100% |
| K3 Limbo | `pendentes` + `estacionados` | 0 |
| K4 Duplicidade | Chaves duplicadas por CNPJ | 0 |
| K7 Janela SVRS | Consultas/h por IP | ≤ 10 |
| K8 Bloqueio de IP | Eventos de bloqueio por semana | 0 (em uso normal) |
| K9 Captcha | Eventos de captcha | 0 (nunca resolver automaticamente) |
| K10 Taxa de resolução no soak | % resolvido no soak 72h | 100% (piso 99%) |
| K11 Isolamento | Vazamentos entre sessões | 0 |
| K12 Redação | Segredos em log/auditoria | 0 |

## 8. Recomendações de automação

1. **Criar stress test `tests/stress/dfe-concorrencia-multiempresa.test.ts`** (QA-DFE-031, QA-DFE-032):
   - 6 lanes com mesmo certificado compartilhado (matriz/filial), `Promise.all` + barreira.
   - Verificar geração CAS do Bearer preservada, trava de partição, sem pisa de token.
   - 16 tentativas de sessão para o mesmo contribuinte → 16ª bloqueada com mensagem clara.

2. **Criar teste de integração `tests/unit/dfe-redacao-segredos.test.ts`** (QA-DFE-067):
   - Payload contendo Bearer, JWT, cookie, PFX → log/auditoria → assert segredos substituídos por `***`.

3. **Criar teste de integração `tests/unit/dfe-reconciliacao-competencia.test.ts`** (R3):
   - Reconciliação por competência com tolerância zero (XLSX × jobs × docs).

4. **Criar teste de integração `tests/unit/dfe-ja-arquivado.test.ts`** (QA-DFE-059):
   - Ramo `jaExistiam` → chave não volta à fila.

5. **Criar teste E2E `tests/e2e/dfe-isolamento-sessao.spec.ts`** (QA-DFE-025):
   - 2 operadores, 2 empresas, verificar isolamento de dados/clipboard.

6. **Adicionar ao CI** (`npm run test:stress`):
   - Novo stress test de concorrência multiempresa.
   - Liveness em modo `on` (quando disponível) por 3 runs consecutivas.

7. **Fixture real sanitizada**:
   - XLSX analítico real (header + valores trocados) em `tests/fixtures/` (gitignored se volume fiscal).
   - HAR do SIGA sem segredos em `docs/evidencias/`.

8. **Cobertura mínima** para `dfe-ownership`, `dfe-company-lease`, `dfe-sync-outcome`, `dfe-redacao`:
   - ≥ 80% linhas; 100% ramos de erro tipado.

## 9. Matriz de rastreabilidade (resumo)

| Req | Risco | Controle | Teste | Severidade | Evidência |
|---|---|---|---|---|---|
| RNF-SEC-01 (certificado só com autorização registrada) | Uso não autorizado | Proveniência em job + auditoria append-only | QA-DFE-004, 005, 008 | Bloqueante | Trilha encadeada |
| RNF-SEC-02 (isolamento de sessão) | Vazamento entre usuários | Partição por cliente+certificado, `listVisible` | QA-DFE-025, 026, 031, 032, 033 | Bloqueante | Teste de concorrência |
| RNF-SEC-03 (Bearer nunca persistido) | Vazamento de segredo | Memória por partição, `mascararSegredos` | QA-DFE-067 | Bloqueante | Log redigido |
| RNF-AUD-01 (completude da trilha) | Evento não registrado | `appendAuditEvent` fail-closed | QA-DFE-022, 024 | Bloqueante | Exportação JSON |
| RNF-AUD-02 (imutabilidade) | Adulteração não detectada | Hash chain + trigger no-update/no-delete | Verificação de hash chain | Bloqueante | Saída de `verificarCadeia` |
| RNF-AUD-03 (correlação externa) | Protocolo do portal não ligado | `source_ref` = coletaId, protocolo SVRS | QA-DFE-034, 035, 038 | Bloqueante | Job com `bloqueadoAte` |
| RNF-COMP-01 (consulta vs assinatura) | Assinatura sem mandato | Mandato/autorização exigido antes de assinar | Verificação de mandato | Bloqueante | Registro de mandato |
| RNF-FUNC-01 (coleta por competência) | Mês fechado errado | Máquina de estados fechada | QA-DFE-056, 048, 050 | Bloqueante | Banco + auditoria |
| RNF-FUNC-02 (paginação) | Perda de itens | Variantes + stop em 401/429/503 | QA-DFE-061 | Não bloqueante | Contagem de chaves |
| RNF-FUNC-03 (XMLDSig) | XML inválido aceito | `validarXmlDfe` + quarentena | QA-DFE-062..066 | Bloqueante | Quarentena |
| RNF-POSSE-01 (posse por polo) | Nota de terceiro sob quem consultou | `resolveDfeOwnerCompanyId` + quarentena | QA-DFE-011..018 | Bloqueante | Banco + quarentena |
| RNF-RES-01 (idempotência) | Duplicidade | `enqueue` idempotente + unicidade `(company, chave)` | QA-DFE-053..061 | Bloqueante | Contador de duplicatas |
| RNF-RES-02 (bloqueio de IP) | Banimento do portal | Janela durável + escalonamento + circuit breaker | QA-DFE-034..040 | Bloqueante | `dfe_portal_consumo` |
| RNF-RES-03 (captcha) | Resolução automática | Recusa explícita, `requer_humano` | QA-DFE-042, 043 | Bloqueante | Job `requer_humano` |
| RNF-RES-04 (concorrência) | Race em lease/Bearer | Lease durável + partição + CAS | QA-DFE-027..033 | Bloqueante | Stress test |
| RNF-LGPD-01 (minimização) | Exposição de dados | Dashboard sem CNPJ completo, acesso controlado | Inspeção de UI + teste | Não bloqueante | Screenshot sanitizado |
| RNF-PERF-01 (vazão) | Dreno insuficiente | 10 chaves/tick, janela SVRS | Soak 72h | Não bloqueante | Métricas K7/K10 |

## 10. Recomendação

**NO-GO hoje** para prometer coleta DF-e multi-CNPJ/contabilidade em produção. O código atual já
entrega isolamento por empresa, lease durável, idempotência de enqueue e stress do orquestrador, mas
os cenários QA-DFE-031 (concorrência multiempresa), QA-DFE-025 (isolamento de sessão E2E),
QA-DFE-067 (redação de segredos) e QA-DFE-059 (`ja_arquivado`) **não estão cobertos por teste
automatizado**, e o lease por certificado (R5) ainda não foi validado sob colisão.

**GO COM RESSALVAS para piloto** após:

1. Implementar QA-DFE-031 (stress de concorrência multiempresa) e QA-DFE-067 (redação de segredos).
2. Implementar QA-DFE-025 (E2E de isolamento de sessão) e QA-DFE-059 (`ja_arquivado`).
3. Validar lease por certificado sob colisão (R5).
4. Calibrar 1 chave NF-e (55) e 1 NFC-e (65) ao vivo com XMLDSig válido e DV correto.
5. Executar soak de 72h em shadow com 0 bloqueio de IP, 0 captcha e 0 limbo.
6. Aprovar retenção LGPD e proveniência nos jobs.

**GO para produção** apenas após 30 dias de operação com ≥ 99% de XML válido, 0 limbo, modo `on`
validado ao vivo, e 3 runs de liveness verdes em CI.

---

**Referências:** [Módulo DF-e](../knowledge/modulo-dfe.md) ·
[Portal SIGA CE e NF-e por chave](../knowledge/portal-siga-ce-nfe-chaves.md) ·
[QA e compliance — API reverse SIGA](QA-COMPLIANCE-API-REVERSE-SIGA.md) ·
[Segurança e auditoria — API reverse SIGA](../docs/estudos/SEGURANCA_AUDITORIA_SIGA_REVERSE_API.md) ·
[ADR 0003 — isolamento de sessão](../adr/0003-session-isolation-and-certificate-selection.md) ·
[ADR 0013 — fila, lease e idempotência](../adr/0013-nfse-fila-lease-idempotencia.md) ·
[ADR 0017 — fail-closed de auditoria](../adr/0017-nfse-fail-closed-auditoria.md) ·
[ADR 0023 — orquestrador autônomo](../adr/0023-orquestrador-autonomo-coleta-saida.md)