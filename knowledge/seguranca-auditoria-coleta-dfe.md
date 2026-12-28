---
title: Segurança e Auditoria — Coleta DF-e (CNPJ autorizado, e-CNPJ, trilha, saúde contínua)
type: note
tags:
  - seguranca
  - auditoria
  - dfe
  - cnpj
  - certificados
  - rbac
permalink: aurumbit-portal/seguranca-auditoria-coleta-dfe
---

# Segurança e Auditoria — Coleta DF-e

> **Status:** análise (subagente segurança/auditoria) · **Data:** 28/12/2026 · **Escopo:** fluxo de
> coleta DF-e (entrada nacional + saída SIGA/portal CE), com foco em (1) CNPJ autorizado e e-CNPJ
> autorizado por outros — riscos de autorização indevida, vazamento entre empresas, posse incorreta;
> (2) trilha append-only, RBAC, menor privilégio, separação de deveres; (3) saúde contínua sem
> bloqueios (certificados, sessões, rate limits, abuse). **Não modifica código.**
>
> Fontes: `knowledge/seguranca-e-cofre.md`, `knowledge/seguranca-auditoria-siga-reverse-api.md`,
> `docs/estudos/SEGURANCA_AUDITORIA_SIGA_REVERSE_API.md`, `electron/main/dfe/dfe-ownership.ts`,
> `electron/main/db/repositories/audit.ts`, `electron/main/db/repositories/audit.ts` (legado),
> `electron/main/db/schema.ts`, `electron/main/dfe/dfe-sync.ts`, `electron/main/dfe/dfe-handlers.ts`,
> `electron/main/security/redaction.ts`, `electron/main/ipc/index.ts`.

---

## 1. Modelo de ameaças

### 1.1 Ativos protegidos

- Certificado digital A1 (PFX + senha) no cofre (AES-256-GCM + DPAPI Windows).
- Bearer/refresh token do SIGA e cookies de sessão Keycloak/SIGA (`JSESSIONID`, `KEYCLOAK_*`).
- CNPJ, chaves de acesso (44 dígitos), valores de nota, dados de destinatários, XML fiscal assinado.
- Acervo em disco (`<CLIENTE>\DEPARTAMENTOS\FISCAL\...`), banco SQLite, trilha de auditoria.
- NSU/cursors, orçamentos de rate limit (`dfe_orcamentos`), leases (`dfe_leases`).

### 1.2 Atores e capacidades

| Ator | Capacidade | Interesse |
|---|---|---|
| Operador legítimo | UI, certificado, cofre desbloqueado | Coletar DF-e |
| Worker automático | Sessão invisível, cofre, fila, orquestrador | Drenar competências |
| Atacante local (disco) | Ler DB, acervo, logs, partição persistente | Exfiltrar PII/chaves/valores |
| Atacante de rede (MITM) | Interceptar tráfego se TLS quebrado | Capturar Bearer/cookies |
| Portal SIGA/SEFAZ (terceiro) | Mudar contrato/layout/resposta | Injetar chaves falsas, quebrar coleta |
| Operador privilegiado (insider) | Acesso ao DB/arquivo | Apagar/editar trilha |

### 1.3 Superfícies e ameaças (STRIDE) — evidências

