# Segurança e auditoria — API reverse-engineered do SIGA (coleta de saída DF-e)

> **Status:** proposta · **Data:** 27/12/2026 · **Público:** desenvolvedores e auditores ·
> **Fonte de verdade:** `electron/main/dfe/dfe-siga-*.ts`, `electron/main/db/repositories/audit.ts`,
> `electron/main/security/redaction.ts`, `knowledge/seguranca-e-cofre.md`.

Seção de segurança e auditoria do plano de criação de uma **API reverse-engineered do
SIGA (SEFAZ-CE)** para a coleta de saída (NF-e 55 / NFC-e 65) no módulo DF-e. A coleta tem
prioridade máxima, mas nenhum ganho de vazão justifica quebrar confidencialidade,
integridade, rastreabilidade ou conformidade (LGPD). A fonte SIGA ainda não está ligada em
produção; esta seção é bloqueante para o piloto (ver `docs/estudos/FLUXO_SIGA_SAIDA_MULTIEMPRESA.md` §13).

---

## 1. Escopo e ativos

- **Ativos protegidos:** certificado digital A1 (PFX + senha) no cofre; Bearer/refresh token do
  SIGA; cookies de sessão do Keycloak/SIGA (`JSESSIONID`, `KEYCLOAK_*`); CNPJ, chaves de
  acesso (44 dígitos), valores de nota, dados de destinatários; XML fiscal (assinado); acervo em
  disco; trilha de auditoria.
- **Superfície de ataque:** endpoints `/api/v1` do SIGA reverse-engineered (sem contrato
  oficial); sessão oculta do Electron (`BrowserWindow` invisível); partição persistente
  `persist:`; cofre local; banco SQLite; acervo em disco; renderer (IPC).
- **Atores:** operador local (único hoje, sem RBAC multioperador); worker automático
  (sistema); SEFAZ-CE/SIGA (terceiro não confiável do ponto de vista de contrato); atacante
  local com acesso ao disco/DB.

---

## 2. Modelo de ameaças

### 2.1 Atores e capacidades

| Ator | Capacidade | Interesse |
|---|---|---|
| Operador legítimo | UI, certificado, cofre desbloqueado | Coletar saída |
| Worker automático | Sessão invisível, cofre, fila | Drenar competências |
| Atacante local (disco) | Ler DB, acervo, logs, partição | Exfiltrar PII/chaves/valores |
| Atacante de rede (MITM local) | Interceptar tráfego se TLS quebrado | Capturar Bearer/cookies |
| SIGA/SEFAZ (mudança de contrato) | Alterar resposta/layout | Injetar chaves falsas, quebrar coleta |

### 2.2 Superfícies e ameaças (STRIDE)

1. **Exposição de endpoints reverse-engineered.** Rotas `/api/v1/unidades/{cnpj}/...` não são
   contrato oficial; mudança de parâmetro (`tipo-operacao`, `dat-referencia`) pode virar 400
   silencioso ou, pior, aceitar entrada não validada. **Mitigação:** cliente tipado com Zod
   fail-closed (`siga-api-client.ts`), allowlist de hosts, validação de resposta antes de
   enfileirar; nunca confiar em `status` do SIGA como verdade fiscal.
2. **Vazamento de Bearer/cookies.** Token em memória por partição; risco de log acidental,
   persistência em partição `persist:`, envio ao renderer, captura por script injetado. **Mitigação:**
   captura só no main via `webRequest.onBeforeSendHeaders`; nunca vai ao renderer/log; redação
   automática; geração com invalidação CAS; limpeza na última sessão da partição.
3. **PII em logs/acervo.** CNPJ, chave, valor, destinatário aparecem em respostas e erros.
   **Mitigação:** redaction por nome de chave e por valor (PEM, blob, URL); recurso de auditoria
   como `files:<rootId>:<hmac_path16>` (nunca basename/path/CPF); chaves mascaradas em log.
