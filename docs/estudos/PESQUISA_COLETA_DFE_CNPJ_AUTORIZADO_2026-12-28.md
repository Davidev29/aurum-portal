# Pesquisa multiagente — Coleta DF-e com CNPJ autorizado (contabilidade) e saúde contínua

**Data:** 28/12/2026  
**Status:** proposta (diagnóstico + arquitetura + segurança + QA). Nenhum código foi alterado nesta pesquisa.  
**Frentes consultadas:** arquitetura (terminal), certificados/portais governamentais, segurança/auditoria, QA/compliance.

---

## 1. Objetivo

Garantir que, quando a contabilidade aparecer como **CNPJ autorizado** (autorizados na distribuição DF-e / `autXML`), o sistema colete **todos** os documentos correspondentes, mesmo quando um **e-CNPJ estiver autorizado por outros** (contabilidade consultando CNPJs de clientes). Além disso, melhorar a **saúde da coleta** para que ela seja **contínua e sem bloqueios** (656, certificado, sessão).

---

## 2. Escopo e fontes

- **Escopo:** entrada via `NFeDistribuicaoDFe` (NF-e 55, NFC-e 65, CT-e 57, MDF-e 58), ownership/posse, certificados e-CNPJ, NSU/cursor, rate limit, auditoria, QA.
- **Fontes de verdade:** `knowledge/modulo-dfe.md`, `knowledge/banco-de-dados.md`, `knowledge/seguranca-e-cofre.md`, `knowledge/portal-siga-ce-nfe-chaves.md`, `electron/main/dfe/dfe-sync.ts`, `dfe-ownership.ts`, `dfe-transport.ts`, `dfe-nsu-control.ts`, `certificates/service.ts`, `db/schema.ts`.
- **Evidência de produção:** relatório de triagem agêntica (`docs/relatorio-triagem-agentica-dfe-656-2026-12-08.md`): contabilidade (SIGMA `53795990000168`) já recebe documentos via `autXML` e o sistema atribui por polo.

---

## 3. Fluxo atual de coleta DF-e (entrada)

### 3.1 Sequência

1. `syncAllCompanies` (`dfe-sync.ts:2079`) lista clientes ativos (filtro por `companyId` opcional).
2. Para cada empresa, resolve transportes mTLS via `resolveDfeTransportsAsync` (`dfe-transport.ts:356`) — um por certificado e-CNPJ válido vinculado.
3. `consultationCnpjs = transports.map(cnpj)`; para cada transporte chama `syncCompany(db, companyId, transportCnpj, ...)`.
4. `syncCompany` (`dfe-sync.ts:544`):
   - trava por `RUNNING_LOCKS` (processo) + status `running` em `dfe_nsu_control` (TTL 10 min);
   - reconcilia eventos pendentes;
   - garante linha `dfe_nsu_control` (companyId, cnpj, ambiente); checa backoff/cooldown 1h;
   - loop `consultarDistribuicao` → `cStat` 137/138/656/730; inbox grava docZip cru (`saveInboxRawXml`) antes de aplicar; quarentena em falha determinística; NSU só avança após lote aplicado;
   - persiste `ultNsu/maxNsu` em `dfe_nsu_control`;
   - `resolveDfeOwnerCompanyId` decide empresa dona pelo polo real; `persistirDocumentoDfe`/`upsert` por (companyId, chave, ambiente);
   - enfileira follow-ups (PDF, ciência 210210, completude por chave);
   - log em `dfe_sync_logs`.
5. Pós-empresa: ciência automática (≤100 manifestações, janela 10 dias) e completude por chave, com transporte por polo.

### 3.2 Como CNPJs autorizados são tratados hoje