1. **Exposição de endpoints reverse-engineered (SIGA).** Rotas `/api/v1` sem contrato oficial; mudança de parâmetro pode aceitar entrada não validada. Mitigação parcial: cliente tipado com Zod fail-closed (`electron/main/dfe/siga-api-client.ts`), allowlist de hosts pendente (C4).
2. **Vazamento de Bearer/cookies.** Captura só no main via `webRequest.onBeforeSendHeaders`; risco de log acidental e persistência em partição `persist:`. Evidência: `knowledge/seguranca-auditoria-siga-reverse-api.md` §2.2 item 2; limpeza de partição pendente (C9/§7).
3. **PII em logs/acervo.** CNPJ, chave, valor, destinatário em respostas/erros. Mitigação: `electron/main/security/redaction.ts` (`redactRecord`/`redactString`/`redactUrl`) + `sanitizeError` em `dfe-sync.ts` (mascara CNPJ 14 dígitos e chave 44 dígitos).
4. **Captcha/desafio humano.** SIGA pode exigir humano; automação não pode resolver. Mitigação: classificado como `requer-humano` (v69), nunca resolvido.
5. **Injeção de chave de terceiro / falsificação.** XLSX pode trazer chave de outro emitente ou DV inválido. Mitigação: DV mod-11 na ingestão (`dfe-chave.ts`), emitente ∈ permitidos, posse por `dfe-ownership.ts`. **Gap:** enfileiramento ainda aceita 44 dígitos (DV só na ingestão) — chave com DV inválido entra na fila e é recusada/quarentenada no download.
6. **Replay de status terminal.** "Cancelada" do SIGA sobrescrevendo documento completo. Mitigação: situação do XLSX não grava status terminal sobre documento existente; status só por `dfe-status-policy.ts`; terminais nunca regridem. **Gap:** C7 pendente (situação do XLSX não grava status terminal — parcial).
7. **Abuso de rate limit / IP bloqueado.** SVRS ~10 consultas/h por IP. Mitigação: contador único por IP em `dfe_orcamentos` (dimensão `svrs`), breaker durável escalonado (v67). **Gap:** spoofing de IP/headers proibido mas não há enforcement técnico (C15 parcial).
8. **Exfiltração via partição persistente.** Cookies persistem após fechar. Mitigação: limpeza serializada por partição pendente (§7).
9. **Zip bomb / XLSX malicioso.** Parser fail-closed; teto de bytes; DOCTYPE/ENTITY recusados; entrada descartada no unzip = erro fatal.
10. **Tampering da trilha de auditoria.** Operador privilegiado apaga/edita linha. Mitigação: triggers `no_update`/`no_delete` no SQLite; hash chain. **Gap:** remoção física do arquivo inteiro não é impedida (P2 — WORM/cópia externa).
11. **Vazamento entre empresas (posse incorreta).** Documento recebido por um certificado atribuído à empresa dona de polo real (emitente/destinatário/tomador/remetente/expedidor/recebedor); `autXML` NÃO dá posse. Fonte única: `electron/main/dfe/dfe-ownership.ts`. **Risco residual:** matriz/filial só compartilha certificado com vínculo explícito e mesma raiz-8; vínculo explícito pode ser mal configurado (sem revalidação em runtime de posse do certificado pelo operador).
12. **CNPJ autorizado indevidamente (e-CNPJ por outros).** Certificado A1 pode estar vinculado a empresa errada via `certificate_clients` ou vínculo legado `certificates.client_id`; a regra de raiz-8 permite matriz/filial compartilhar certificado. **Risco:** operador pode vincular certificado a empresa sem autorização real do titular (sem mandato/consentimento registrado); não há reautenticação do titular no vínculo.

---

## 2. Controles necessários (priorizados)

Legenda: **P0** = bloqueante para piloto; **P1** = antes de produção; **P2** = endurecimento.