4. **Captcha / desafio humano.** SIGA pode exigir humano; automação não pode resolver.
   **Mitigação:** nunca resolver captcha; classificar como `requer-humano` com motivo e próxima
   verificação (v69); backoff; empresa reagendada sozinha.
5. **Injeção de chave de terceiro / falsificação.** XLSX pode trazer chave de outro emitente
   ou DV inválido. **Mitigação:** DV mod-11 na ingestão; emitente ∈ permitidos; posse por
   `dfe-ownership`; chave de terceiro nunca entra no acervo do consultante.
6. **Replay de status terminal.** "Cancelada" do SIGA sobrescrevendo documento completo.
   **Mitigação:** situação do XLSX não grava status terminal sobre documento existente; status só
   por `dfe-status-policy`; terminais nunca regridem.
7. **Abuso de rate limit / IP bloqueado.** SVRS permite ~10 consultas/h por IP (quota real);
   exceder bloqueia o IP por horas. **Mitigação:** contador único por IP (`dfe_orcamentos`
   dimensão `svrs`), breaker durável escalonado, pausa da lane de chaves enquanto bloqueado.
8. **Manipulação de headers/IP.** Tentativa de contornar quota trocando IP/headers. **Mitigação:**
   proibido; `ipPortal` resolve `AURUMBIT_SVRS_IP` → IPv4 não interno → `desconhecido`; sem
   spoofing; sem proxy de saída para "renovar" IP.
9. **Exfiltração via partição persistente.** Cookies persistem após fechar (LGPD e texto da UI
   desatualizado). **Mitigação:** limpar armazenamento serializado por partição; sessão de
   worker com orçamento de reinício; expurgo de partição ao encerrar.
10. **Zip bomb / XLSX malicioso.** XLSX é ZIP; entrada descartada no unzip pode mascarar "0
    chaves". **Mitigação:** parser fail-closed; teto de bytes; DOCTYPE/ENTITY recusados; entrada
    descartada no unzip = erro fatal.
11. **Tampering da trilha de auditoria.** Operador privilegiado apaga/edita linha. **Mitigação:**
    triggers `no_update`/`no_delete`; hash chain; camada de armazenamento (WORM) — ver §6.

### 2.3 Dados sensíveis (PII fiscal)

CNPJ, chave de acesso, valores, destinatários, XML assinado. Regra: **nunca em log claro,
nunca no renderer sem necessidade, nunca em auditoria como texto livre.** Redação automática
em `redactRecord`/`redactString`/`redactUrl`.

---

## 3. Controles (priorizados)

Legenda: **P0** = bloqueante para piloto; **P1** = antes de produção; **P2** = endurecimento.

| # | Controle | Prioridade | Status |
|---|---|---|---|
| C1 | Bearer/cookies nunca logados nem persistidos; captura só no main | P0 | Implementado (parcial) |
| C2 | Redação automática de segredos em log/auditoria | P0 | Implementado |
| C3 | Cofre AES-256-GCM + DPAPI; senha nunca em log | P0 | Implementado |
| C4 | Allowlist de hosts no `createMtlsFetch` (cert só para host esperado) | P0 | Pendente |
| C5 | Teto de download antes de `readFile` (evitar gigante) | P0 | Pendente |
| C6 | Parser XLSX fail-closed: DV mod-11, emitente ∈ permitidos, DOCTYPE/ENTITY, zip bomb | P0 | Implementado (parcial) |
| C7 | Situação do XLSX não grava status terminal sobre documento existente | P0 | Pendente |
| C8 | XMLDSig em eventos (ingestão única) | P0 | Implementado |
| C9 | Posse por `dfe-ownership` (emitente/polos reais; autXML não dá posse) | P0 | Implementado |
| C10 | Idempotência da fila (`enqueue` por empresa+chave; unique index) | P0 | Implementado |
| C11 | Não sobrescrever arquivos no acervo (tmp+rename, NSU+hash) | P0 | Implementado |
| C12 | Lease por certificado durável compartilhado entre lanes | P0 | Parcial (por companyId em memória) |
| C13 | Auditoria DF-e na cadeia append-only com autoria | P0 | Pendente (usa caminho legado) |
| C14 | Proveniência nos jobs (`certificate_id`/thumbprint, CNPJ efetivo, solicitante, batch) | P0 | Pendente |
| C15 | Rate limit único por IP + breaker durável escalonado | P0 | Implementado (parcial) |
| C16 | Partição isolada por cliente+certificado; seleção mTLS por allowlist | P0 | Implementado |
| C17 | Sessão de worker invisível (nunca aparece na UI) | P0 | Implementado |
| C18 | Captcha nunca resolvido; `requer-humano` | P0 | Implementado |
| C19 | RBAC/SoD multioperador (admin ≠ usuário ≠ auditor) | P1 | Não implementado (operador único) |
| C20 | Reautenticação para operações sensíveis (unlock não é boolean) | P1 | Pendente |
| C21 | Assinatura de lotes de auditoria com HSM/KMS (não-repúdio) | P2 | Não implementado |
| C22 | Cópia externa/separada do domínio administrativo (WORM) | P2 | Não implementado |

