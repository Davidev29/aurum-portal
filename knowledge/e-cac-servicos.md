---
title: Módulo e-CAC Serviços (proposta arquitetural)
type: note
tags:
  - ecac
  - arquitetura
  - proposta
permalink: aurumbit-portal/e-cac-servicos
---

# Módulo "e-CAC Serviços" — proposta de arquitetura (somente leitura, não implementado)

## 1. Módulo de obrigações (reuso)

- Arquivo-chave: `electron/main/db/repositories/obligations.ts` (departamentos, obrigações, grupos, vínculos cliente↔obrigação, calendário mensal, baixas de entrega).
- Tabelas (schema.ts): `departments`, `obligations`, `obligationGroups`, `obligationGroupItems`, `clientObligations`, `obligationDeliveries`, `notifications`, `extraHolidays`.
- Calendário: `listMonthOverview(db, month)` (linha ~1007) gera ocorrências por mês com `computeDueDate` (regras dia fixo/dia útil/mês de referência, feriados).
- Conferência de guias: `setDelivery` (linha ~1098) dá baixa; `obligations:protocol`/`protocolBatch` arquivam PDF.
- Catálogo/vínculos: `listObligations`, `setClientObligationLink`, `applyGroup`, `pasteLinks`.
- IPC: `electron/main/ipc/index.ts:731-933` (obrigações) e preloads `electron/preload/index.ts:187-223`.
- Renderer: `src/lib/obligations-queries.ts` (react-query keys) + componentes em `src/components/obligations/*`.

## 2. Módulo DF-e (padrão reutilizável)

- Diretório: `electron/main/dfe/`, `src/lib/dfe-api.ts`, `src/components/dfe/*`, `src/lib/dfe-queries.ts`.
- Coleta por chave: `dfe_chave_jobs` (v43) + `dfe_portal_jobs`/`dfe_portal_scans` (v46) + worker tick 2 min single-flight.
- Ingestão única: `electron/main/dfe/dfe-ingestao.ts` (`validarXmlDfe`/`ingerirEventoDfe`/`persistirDocumentoDfe`) com XMLDSig + DV mod-11 + ownership.
- Filas duráveis: `dfe_jobs` (PDF, ciência, completude), `dfe_inbox_items`, `dfe_quarantine`, `dfe_orcamentos` (v67), `dfe_leases` (v56), `dfe_fila_tentativas` (v68).
- Orçamento por dimensão: `dfe_orcamentos` dimensão `svrs` por IP; breaker 429/656.
- Lease por empresa: `dfe-company-lease.ts` + `dfe_leases` (dimensão `empresa`), fencing.
- Reaper: `consultando` preso, portal `baixando`/`pendente` antigo, docs `COLETANDO` sem job.
- Censo de erros: `dfe_erro_censo` (v56) + `dfe-error-classification.ts`.
- Acervo: `<CLIENTE>\DEPARTAMENTOS\FISCAL\<modelo>\<AAAA>\<AAAA-MM>\<ENTRADA|SAIDA>\<XML|PDF>` via `saveRawXml` (dfe-storage.ts:141) + `derivePdfRelativePath`.
- Novo módulo e-CAC encaixa como "serviço" paralelo: tabela `ecac_servico_jobs` análoga a `dfe_portal_jobs`, worker dedicado com tick, lease por certificado/empresa, ingestão de PDF/HTML via `files/storage` + canonical path.

## 3. SessionManager

- Arquivo: `electron/main/sessions/manager.ts`.
- Abertura: `open(request)` (linha ~332) com `background`, `injectScripts`, `captureAuthorization`, `startUrl`.
- Sessão visível/oculta: `portalHidden`, bounds 0x0 para certificado; `revealPortal` (linha ~1745); `listVisible()` (linha ~1870) filtra workers.
- Certificado: validação de vínculo, instalação Windows, thumbprint.
- `executeInSession(id, script, timeoutMs)` (linha ~1908) via `safeExecute`.
- Captura de resposta: `authorizationFor` (linha ~839), `authorizationExpiraEm`, `esquecerAuthorization`, diagnósticos.
- Template SIGA: `electron/main/dfe/dfe-siga-sessao-fonte.ts` (sessão invisível + fetch intra-página + Bearer).

## 4. Armazenamento de documentos