| # | Controle | Prioridade | Status | Evidência |
|---|---|---|---|---|
| C1 | Bearer/cookies nunca logados nem persistidos; captura só no main | P0 | Parcial | `webRequest.onBeforeSendHeaders` em SIGA; redação OK |
| C2 | Redação automática de segredos em log/auditoria | P0 | Implementado | `redaction.ts`, `sanitizeError` em `dfe-sync.ts` |
| C3 | Cofre AES-256-GCM + DPAPI; senha nunca em log | P0 | Implementado | `knowledge/seguranca-e-cofre.md` |
| C4 | Allowlist de hosts no `createMtlsFetch` (cert só para host esperado) | P0 | **Pendente** | `nfe-portal-ce-client.ts`, `svrs-download-xml-client.ts` |
| C5 | Teto de download antes de `readFile` | P0 | **Pendente** | `dfe-http-limits.ts` (50 MB/XML, 128 MB/DF-e, 32 MB/portal) |
| C6 | Parser XLSX fail-closed: DV mod-11, emitente ∈ permitidos, DOCTYPE/ENTITY, zip bomb | P0 | Parcial | `dfe-siga-xlsx.ts`; DV só na ingestão |
| C7 | Situação do XLSX não grava status terminal sobre documento existente | P0 | **Pendente** | `dfe-status-policy.ts` |
| C8 | XMLDSig em eventos (ingestão única) | P0 | Implementado | `dfe-xml-security.ts`, `dfe-ingestao.ts` |
| C9 | Posse por `dfe-ownership` (emitente/polos reais; autXML não dá posse) | P0 | Implementado | `dfe-ownership.ts`, `resolveDfeOwnerCompanyId` |
| C10 | Idempotência da fila (`enqueue` por empresa+chave; unique index) | P0 | Implementado | `dfe_portal_jobs`, `dfe_chave_jobs` |
| C11 | Não sobrescrever arquivos no acervo (tmp+rename, NSU+hash) | P0 | Implementado | `dfe-storage.ts`, `dfe-acervo-layout.ts` |
| C12 | Lease por certificado durável compartilhado entre lanes | P0 | Parcial | `dfe-company-lease.ts` (por companyId em memória; fachada de `dfe_leases`) |
| C13 | Auditoria DF-e na cadeia append-only com autoria | P0 | **Pendente** | DF-e usa `appendAuditEvent` legado (sem cadeia) — `ipc/index.ts:445-458`, `dfe-handlers.ts` |
| C14 | Proveniência nos jobs (`certificate_id`/thumbprint, CNPJ efetivo, solicitante, batch) | P0 | **Pendente** | `dfe_portal_jobs`, `dfe_chave_jobs` sem colunas de proveniência |
| C15 | Rate limit único por IP + breaker durável escalonado | P0 | Parcial | `dfe_orcamentos` dimensão `svrs` (v67); spoofing não enforced |
| C16 | Partição isolada por cliente+certificado; seleção mTLS por allowlist | P0 | Parcial | `sessions/partition.ts`, `manager.ts` |
| C17 | Sessão de worker invisível (nunca aparece na UI) | P0 | Implementado | `SessionManager.listVisible()` |
| C18 | Captcha nunca resolvido; `requer-humano` | P0 | Implementado | v69, `dfe-svrs-resolucao-captcha.ts` |
| C19 | RBAC/SoD multioperador (admin ≠ usuário ≠ auditor) | P1 | **Não implementado** | Operador único local; `unlock` é boolean sem reautenticação |
| C20 | Reautenticação para operações sensíveis (unlock não é boolean) | P1 | **Pendente** | `ipc/index.ts:1651` (`app:unlock` sem senha) |
| C21 | Assinatura de lotes de auditoria com HSM/KMS (não-repúdio) | P2 | Não implementado | Hoje âncora é cofre local |
| C22 | Cópia externa/separada do domínio administrativo (WORM) | P2 | Não implementado | Quem tem acesso ao DB pode apagar o arquivo inteiro |

### 2.1 Menor privilégio e separação de deveres

- Quem **administra** (configura certificado, empresa, cofre) ≠ quem **usa** (coleta) ≠ quem **audita** (lê trilha). Hoje o app é monousuário; a separação é lógica (perfis). Se multioperador for introduzido, RBAC + ABAC (cliente, recurso, horário, tipo de operação) com deny-by-default e revogação valendo na próxima requisição (não no próximo login).
- Certificado só é usado por empresa com vínculo explícito (`certificate_clients`) ou CNPJ exato; matriz/filial só compartilha certificado com vínculo explícito e mesma raiz-8 (`dfe-ownership.ts`).
- Worker automático roda em sessão invisível e nunca recebe privilégios de UI (`listVisible()`).
- **Gap de autorização de certificado (e-CNPJ por outros):** não há registro de mandato/consentimento do titular no vínculo `certificate_clients`; o operador pode vincular um certificado a uma empresa sem prova de autorização. Recomenda-se exigir `mandate_id` + consentimento registrado (como em `document_mandates`) antes de permitir uso do certificado em coleta.