### 3.1 Menor privilégio e separação de deveres

- Quem **administra** (configura certificado, empresa, cofre) ≠ quem **usa** (coleta) ≠ quem
  **audita** (lê trilha). Hoje o app é monousuário; a separação é lógica (perfis). Se multioperador
  for introduzido, RBAC + ABAC (cliente, recurso, horário, tipo de operação) com deny-by-default
  e revogação valendo na próxima requisição (não no próximo login).
- Certificado só é usado por empresa com vínculo explícito (`certificate_clients`) ou CNPJ exato;
  matriz/filial só compartilha certificado com vínculo explícito e mesma raiz-8.
- Worker automático roda em sessão invisível e nunca recebe privilégios de UI.

---

## 4. Proteção de credenciais

- **Bearer:** capturado apenas no main via `webRequest.onBeforeSendHeaders` filtrado em
  `https://siga.sefaz.ce.gov.br/api/v1/*`; guardado em memória por partição com geração;
  `authorizationFor` descarta vencido na leitura; nunca vai ao renderer/log; hook de página é
  fallback, nunca cria/renova/persiste.
- **Renovação:** proativa a <60 s do `exp`; reativa 1× por loop em 401 via `renovarComProva`
  (não recarrega se token tem folga); `renovarPagina` esquece token na geração corrente e
  recarrega.
- **401 atrasado:** carrega a geração usada; não apaga token novo renovado por outra lane.
- **Cookies:** jar escopado por host; redirects manuais preservam `JSESSIONID`; partição
  `persist:` mantém cookies após fechar → limpar armazenamento serializado por partição no
  encerramento e no reset.
- **Certificado A1:** no cofre cifrado AES-256-GCM com AAD por certificado; senha nunca em log;
  certificado inválido marca empresa como `DFE_CERT_ERROR` e pula sem travar demais.
- **Rotação:** Bearer rotaciona via Keycloak (refresh_token grant, `client_id=painelind-frontend`);
  certificado rotaciona por importação no cofre; senha do cofre protegida por DPAPI.
- **Nunca expor chave ao terminal cliente:** chave privada nunca em arquivo comum; HSM/PSC ou
  cofre com política. Aqui: cofre local (A1 em arquivo); A3 não-exportável só via sessão Windows.
- **Env/arquivo:** segredos via cofre/DPAPI, não em `.env` comum; probe usa PFX via env apenas
  em spike, nunca em produção.
- **Partição isolada:** `partição por cliente+certificado`; duas lanes compartilham o mesmo
  estado de token; trava de partição serializa operações destrutivas (limpar, reload, gatilho).

---

## 5. Rate limiting e anti-abuso