- SEFAZ retorna, para o CNPJ consultado, todos os documentos em que ele é destinatário/tomador/**autorizado** (`autXML`).
- O sistema **não** tem cadastro explícito de “quem autorizou este CNPJ”. A relação é inferida do vínculo certificado↔cliente e de `autXML` no XML.
- `ownership.byCompany` (`dfe-ownership.ts:100-121`) inclui o CNPJ do certificado **apenas se** houver vínculo explícito (`certificate_clients` ou `certificates.client_id`) e, para PJ, mesma raiz-8 (matriz/filial) — ou cliente sem CNPJ (PF) autorizado pelo vínculo.
- `resolveDfeOwnerCompanyId` (`dfe-ownership.ts:145`) atribui o documento à empresa dona de um polo real. **`autXML` não dá posse** (decisão de produto). Se nenhum polo cadastrado for dono, retorna `null` e o documento **não é arquivado** sob quem consultou.
- `dfe_nsu_control`: PK (companyId, cnpj, ambiente) — um cursor por empresa × CNPJ consultado × ambiente.
- Orçamento: 18 consultas/hora por (companyId, cnpj) em janela móvel (`consumirConsulta`, `LIMITE_CONSULTAS_POR_HORA=18`).
- Backoff 656: 60 min, nunca encurta backoff existente.

---

## 4. Cenário CNPJ autorizado (contabilidade)

### 4.1 Regra da NT 2014.002 (SEFAZ)

- O serviço `NFeDistribuicaoDFe` entrega documentos a **emitente, destinatário, transportador e terceiros autorizados** (`autXML`).
- **PJ é autenticada pela raiz do CNPJ do certificado (8 primeiros dígitos)** e pode consultar qualquer estabelecimento com essa raiz. O certificado de outra empresa não serve.
- **`autXML`**: 0 a 10 ocorrências por NF-e/CT-e/MDF-e. Quem está no `autXML` recebe a **NF-e completa** (não resumo), sem etapa de manifestação.
- **NSU é por interessado** (CNPJ/CPF consultado). Cada CNPJ tem sequência própria; documentos de clientes autorizados (via `autXML`) entram na sequência do **consultado** (contador/contabilidade), não do emitente.
- Limite: **até 50 documentos por lote**; **90 dias** de disponibilidade; ~20 consultas/h por CNPJ (limite prático da SEFAZ).

### 4.2 Implicação para a contabilidade

Quando o escritório (e-CNPJ da contabilidade) é autorizado no `autXML` dos clientes, **uma única consulta com o certificado da contabilidade** pode trazer NF-es de vários clientes. O NSU é da contabilidade, não de cada cliente. O código atual, porém, modela **um NSU por (companyId × cnpj × ambiente)**, assumindo que o `cnpj` consultado é o do próprio cliente. Isso não cobre o cenário “contador consulta e recebe docs de N clientes” de forma nativa: o NSU da contabilidade seria compartilhado entre todos os clientes, e a atribuição por polo (ownership) é o que separa os documentos.

---

## 5. Cruzamento robusto: e-CNPJ autorizado por outros

### 5.1 Lacunas e riscos (arquitetura)

| # | Lacuna/risco | Evidência |
|---|---|---|
| R1 | **Sem registro explícito de autorização.** Não existe tabela de “CNPJ A autorizou CNPJ B na distribuição”. A autorização é inferida do vínculo certificado↔cliente e de `autXML` no XML. | `dfe-ownership.ts` (só `certificate_clients`/`certificates.client_id`); sem tabela `dfe_autorizados`. |
| R2 | **Cursor por empresa, não por certificado.** Se o mesmo e-CNPJ (contabilidade) está vinculado a N empresas, cada empresa ganha um cursor NSU próprio para o **mesmo CNPJ consultado** → consultas duplicadas do mesmo CNPJ → 656 e bloqueio. | `syncAllCompanies:2192` (`consultationCnpjs` por empresa); `nsuRepo.get(db, client.id, transportCnpj, ...)`. |
| R3 | **Lease por empresa, não por certificado/CNPJ.** `acquireCompanyLease` chave = `companyId`. Duas lanes/empresas usando o **mesmo certificado** não se coordenam. `renewCompanyLease` não tem chamador em produção. | `dfe-company-lease.ts`; knowledge `[siga-xlsx-avaliacao]`. |
| R4 | **Documentos “sem dono” são descartados silenciosamente.** `resolveDfeOwnerCompanyId` retorna `null` quando nenhum polo cadastrado é dono. Para contabilidade consultando clientes não cadastrados, os documentos somem (sem quarentena/pendência). | `dfe-ownership.ts:145-162`. |
| R5 | **Risco de atribuição errada por vínculo excessivo.** Se o certificado da contabilidade for vinculado a uma empresa cliente, `byCompany` da cliente passa a incluir o CNPJ do certificado da contabilidade. | `dfe-ownership.ts:109-117` (raiz-8 aceita com vínculo explícito). |
| R6 | **Rate limit fragmentado.** Orçamento 18/h é por (companyId, cnpj). Mesmo CNPJ consultado por várias empresas multiplica a cota real da SEFAZ. | `dfe-nsu-control.ts:141,164`. |
| R7 | **Throughput insuficiente para multi-cliente.** 18 consultas/hora por CNPJ consultado. Uma contabilidade com 50 clientes autorizados compartilha uma única fila/NSU → gargalo. | `MAX_CONSULTAS_SESSAO=19` em `syncAllCompanies:2159`. |
| R8 | **Isolamento de NSU e dados.** Um único NSU por (empresa, CNPJ) mistura todos os clientes; se o cursor retrocede/quebra, perda de janela. | `dfe-documents.ts:89` `consultaCnpj`; `upsert` consultaCnpj imutável. |
| R9 | **Falha de certificado derruba o CNPJ, mas não há fallback seguro.** Certificado inválido marca `DFE_CERT_ERROR` e pula o CNPJ. | knowledge `[certificado]`. |
| R10 | **Sem health/continuidade mensurável por certificado.** Progresso é por empresa; dashboard por certificado não existe. | knowledge `[status-coleta-entrada-tempo-real]`. |
| R11 | **Identidade/escopo (multi-tenant).** Operador único local, unlock boolean, sem RBAC multioperador. | knowledge `[seguranca-e-cofre]` (gaps). |

### 5.2 Riscos de segurança/auditoria (segurança)

- **Vazamento entre empresas:** se o certificado da contabilidade for vinculado a cliente sem consentimento, a cliente pode “possuir” documentos de outros. Mitigação: vínculo explícito + raiz-8 + ownership por polo. Gap: evento sem nota usa fallback `companyId` (`dfe-sync.ts:1239-1244`).
- **Redação de segredos:** segredos de autenticação não devem vazar em logs/auditoria. Gaps: `actor_auth_method`, `origin_ip` não existem; migração do DF-e do `appendAuditEvent` legado (sem cadeia) para `appendFileAuditEvent` (hash chain + `audit_event_meta`) pendente.
- **Trilha append-only:** `audit_chain` com hash chain já existe; garantir que toda operação de coleta gere evento. Remoção física da trilha só é detectada (não impedida).
- **Certificado compartilhado:** chave privada não deve ser compartilhada entre operadores; acesso mediado (sistema usa a chave em nome do usuário autenticado) é o modelo correto. Confirmar com jurídico/AC.

### 5.3 QA/compliance

- **Cobertura:** 67 cenários executáveis documentados em `docs/qa/QA-COMPLIANCE-DFE-COLETA.md` (10 para CNPJ autorizado, 16 para e-CNPJ autorizado por outros, 41 para saúde contínua).
- **Matriz de risco:** 15 riscos (R1–R15) com cobertura atual vs gaps (parser XLSX sem fixture real, concorrência multiempresa não testada, reconciliação por competência inexistente, lease por `companyId` não por certificado, `ja_arquivado` sem teste, redação de segredos não coberta, isolamento de sessão só em unit).
- **Critérios de saída:** 8 bloqueantes (certificado sem autorização, vazamento entre sessões/clipboard, perda/adulteração de auditoria, XML sem XMLDSig/DV inválido, nota de terceiro sob quem consultou, 16ª sessão derrubando as demais, redação de segredos falhando).
- **Recomendação:** NO-GO hoje para produção; GO COM RESSALVAS para piloto após 4 cenários prioritários + calibração ao vivo + soak 72h + isolamento E2E + redação automatizada.

---

## 6. Proposta de arquitetura robusta

### 6.1 Modelo de dados

- **`dfe_autorizados`** (nova): `id, certificateId, cnpjConsultado(14), cnpjAutorizado(14), origem('sefaz-portal'|'autXML'|'manual'), validFrom, validTo, status, createdAt`. Fonte de verdade da relação “contabilidade X autorizada pelo cliente Y”.
- **`dfe_nsu_control`**: adicionar `certificateId` e mudar chave para `(certificateId, cnpjConsultado, ambiente)` (ou manter companyId + certificateId). Evita cursores duplicados para o mesmo certificado.
- **`dfe_documents`**: já tem `consultaCnpj`; adicionar `certificateId` (proveniência do cert usado) e `ownerResolutionStatus` (`resolved|pending|dropped`) para documentos sem dono não sumirem.
- **`dfe_leases`**: nova dimensão `certificado` (chave = certificateId), além de `empresa`.
- **Bucket de orçamento**: chave por `cnpjConsultado` (não companyId+cnpj) — `dfe_orcamentos` dimensão `distribuicao` por (cnpj, ip).

### 6.2 Filas e reconciliação

- **Fila de consulta DistDFe por certificado** (`dfe_consulta_jobs` ou reuso de `dfe_jobs` com `jobType='dfe_dist_nsu'`): dedupe por `(certificateId, cnpjConsultado, ambiente)`, prioridade, backoff, dead-letter, tentativas.
- **Reconciliador de autorizados**: job periódico que, para cada certificado, lista `dfe_autorizados` ativos e verifica se cada cliente tem documentos coletados na janela (ou “sem movimento” confirmado via maxNSU). Agenda consulta se gap.
- **Reconciliação de posse**: quando novo cliente é cadastrado/vinculado, reprocessar documentos `ownerResolutionStatus='pending'` cujo polo casa.
- **Idempotência global**: índice único em `dfe_documents(chaveAcesso, ambiente)` (hoje por empresa). Se já existe sob outro companyId, não duplicar; registrar conflito em log e manter o dono original (fail-closed).

### 6.3 Lease de certificado (cross-lane)

- Chave de lease = `certificateId` (e CNPJ do titular), não `companyId`. `acquireCompanyLease` → `acquireCertificateLease` com fencing token + TTL + heartbeat + reaper.
- Todos os fluxos (worker, manual) adquirem o mesmo lease antes de usar o cert. Sem lease → skip (nunca “modo livre”).
- `renewCompanyLease` ganha chamador (heartbeat a cada 60s) — hoje ausente.

### 6.4 Rate limit e continuidade

- Orçamento 18/h por `cnpjConsultado` (agregado entre empresas), janela móvel durável, compartilhado.
- Backoff exponencial com jitter por CNPJ; circuit breaker em 656/429/403; max 5 tentativas → `dead` com motivo visível.
- Cooldown 1h **só** quando `ultNsu ≥ maxNsu` (fila drenada); caso contrário retry imediato.
- Fatia por certificado (não por empresa) para justiça entre clientes.
- Health metrics: `lag = maxNsu - ultNsu`, docs/h, erro rate, backoff count, última consulta. Expor via SSE (já há progress events) a partir do serviço que executa — nunca por inferência.

### 6.5 Multi-tenant e isolamento

- Certificado = recurso compartilhado; empresa = dona dos dados. RBAC por cliente na UI (lista branca de recursos por máquina/usuário — já existe para terminal).
- Clipboard/perfil efêmeros por sessão (já é padrão do app).
- Fail-closed: sem certificado válido → status `no_certificate`, sem fallback para certificado local de outro cliente.

### 6.6 Fluxo de coleta robusto (sequência proposta)

```
terminal → autenticação (operador) → checagem permissão (RBAC por cliente)
→ reserva do certificado (lease por certificateId, fencing)
→ checagem de orçamento (por cnpjConsultado)
→ consulta DistDFe (NSU por certificado)
→ inbox cru (tmp+rename) → ownership resolve dono (ou pending)
→ upsert idempotente (global por chave+ambiente)
→ enfileira follow-ups (PDF, ciência, completude)
→ log append-only (hash chain)
→ devolve resultado + atualiza dashboard (SSE a partir do serviço)
→ libera lease
```

---

## 7. Saúde contínua sem bloqueios (foco no DF-e de entrada)

### 7.1 Bloqueios/mitigações próprios do DF-e (entrada)

- **656 (consumo indevido):** orçamento 18/h por CNPJ consultado; backoff 60 min; nunca encurta backoff existente (`registrarBackoff`).
- **cStat 137/138:** drena lotes de até 50 docs até `ultNsu ≥ maxNsu`; 90 dias de disponibilidade.
- **cStat 730:** reposiciona NSU para NSUMin-1 (recuperação de cursor).
- **Certificado inválido/expirado:** `isUsableCertificate()` filtra por validTo/validFrom; `DFE_CERT_ERROR` marca company e pula; certificado inválido não trava os demais.
- **Sessão simultânea:** lease por empresa (hoje) — migrar para lease por certificado (P0) para matriz/filial/compartilhamento.
- **Inbox/quarentena:** raw gravado antes de aplicar; falha determinística vai para quarentena (não trava a fila).

### 7.2 Gaps de saúde (DF-e)

- Lease por empresa não cobre matriz/filial com mesmo certificado; `renewCompanyLease` sem chamador em produção.
- Orçamento 18/h é por (companyId, cnpj) — fragmentado quando o mesmo CNPJ é consultado por várias empresas (contabilidade autorizada).
- Sem health/continuidade mensurável por certificado (progresso é por empresa).
- Sem alertas estruturados para: certificado próximo da expiração, backoff ativo há mais de X horas, empresa sem e-CNPJ vinculado, NSU estagnado (ultNsu == maxNsu há mais de N dias com docs pendentes), inbox/quarentena acumulando.
- Sem recovery manual de NSU na UI para entrada.

### 7.3 Propostas de melhoria (DF-e)

- **Alertas:** certificado próximo da expiração (30/15/7 dias); backoff ativo há mais de X horas; empresa sem e-CNPJ vinculado; NSU estagnado; inbox/quarentena acumulando; taxa de erro > limiar.
- **Rate limit:** monitorar `janelaCount` vs `LIMITE_CONSULTAS_POR_HORA` (18/h) por CNPJ consultado (agregado entre empresas).
- **Rotação:** `upgradePfxCertificate` herda vínculos (`inheritedClientIds`) — manter. Adicionar fallback: ao renovar A1, tentar certificado alternativo da mesma raiz (matriz) se vinculado; senão marcar empresa como `sem_certificado` e notificar.
- **Recovery manual:** reabrir/reprocessar NSU via UI quando cursor corrompido ou janela perdida.
- **Observabilidade:** health metrics por certificado (lag = maxNsu - ultNsu, docs/h, erro rate, backoff count, última consulta) expostas via SSE a partir do serviço de sync (não inferência).


---

## 8. Priorização

### P0 (bloqueia produção multi-cliente)

- **P0.1** Lease por certificado (não por empresa) com heartbeat — evita derrubada de sessão simultânea.
- **P0.2** Orçamento de consultas por `cnpjConsultado` (agregado) — evita 656 por multiplicação.
- **P0.3** Cursor NSU por certificado (não por empresa) — evita duplicação.
- **P0.4** Documentos sem dono → `pending` (não drop) + reconciliação ao cadastrar cliente.
- **P0.5** Fail-closed quando certificado inválido/ausente (sem fallback).

### P1 (robustez e observabilidade)

- **P1.1** Tabela `dfe_autorizados` + reconciliador de autorizados.
- **P1.2** Idempotência global por (chave, ambiente) + detecção de conflito de dono.
- **P1.3** Backoff exponencial com jitter + circuit breaker.
- **P1.4** Health metrics por certificado expostas via SSE.
- **P1.5** RBAC multioperador por cliente (lista branca).

### P2 (escala e UX)

- **P2.1** Fila de consulta por certificado com prioridade/fatia justa.
- **P2.2** Dashboard de saúde (máquina, usuário, recurso) via WebSocket/SSE a partir do serviço.
- **P2.3** Reconciliação periódica de autorizados (sem movimento vs. missing).

---

## 9. Critérios de sucesso mensuráveis

- **Cobertura:** 100% dos clientes com autorização ativa no SEFAZ têm documentos coletados ou status “sem movimento confirmado” em ≤ 7 dias.
- **Zero drop silencioso:** documentos com `ownerResolutionStatus='pending'` < 1% do total; reprocessados em ≤ 24h após cadastro do cliente.
- **Concorrência:** 0 ocorrências de 656 por “múltiplos cursores do mesmo CNPJ” em 30 dias.
- **Sessão simultânea:** 0 falhas de handshake TLS por concorrência de certificado.
- **Throughput:** lag médio `maxNsu - ultNsu` < 50.000 NSU por certificado em regime; p95 < 200.000.
- **Disponibilidade:** coleta retoma automaticamente após reinício (cursor persistido, lease TTL) em ≤ 5 min; 0 “modo livre” com certificado local.
- **Idempotência:** 0 documentos duplicados por (chave, ambiente) no banco.
- **Observabilidade:** dashboard mostra, em tempo real, certificado/em uso/CNPJ consultado/lag/erro — estado vindo do serviço de sync (não inferência).
- **SLA de erro:** 100% das falhas classificadas com retry ou dead visível; 0 falha silenciosa.

---

## 10. Go / No-go

### Go (pode prometer coleta para contabilidade autorizada)

- [ ] Vínculo explícito `certificate_clients` criado com consentimento registrado para cada empresa consultada.
- [ ] Ownership roteia documentos para empresa dona de polo (testes `dfe-company-isolation` passando).
- [ ] Certificado válido (não vencido, não revogado) e titular CNPJ confere com empresa ou matriz/filial.
- [ ] NSU por CNPJ consultado controlado (18/h, backoff 60 min).
- [ ] Auditoria com hash chain registrando consulta e atribuição.
- [ ] Backoff/circuit breaker ativo para 656.
- [ ] Testes de concorrência (multi-empresa, multi-certificado) passando.

### No-go (bloqueante)

- [ ] Compartilhamento de chave privada entre operadores sem acesso mediado.
- [ ] Vínculo `certificate_clients` sem consentimento ou sem validação de matriz/filial.
- [ ] Evento arquivado sob empresa que não é dona de polo (fallback `companyId` sem ownership).
- [ ] Certificado vencido/revogado usado em produção.
- [ ] Ausência de trilha de auditoria para operações de coleta.
- [ ] Lease por empresa não cobrindo matriz/filial com mesmo certificado.
- [ ] Promessa de “contabilidade autorizada” sem confirmar com jurídico/AC a validade da autorização para o ato específico.

---

## 11. Decisões que dependem de jurídico/AC

1. **Validade da autorização de acesso (`autXML`) como mandato** para a contabilidade coletar documentos em nome do cliente — o log do sistema complementa, mas não substitui o mandato.
2. **Emissão de certificado por procuração pública** para pessoas jurídicas (tratamento específico ITI) — confirmar credenciamento do provedor.
3. **Validação de revogação (CRL/OCSP)** — não implementada; confirmar se é exigida para o ato.
4. **LGPD:** consentimento do titular no cadastro de clientes; retenção de XML fiscal; sigilo fiscal. Confirmar política de retenção e anonimização.
5. **Limite de sessões simultâneas (15 por contribuinte no GOV.BR/e-CAC)** — não se aplica diretamente ao DF-e (webservice), mas se o sistema acessar e-CAC/SEFAZ via portal, projetar reserva/fila de certificado.
6. **Procuração eletrônica sem certificado ICP-Brasil** (STJ 2026) — contexto judicial; não autoriza uso genérico de certificado de terceiro. Confirmar escopo.

---

## 12. Evidências principais

- `electron/main/dfe/dfe-ownership.ts:4-16,100-121,145-163`
- `electron/main/dfe/dfe-transport.ts:72-81,115-170,246-441,356`
- `electron/main/dfe/dfe-sync.ts:302,544,1239-1244,2079,2159,2192`
- `electron/main/dfe/repositories/dfe-nsu-control.ts:40,141,164-225`
- `electron/main/dfe/dfe-company-lease.ts:54`
- `electron/main/certificates/service.ts:525-540,837-856,1149-1157`
- `electron/main/db/schema.ts:91-142`
- `knowledge/modulo-dfe.md:14,22,24,41,45`
- `knowledge/portal-siga-ce-nfe-chaves.md:25`
- `knowledge/seguranca-e-cofre.md:14-20`
- `docs/relatorio-triagem-agentica-dfe-656-2026-12-08.md:46`
- `docs/qa/QA-COMPLIANCE-DFE-COLETA.md` (67 cenários)

---

## 13. Próximos passos sugeridos

1. Spike de calibração da relação autorizado (portal SEFAZ) — confirmar se contabilidade autorizada via `autXML` recebe docs e como o sistema atribui por polo.
2. Implementar P0.1 (lease por certificado) + P0.2 (orçamento por `cnpjConsultado`) + P0.3 (cursor NSU por certificado) em migração.
3. Criar tabela `dfe_autorizados` (P1.1) e reconciliador.
4. Adicionar `ownerResolutionStatus` em `dfe_documents` e reprocessamento ao cadastrar cliente (P0.4).
5. Migrar auditoria DF-e do `appendAuditEvent` legado para `appendFileAuditEvent` (hash chain + `audit_event_meta`).
6. Implementar 4 cenários QA prioritários (concorrência multiempresa, isolamento E2E, redação de segredos, `ja_arquivado`) + calibração ao vivo + soak 72h.
7. Revisão jurídica/AC (6 decisões listadas na seção 11).
8. Atualizar `knowledge/modulo-dfe.md` e `knowledge/seguranca-e-cofre.md` após implementação.