### 2.2 Validação de posse (CNPJ autorizado)

- `companyOwnsCnpj` / `resolveDfeOwnerCompanyId` em `dfe-ownership.ts` são a fonte única: documento atribuído à empresa dona de polo real; `autXML` não dá posse; raiz-8 sem vínculo explícito não conta.
- `companyCnpjSet` em `dfe-sync.ts` usa `ownership.byCompany` (cadastro + certificados vinculados), nunca NSU control nem autXML.
- **Risco residual de posse incorreta:** (a) vínculo `certificate_clients` pode ser criado sem validação de que o certificado pertence ao titular da empresa (CNPJ do certificado vs CNPJ do cliente verificado apenas por raiz-8, não por igualdade exata em todos os casos — sócio PF é autorizado pelo vínculo em si); (b) a regra de matriz/filial por raiz-8 assume que mesma raiz = mesmo grupo econômico, o que nem sempre é verdade (holdings, fusões); (c) não há revalidação em runtime de que o certificado ainda está válido/vinculado ao operar.

---

## 3. Campos de log obrigatórios (trilha de auditoria)

Esquema mínimo exigido. Mapeamento para o código atual (fonte: `docs/estudos/SEGURANCA_AUDITORIA_SIGA_REVERSE_API.md` §8):

| Campo exigido | Onde existe hoje | Gap |
|---|---|---|
| `timestamp_utc` (NTP) | `audit_events.created_at` (ISO local) | Sem offset NTP persistido; `ntpOffsetMs` só no módulo de arquivos (`appendFileAuditEvent`) |
| `actor_id` | `audit_event_meta.actor_id` | OK (módulo de arquivos) |
| `actor_auth_method` | — | **Gap:** não existe; adicionar (ex.: `certificate`, `password`, `dpapi`) |
| `client_id` (titular) | `metadata.clientId` (módulo de arquivos) | Genérico `appendAuditEvent` não tem |
| `mandate_id` | `audit_event_meta.mandate_id` | OK (módulo de arquivos) |
| `resource` (portal+serviço) | `audit_event_meta.resource` | OK, mas DF-e usa caminho legado |
| `action` (consulta/assinatura/exportação) | `audit_events.type` | OK |
| `outcome` (sucesso/falha/negado) | `audit_event_meta.outcome` | OK (módulo de arquivos) |
| `session_id` | `audit_event_meta.session_id` | OK (módulo de arquivos) |
| `correlation_id` | `audit_event_meta.correlation_id` | OK (módulo de arquivos) |
| `protocolo_do_portal` | — | **Gap:** não existe; adicionar (ex.: NSU, id da solicitação SIGA, protocolo SVRS) |
| `hash_do_documento` | `metadata.sha256` (módulo de arquivos) | Genérico não tem; DF-e precisa |
| `origin_ip` | — | **Gap:** não existe; adicionar |

**Gaps explícitos a fechar antes do piloto:** `actor_auth_method`, `protocolo_do_portal`, `origin_ip`, e migrar a auditoria do DF-e para a cadeia append-only com autoria (hoje usa o caminho legado `appendAuditEvent` sem cadeia). Sem esses campos, a trilha não é defensável em auditoria.

### 3.1 Integridade da trilha

- **Append-only:** triggers `no_update`/`no_delete` no SQLite (implementado para `audit_events` — confirmado em `verifyChain`).
- **Hash chain:** `audit_chain` com `hashPrev`/`hash` (implementado no módulo de arquivos); verificação periódica (`verifyChain`/`verifyChainChunked`) detecta edição/remoção.
- **Assinatura de lotes com HSM/KMS:** não implementado (P2); hoje a âncora é o cofre local.
- **Cópia externa/separada:** não implementado (P2); quem administra o sistema não pode apagar a evidência — hoje quem tem acesso ao DB pode apagar o arquivo inteiro.
- **NTP:** horário sincronizado; `ntpOffsetMs` registrado quando conhecido (só no módulo de arquivos).
- **Retenção definida por política legal/contratual:** pendente (§5 LGPD).
- **Atenção:** hash chain **detecta** adulteração; não impede que um operador privilegiado apague o arquivo. Por isso a camada de armazenamento (WORM/Object Lock) é parte do controle e está como P2.