- **Quota SVRS:** ~10 consultas/h por IP (medido ao vivo). Contador único por IP em
  `dfe_orcamentos` (dimensão `svrs`), dimensão `desconhecido` adotada até o IP real ser conhecido.
- **Breaker durável:** bloqueio escalonado 1 h → 2 h → 4 h → 6 h (teto) em recusas consecutivas;
  `registrarBloqueioPortal` escala; breaker em processo (`svrs-download-xml-client.ts`) sincroniza.
- **Pausa da lane de chaves:** enquanto `portalBloqueadoAte`, `runChaveRecoveryInternal` pausa
  (retorna sem claim); `dueWhere` só reenvia job `bloqueado` quando `nextRetryAt` vence.
- **Circuit breaker em captcha/429/403:** sem retry automático para captcha; backoff 1 h → 72 h,
  máx. 5 tentativas.
- **Não manipular headers/IPs:** proibido spoofing de `X-Forwarded-For`, proxy de saída para
  renovar IP, ou troca de `AURUMBIT_SVRS_IP` em runtime. `ipPortal` resolve uma vez por
  processo. Abuso viola ToS da SEFAZ e pode bloquear o contribuinte.
- **Throttle por empresa:** worker drena serial por empresa; lease por empresa (fachada de
  `dfe_leases` dimensão `empresa`); semáforo global (2) na fila do portal.

---

## 6. Integridade de dados

- **XMLDSig:** validação em `dfe-xml-security.ts` (C14N 1.0 inclusiva, digest do elemento
  assinado, RSA-SHA1/256, certificado embutido, validade e CNPJ do CN; no evento o escopo de
  cada Signature resolve o Id repetido). Falha determinística → quarentena.
- **DV mod-11:** validado na ingestão (`dfe-chave.ts`); enfileiramento ainda aceita 44 dígitos,
  então chave com DV inválido entra na fila e é recusada/quarentenada no download (gap a fechar).
- **Posse/emitente:** nota recebida atribuída à empresa dona de polo real (emitente/destinatário/
  tomador/remetente/expedidor/recebedor); `autXML` NÃO dá posse; matriz/filial só com vínculo
  explícito. Fonte única: `dfe-ownership.ts`.
- **Idempotência:** `enqueue` por empresa+chave (unique index); jobs não-terminais retomados;
  `upsert` de documento com status monotônico (`COLETANDO < RESUMO < AGUARDANDO_CIENCIA <
  COMPLETO`); terminais nunca regridem.
- **Não sobrescrever arquivos:** inbox grava docZip cru sob `dfe-inbox/` (tmp+rename, NSU+hash);
  acervo usa tmp+rename; worker de integridade realoca só depois de persistir novo caminho;
  cópias antigas removidas só após persistência.
- **Tetos HTTP/inflate:** `dfe-http-limits.ts` (50 MB por XML, 128 MB por resposta DF-e,
  32 MB portal; `gunzip` com `maxOutputLength`); DOCTYPE/ENTITY recusados.
- **Limitações assumidas:** cadeia ICP-Brasil/revogação não validadas (certificado embutido é a
  âncora); SHA-1 não mitiga colisão. Decisão de compliance se precisar validação de cadeia.

---

## 7. LGPD e retenção

- **Cookies persistentes:** partição `persist:` mantém cookies após fechar; limpar armazenamento
  serializado por partição; expurgo de partição ao encerrar sessão de worker; texto da UI deve
  refletir persistência.
- **Dados fiscais:** XML em claro no acervo (gap); cofre só para segredos, não para XML. Decisão
  de compliance: criptografia do acervo em repouso é P2, depende de performance e de chave
  de recuperação.
- **Consentimento:** titular no cadastro de clientes; `PRIVACY.md` e `TERMS.md` em `docs/`.
- **Consulta externa:** BrasilAPI opt-in.
- **Retenção/expurgo:** XML, runs e auditoria; LGPD exige prazo definido por política
  legal/contratual. **Decisão de compliance pendente:** prazo de retenção (7 anos fiscais típico,
  mas confirmar com contador/jurídico), expurgo automático vs manual, tombstone na auditoria.
