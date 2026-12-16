---
title: NFS-e - Arquitetura Interna
type: note
tags:
- nfse
- arquitetura
- hexagonal
permalink: aurumbit-portal/nfse-arquitetura-interna
---

# NFS-e - Arquitetura Interna (electron/main/nfse)

- [estrutura] Organização em camadas: application/, domain/, infrastructure/ e handlers.ts - arquitetura hexagonal (porta NfseGateway com adaptadores, ADR 0012).
- [regras] Tenant = prestador; tomador é filho; perfil versionado (ADR 0014). Fila persistente com lease, idempotência e consulta pré-retry (ADR 0013).
- [dominio] Regras fiscais no domain/; casos de uso em application/; transporte mTLS/ADN em infrastructure/; IPC em handlers.ts (renderer só fala por IPC - ADR 0011).
- [documentos] `domain/documento-nfse.ts` é o classificador único (nota x evento x DPS x desconhecido); `domain/status-nfse.ts` é a máquina de estados (cancelada terminal); `application/eventos-nfse.ts` absorve eventos em `nfse_events`, arquiva o XML e reaplica à nota-pai; `application/acervo-normalizacao.ts` classifica o legado por `tipo_documento` e indexa eventos; `infrastructure/danfse-renderer.ts` é fail-closed (sem PDF para não-nota).
- [modo] Somente coleta desde o ADR 0019; o worker DF-e e a Central de notas consomem a coleta (ADR 0020).
- [docs] docs/NFSE_PADRAO_ATUAL.md, docs/NFSE_GUARDRAILS.md, docs/NFSE_VALIDACAO_FLUXO.md e ADRs 0011-0020.

- relates_to [[Módulo NFS-e]]
- relates_to [[Processo Principal (Electron Main)]]