### 3.2 Evidências de código (trilha legada no DF-e)

- `electron/main/ipc/index.ts:445-458`: função `audit` local chama `appendAuditEvent(db, { type, entity, entityId, metadata })` (caminho legado, sem cadeia, sem autoria).
- `electron/main/dfe/dfe-handlers.ts:85-90`: `DfeHandlerDeps.audit` tipado como `(type, entity, entityId, metadata?) => void` — sem `actor_id`, `session_id`, `correlation_id`, `mandate_id`.
- `electron/main/db/repositories/audit.ts:26-37`: `appendAuditEvent` grava apenas `id, type, entity, entityId, metadata, createdAt` — sem hash chain, sem `audit_event_meta`, sem `audit_chain`.
- Em contraste, `electron/main/files/audit.ts:234-332` (`appendFileAuditEvent`) grava `audit_events + audit_event_meta + audit_chain` em transação com hash chain e autoria — modelo a reusar no DF-e.

---

## 4. Saúde contínua da coleta sem bloqueios

### 4.1 Segurança de certificados

- Cofre AES-256-GCM + DPAPI; senha nunca em log; certificado inválido marca empresa como `DFE_CERT_ERROR` e pula sem travar demais (`knowledge/seguranca-e-cofre.md`).
- **Gap:** A3 não-exportável só via sessão Windows; A1 em arquivo no cofre. Sem HSM/PSC credenciado (recomendado para escritório multi-CNPJ — confirmar com jurídico/AC).
- **Gap:** certificado pode ser usado por empresa sem prova de autorização (mandato) — ver §2.1.

### 4.2 Sessões

- Partição isolada por cliente+certificado; seleção mTLS por allowlist (parcial).
- Sessão de worker invisível (`listVisible()` filtra workers no IPC/broadcast); erros de worker não notificam o operador; avisos modais/diálogos nativos dispensados automaticamente (`modulo-dfe.md` [siga-visibilidade]).
- **Gap:** partição persistente mantém cookies após fechar (LGPD); limpeza serializada por partição pendente; texto da UI deve refletir persistência.

### 4.3 Rate limits e anti-abuso

- Quota SVRS ~10 consultas/h por IP; contador único por IP em `dfe_orcamentos` (dimensão `svrs`); dimensão `desconhecido` adotada até o IP real ser conhecido (v67).
- Breaker durável: bloqueio escalonado 1 h → 2 h → 4 h → 6 h (teto) em recusas consecutivas; `registrarBloqueioPortal` escala.
- Pausa da lane de chaves enquanto `portalBloqueadoAte`; `dueWhere` só reenvia job `bloqueado` quando `nextRetryAt` vence.
- Circuit breaker em captcha/429/403: sem retry automático para captcha; backoff 1 h → 72 h, máx. 5 tentativas.
- **Proibido:** spoofing de `X-Forwarded-For`, proxy de saída para renovar IP, troca de `AURUMBIT_SVRS_IP` em runtime. `ipPortal` resolve uma vez por processo. **Gap:** enforcement técnico ausente (apenas convenção).

### 4.4 Monitoramento e alertas (proposta de hardening)

- Alertar quando `verifyChain` retorna `ok=false` (adulteração detectada).
- Alertar quando breaker de rate limit entra em bloqueio (portal bloqueado > 1 h).
- Alertar quando empresa marcada `DFE_CERT_ERROR` (certificado inválido).
- Alertar quando job vai para `requer-humano` (captcha) — intervenção humana necessária.
- Alertar quando posse falha (`attribution_mismatch`) — possível tentativa de injeção de chave de terceiro.
- Alertar quando `dfe_portal_jobs` acumula jobs `bloqueado` sem progresso por > 24 h.
- Dashboard em tempo real de saúde da coleta (já existe `DfeColetaStatus`/`DfeColetaCandidatoLegenda` no renderer).
- Métricas de throughput por empresa/certificado (jobs/min, erros/min, bloqueios).