- **Exclusão:** direito de exclusão do titular; acervo e DB devem suportar remoção com
  tombstone na trilha (não apagar evidência silenciosamente).
- **Minimização:** auditoria usa HMAC do caminho, nunca basename/path/CPF; redação automática.

---

## 8. Trilha de auditoria — campos obrigatórios

Esquema mínimo exigido (especialista). Mapeamento para o código atual:

| Campo exigido | Onde existe hoje | Gap |
|---|---|---|
| `timestamp_utc` (NTP) | `audit_events.created_at` (ISO local) | Sem offset NTP persistido; `ntpOffsetMs` só no módulo de arquivos |
| `actor_id` | `audit_event_meta.actor_id` | OK (módulo de arquivos) |
| `actor_auth_method` | — | **Gap:** não existe; adicionar |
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

**Gaps explícitos a fechar antes do piloto:** `actor_auth_method`, `protocolo_do_portal`,
`origin_ip`, e migrar a auditoria do DF-e para a cadeia append-only com autoria (hoje usa o
caminho legado `appendAuditEvent` sem cadeia). Sem esses campos, a trilha não é defensável em
auditoria.

### 8.1 Integridade da trilha

- **Append-only:** triggers `no_update`/`no_delete` no SQLite (implementado para `audit_events`).
- **Hash chain:** `audit_chain` com `hashPrev`/`hash` (implementado no módulo de arquivos);
  verificação periódica (`verifyChain`/`verifyChainChunked`) detecta edição/remoção.
- **Assinatura de lotes com HSM/KMS:** não implementado (P2); hoje a âncora é o cofre local.
- **Cópia externa/separada:** não implementado (P2); quem administra o sistema não pode apagar
  a evidência — hoje quem tem acesso ao DB pode apagar o arquivo inteiro.
- **NTP:** horário sincronizado; `ntpOffsetMs` registrado quando conhecido.
- **Retenção definida por política legal/contratual:** pendente (§7).
- **Atenção:** hash chain **detecta** adulteração; não impede que um operador privilegiado apague
  o arquivo. Por isso a camada de armazenamento (WORM/Object Lock) é parte do controle e está
  como P2.

---

## 9. Critérios de aceite de segurança (go/no-go)

Baseado em `FLUXO_SIGA_SAIDA_MULTIEMPRESA.md` §9 e §13. Todos P0 devem estar verdes.

1. XLSX zip bomb não derruba o processo; entrada descartada no unzip = erro fatal, não "0 chaves".
2. XLSX truncado/DOCTYPE/ENTITY recusados.
3. Chave de terceiro (emitente ∉ permitidos) não entra no acervo, mesmo com rede.
4. Replay de "Cancelada" do SIGA sobre documento completo não rebaixa o status.
5. Evento XML forjado (assinatura inválida) vai para quarentena, não é aplicado.
6. Lease entre lanes: duas lanes na mesma partição não disparam reload próprio; 401 velho não
   apaga token novo.
7. Atribuição na cadeia de auditoria: `actor_id`, `mandate_id`, `session_id`, `correlation_id`
   presentes em toda operação DF-e.
8. Redação: nenhum Bearer/cookie/PFX/senha/CNPJ em claro em log ou auditoria.
9. Allowlist mTLS: certificado não é apresentado a host fora da allowlist.
10. Cofre bloqueado: operação falha fechada, sem bypass.
11. Breaker de rate limit: após bloqueio, lane pausa e reagenda; sem spoofing de IP.
12. Download gigante (> teto) abortado antes de `readFile`.
13. Imutabilidade: triggers `no_update`/`no_delete` ativos; `verifyChain` retorna `ok=true`.
14. Captcha nunca resolvido; classificado como `requer-humano`.
15. Partição persistente limpa no encerramento; sem cookies residuais.
16. Campos de auditoria gap (`actor_auth_method`, `protocolo_do_portal`, `origin_ip`) implementados
    OU justificativa documentada de por que não se aplicam.