- Layout canônico: `<CLIENTE>\DEPARTAMENTOS\FISCAL\...` (obrigações: `electron/main/files/storage.ts:322-362` `buildCanonicalFileName`).
- Persistência DF-e: `saveRawXml` (dfe-storage.ts:141) com tmp+rename, hash SHA-256, overwriteIfComplete.
- PDF/HTML: `derivePdfRelativePath` troca segmento `XML`→`PDF`; gerar PDF via `generateDfePdf`/stamp.
- Para e-CAC: reusar `files/storage.ts` canonical path + `saveRawXml`-like para HTML/PDF, com subDir por serviço/competência.

## 5. Padrão de integração

- Contratos: `shared/contracts.ts` (IPC channels + zod schemas).
- Preload: `electron/preload/index.ts` (call/subscribe).
- Main handlers: `electron/main/ipc/index.ts` (registerIpcHandlers) ou módulo dedicado (dfe-handlers.ts).
- Renderer API: `src/lib/*-api.ts` (dfe-api.ts) + `*-queries.ts` (react-query).
- Componentes: `src/components/<modulo>/*`.
- Workers/schedulers: `electron/main/workers`, `electron/main/<modulo>/*-worker.ts`.
- Auditoria: `appendAuditEvent` (db/repositories/audit).

## Desenho recomendado — módulo "e-CAC Serviços"

1. **Tabelas novas** (migração vN): `ecac_servicos` (catálogo de serviços do e-CAC: nome, slug, url, modelo de documento), `ecac_servico_jobs` (fila durável por empresa+serviço+competência, status, tentativas, backoff, lease, lastError, source), `ecac_documentos` (metadados + path XML/PDF/HTML + hash + status), `ecac_leases` (ou reusar `dfe_leases` com dimensão `ecac`).
2. **Worker dedicado** `electron/main/ecac/ecac-worker.ts` (tick 2-5 min, single-flight, lease por certificado) análogo a `dfe-portal-worker`.
3. **Sessão invisível**: reusar `SessionManager.open({ background:true, captureAuthorization:true, injectScripts })` + `executeInSession` (template SIGA) para navegar e-CAC e baixar PDF/HTML; fail-closed se sessão cair.
4. **Ingestão única** `electron/main/ecac/ecac-ingestao.ts` valida (tamanho, DOCTYPE, assinatura se houver), grava via `saveRawXml`-like em layout canônico, upsert metadados, status por política.
5. **Arquivamento**: `<CLIENTE>\DEPARTAMENTOS\FISCAL\e-CAC\<serviço>\<AAAA>\<AAAA-MM>\<PDF|HTML>` (reusar `files/storage.ts` canonical).
6. **IPC/Preload/Renderer**: canal `ecac:*` em `shared/contracts.ts`, handlers em `electron/main/ecac/ecac-handlers.ts`, API `src/lib/ecac-api.ts`, queries `src/lib/ecac-queries.ts`, componentes `src/components/ecac/*`.
7. **Dashboard em tempo real**: estado do worker (WebSocket/SSE ou IPC broadcast) refletindo jobs ativos; nunca inferir.
8. **Fail-safe**: serviço central/worker indisponível → não expor certificado local; sessão fecha e job fica `pendente`/`requer-humano`.
9. **Concorrência**: lease por certificado (matriz/filial mesma raiz-8 compartilham certificado) + fencing; orçamento por dimensão (IP/portal); reaper; censo de erros; tentativas duráveis com backoff.
10. **Auditoria**: `appendAuditEvent` em cada etapa (abertura sessão, download, arquivamento, falha).

## Riscos de concorrência e controle

| Risco | Controle |
|---|---|
| Dois usuários mesmo certificado | Lease por certificado (dfe-company-lease + fencing) + fila explícita |
| Sessão travada/invisível | Reaper de `consultando`/`baixando` presos + orçamento de reinício |
| Portal bloqueia robotizado | Fail-closed, backoff 1h→72h, captcha vira `requer-humano` (sem resolver) |
| Arquivo sobrescrito | `overwriteIfComplete` + tmp+rename + hash |
| Estado inconsistente UI | Cache invalidation throttle + estado vem do worker |

## Recomendação

Opção 2 (agente local + serviço central) para a maior parte; para e-CAC específico, reusar o padrão DF-e/SIGA (sessão invisível + fetch intra-página + ingestão única) — não tentar "abrir qualquer portal" genérico (opção 1) por fragilidade de licença/isolamento. HSM (opção 4) só se houver provedor credenciado e orçamento.