---

## 5. LGPD e retenção (depende de jurídico/compliance)

- Cookies persistentes: partição `persist:` mantém cookies após fechar; limpar armazenamento serializado por partição; expurgo de partição ao encerrar sessão de worker.
- Dados fiscais: XML em claro no acervo (gap); cofre só para segredos, não para XML. Criptografia do acervo em repouso é P2, depende de performance e chave de recuperação.
- Consentimento: titular no cadastro de clientes; `PRIVACY.md` e `TERMS.md` em `docs/`.
- Consulta externa: BrasilAPI opt-in.
- Retenção/expurgo: XML, runs e auditoria; LGPD exige prazo definido por política legal/contratual. **Decisão de compliance pendente:** prazo de retenção (7 anos fiscais típico, mas confirmar com contador/jurídico), expurgo automático vs manual, tombstone na auditoria.
- Exclusão: direito de exclusão do titular; acervo e DB devem suportar remoção com tombstone na trilha (não apagar evidência silenciosamente).
- Minimização: auditoria usa HMAC do caminho (`fileAuditResource`), nunca basename/path/CPF; redação automática.

---

## 6. Riscos residuais

- **Remoção física da trilha:** hash chain detecta edição, mas operador privilegiado pode apagar o arquivo inteiro. Mitigação parcial: cópia externa (P2) e permissões de SO. Risco aceito até P2.
- **SHA-1 em XMLDSig:** não mitiga colisão; aceito por compatibilidade com SEFAZ.
- **Cadeia ICP-Brasil/revogação não validada:** certificado embutido é a âncora; risco de cert revogado aceito. Decisão de compliance se precisar validação completa.
- **Captcha humano:** automação não supera; empresa fica estacionada até intervenção humana. Risco operacional, não de segurança.
- **Mudança de contrato do SIGA:** endpoints reverse-engineered podem mudar sem aviso; cliente tipado fail-closed minimiza, mas pode parar a coleta. Risco de disponibilidade.
- **Operador único:** sem RBAC multioperador, SoD é lógica; risco de concentração aceito no MVP. P1 antes de multioperador.
- **Acervo em claro:** XML não cifrado em repouso; risco de exfiltração local. P2.
- **Vínculo de certificado sem mandato:** operador pode vincular certificado a empresa sem prova de autorização do titular (e-CNPJ por outros). Risco de autorização indevida. P1.
- **Matriz/filial por raiz-8:** assume mesmo grupo econômico; pode atribuir documento à empresa errada em holdings. P1 (validar vínculo explícito).

---

## 7. Critérios de compliance e go/no-go

Baseado em `docs/estudos/SEGURANCA_AUDITORIA_SIGA_REVERSE_API.md` §9. Todos P0 devem estar verdes.

1. XLSX zip bomb não derruba o processo; entrada descartada no unzip = erro fatal, não "0 chaves".
2. XLSX truncado/DOCTYPE/ENTITY recusados.
3. Chave de terceiro (emitente ∉ permitidos) não entra no acervo, mesmo com rede.
4. Replay de "Cancelada" do SIGA sobre documento completo não rebaixa o status.
5. Evento XML forjado (assinatura inválida) vai para quarentena, não é aplicado.
6. Lease entre lanes: duas lanes na mesma partição não disparam reload próprio; 401 velho não apaga token novo.
7. Atribuição na cadeia de auditoria: `actor_id`, `mandate_id`, `session_id`, `correlation_id` presentes em toda operação DF-e.
8. Redação: nenhum Bearer/cookie/PFX/senha/CNPJ em claro em log ou auditoria.
9. Allowlist mTLS: certificado não é apresentado a host fora da allowlist.
10. Cofre bloqueado: operação falha fechada, sem bypass.
11. Breaker de rate limit: após bloqueio, lane pausa e reagenda; sem spoofing de IP.
12. Download gigante (> teto) abortado antes de `readFile`.
13. Imutabilidade: triggers `no_update`/`no_delete` ativos; `verifyChain` retorna `ok=true`.
14. Captcha nunca resolvido; classificado como `requer-humano`.
15. Partição persistente limpa no encerramento; sem cookies residuais.
16. Campos de auditoria gap (`actor_auth_method`, `protocolo_do_portal`, `origin_ip`) implementados OU justificativa documentada de por que não se aplicam.
17. (Novo) Vínculo de certificado exige mandato/consentimento do titular registrado antes de uso em coleta.
18. (Novo) Posse validada: documento atribuído apenas à empresa dona de polo real; `autXML` não dá posse (teste de regressão).

