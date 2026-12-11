---
title: Subsistemas do Main
type: note
tags:
- arquitetura
- electron
- subsistemas
permalink: aurumbit-portal/subsistemas-main
---

# Subsistemas do Main (electron/main/*)

- [vault] vault/: crypto.ts (AES-256-GCM), key-store.ts (chave-mestra via DPAPI/safeStorage), service.ts (API do cofre), integrity.ts (verificação no boot), backup.ts (.pvbackup).
- [certificados] certificates/: core.ts, parse.ts (PFX), icp-chain.ts (cadeia ICP-Brasil), windows-store.ts (Cert:\CurrentUser\My), service.ts, worker-client.ts (parsing em worker).
- [sessoes] sessions/: manager.ts (WebContentsView por sessão), partition.ts (persist:client:<id>[:cert:<id>]), selection.ts (seleção do certificado no handshake TLS), context-registry.ts, auth-url.ts, loading-overlay.ts.
- [pdf] pdf/: sign.ts, cms.ts (CMS/PKCS#7), timestamp.ts (RFC 3161), incremental.ts (preserva assinaturas existentes), page-geometry.ts, stamp.ts + stamp-logo.ts (carimbo visual), verify.ts, pick.ts, worker-client.ts (assinatura em worker).
- [documents] documents/: watcher.ts (chokidar), automation.ts, anchor-suggestions.ts, extract-worker-client.ts, delivery-reconciliation.ts, protocol.ts.
- [files] files/: container.ts, storage.ts, explorer.ts, client-folders.ts, system-folders.ts, canonical-worker.ts, purge.ts + retention.ts (política de retenção), template-source.ts, audit.ts (verificação de hash chain em chunks).
- [recipes] recipes/: runner.ts, recorder.ts, agent.ts, core.ts, fallback.ts, human-input.ts, interrupted.ts, readiness.ts - receitas de login dirigidas por agente com fallback e input humano.
- [integrations] integrations/brasil-api.ts: consulta CNPJ opt-in.
- [clients] clients/enrichment.ts: enriquecimento de cadastro.
- [notifications] notifications/obligations-scheduler.ts: agendador de lembretes de vencimento.
- [diagnostics] diagnostics/certificate-test.ts: teste de apresentação mTLS do certificado.
- [generated-artifacts] generated-artifacts/service.ts: artefatos gerados (PDFs, relatórios).
- [repos] db/repositories/: acesso tipado às tabelas por domínio.

- relates_to [[Processo Principal (Electron Main)]]
- relates_to [[Segurança e Cofre]]