**Go:** todos os 16 itens verdes + calibração viva em 1 empresa CE (RR FRIOS) com evidência.
**No-go:** qualquer item P0 vermelho.

---

## 10. Riscos residuais

- **Remoção física da trilha:** hash chain detecta edição, mas operador privilegiado pode apagar
  o arquivo inteiro. Mitigação parcial: cópia externa (P2) e permissões de SO. Risco aceito até P2.
- **SHA-1 em XMLDSig:** não mitiga colisão; aceito por compatibilidade com SEFAZ.
- **Cadeia ICP-Brasil/revogação não validada:** certificado embutido é a âncora; risco de cert
  revogado aceito. Decisão de compliance se precisar validação completa.
- **Captcha humano:** automação não supera; empresa fica estacionada até intervenção humana.
  Risco operacional, não de segurança.
- **Mudança de contrato do SIGA:** endpoints reverse-engineered podem mudar sem aviso; cliente
  tipado fail-closed minimiza, mas pode parar a coleta. Risco de disponibilidade.
- **Operador único:** sem RBAC multioperador, SoD é lógica; risco de concentração aceito no
  MVP. P1 antes de multioperador.
- **Acervo em claro:** XML não cifrado em repouso; risco de exfiltração local. P2.

---

## 11. Decisões que dependem de jurídico/compliance (segurança não substitui)

1. **Uso de procuração no SIGA:** base jurídica para coletar em nome de terceiros (contador).
2. **Termos de uso e anti-bot do SIGA:** o que fazer quando exigir humano; se automação oculta
   viola ToS.
3. **Retenção/expurgo:** prazo (fiscal típico 7 anos) e tombstone na auditoria.
4. **Criptografia do acervo em repouso:** impacto em performance e recuperação.
5. **Validação de cadeia ICP-Brasil/revogação:** se necessário para não-repúdio.
6. **Assinatura de lotes de auditoria com HSM/KMS:** custo e operação.
7. **Cópia externa da trilha (WORM):** onde armazenar, quem controla.
8. **Direito de exclusão (LGPD):** como remover dados do titular mantendo evidência.

---

## 12. Próximos passos

1. Fechar gaps P0: C4, C5, C7, C12, C13, C14, e campos de auditoria (§8).
2. Migrar auditoria DF-e para a cadeia append-only com autoria (reusar `appendFileAuditEvent`
   ou equivalente DF-e).
3. Implementar RBAC/SoD lógico documentado (P1) se multioperador for introduzido.
4. Calibração viva em 1 empresa CE (RR FRIOS) com evidência de cada critério de aceite.
5. Revisão jurídica dos 8 itens de §11 antes do piloto.
6. Atualizar `knowledge/seguranca-e-cofre.md` com o status dos controles após implementação.

---

## Referências

- [Módulo DF-e](../knowledge/modulo-dfe.md)
- [Segurança e Cofre](../knowledge/seguranca-e-cofre.md)
- [Portal SIGA CE e NF-e por chave](../knowledge/portal-siga-ce-nfe-chaves.md)
- [Calibração da fonte SIGA (gaps)](../knowledge/siga-calib-gaps.md)
- [Ciclo do Bearer do SIGA](../knowledge/siga-bearer-ciclo.md)
- [Fonte de token do SIGA](../knowledge/siga-fonte-token.md)
- [FLUXO_SIGA_SAIDA_MULTIEMPRESA.md](./FLUXO_SIGA_SAIDA_MULTIEMPRESA.md)
- NIST RBAC: https://csrc.nist.gov/projects/role-based-access-control
- NIST 800-63B sessões: https://pages.nist.gov/800-63-3-Implementation-Resources/63B/Session/
- Guia de logging à prova de adulteração: https://nhimg.org/tamper-evident-logging-guide