**Go:** todos os 16+ itens verdes + calibração viva em 1 empresa CE (RR FRIOS) com evidência.
**No-go:** qualquer item P0 vermelho.

---

## 8. Decisões que dependem de jurídico/compliance (segurança não substitui)

1. **Uso de procuração no SIGA:** base jurídica para coletar em nome de terceiros (contador).
2. **Termos de uso e anti-bot do SIGA:** o que fazer quando exigir humano; se automação oculta viola ToS.
3. **Retenção/expurgo:** prazo (fiscal típico 7 anos) e tombstone na auditoria.
4. **Criptografia do acervo em repouso:** impacto em performance e recuperação.
5. **Validação de cadeia ICP-Brasil/revogação:** se necessário para não-repúdio.
6. **Assinatura de lotes de auditoria com HSM/KMS:** custo e operação.
7. **Cópia externa da trilha (WORM):** onde armazenar, quem controla.
8. **Direito de exclusão (LGPD):** como remover dados do titular mantendo evidência.
9. **HSM/PSC credenciado ITI para escritório multi-CNPJ:** confirmar com jurídico/AC antes de centralizar A1 de terceiros.
10. **Mandato de certificado (e-CNPJ por outros):** formato e validade jurídica do consentimento do titular.

---

## 9. Próximos passos

1. Fechar gaps P0: C4, C5, C7, C12, C13, C14, e campos de auditoria (§3).
2. Migrar auditoria DF-e para a cadeia append-only com autoria (reusar `appendFileAuditEvent` ou equivalente DF-e) — `dfe-handlers.ts` e `ipc/index.ts`.
3. Adicionar colunas de proveniência em `dfe_portal_jobs`/`dfe_chave_jobs` (`certificate_id`, thumbprint, CNPJ efetivo, solicitante, batch).
4. Implementar mandato/consentimento para vínculo de certificado (reusar padrão `document_mandates`).
5. Implementar RBAC/SoD lógico documentado (P1) se multioperador for introduzido.
6. Implementar reautenticação para unlock (P1).
7. Implementar alertas de saúde contínua (§4.4).
8. Calibração viva em 1 empresa CE (RR FRIOS) com evidência de cada critério de aceite.
9. Revisão jurídica dos 10 itens de §8 antes do piloto.
10. Atualizar `knowledge/seguranca-e-cofre.md` com o status dos controles após implementação.

---

## Referências

- `knowledge/seguranca-e-cofre.md`
- `knowledge/seguranca-auditoria-siga-reverse-api.md`
- `docs/estudos/SEGURANCA_AUDITORIA_SIGA_REVERSE_API.md`
- `electron/main/dfe/dfe-ownership.ts`
- `electron/main/db/repositories/audit.ts`
- `electron/main/files/audit.ts`
- `electron/main/db/schema.ts`
- `electron/main/dfe/dfe-sync.ts`
- `electron/main/dfe/dfe-handlers.ts`
- `electron/main/security/redaction.ts`
- `electron/main/ipc/index.ts`
- NIST RBAC: https://csrc.nist.gov/projects/role-based-access-control
- NIST 800-63B sessões: https://pages.nist.gov/800-63-3-Implementation-Resources/63B/Session/
- Guia de logging à prova de adulteração: https://nhimg.org/tamper-evident-logging-guide
- relates_to [[Módulo DF-e]]
- relates_to [[Segurança e Cofre]]
- relates_to [[Segurança e auditoria — API reverse SIGA (DF-e saída)]]
