---
title: Pesquisa multiagente — coleta DF-e com CNPJ autorizado (contabilidade) e saúde contínua
type: note
tags:
  - dfe
  - fiscal
  - cnpj-autorizado
  - coleta
  - arquitetura
  - seguranca
  - qa
permalink: aurumbit-portal/pesquisa-coleta-dfe-cnpj-autorizado
---

# Pesquisa multiagente — coleta DF-e com CNPJ autorizado

- [escopo] Entrada via `NFeDistribuicaoDFe` (NF-e 55, NFC-e 65, CT-e 57, MDF-e 58), ownership/posse, certificados e-CNPJ, NSU/cursor, rate limit, auditoria, QA.
- [cenário] Contabilidade autorizada no `autXML` de clientes recebe NF-e completa (não resumo) sem manifestação; NSU é do consultado (contador), não do emitente. Código atual modela NSU por (companyId, cnpj, ambiente) — não por certificado — gerando duplicação/656 quando o mesmo e-CNPJ está vinculado a N empresas.
- [lacunas] Sem registro explícito de autorização (`dfe_autorizados` inexistente); lease por empresa (não por certificado); orçamento 18/h por (companyId, cnpj) fragmentado; documentos sem dono descartados silenciosamente; evento sem nota usa fallback `companyId`; redação de segredos pendente; RBAC multioperador inexistente.
- [proposta] Lease por certificado (fencing + heartbeat); orçamento por `cnpjConsultado` agregado; cursor NSU por certificado; `dfe_autorizados`; `ownerResolutionStatus` (pending) + reconciliação ao cadastrar cliente; idempotência global por (chave, ambiente); backoff exponencial com jitter; health metrics via SSE; RBAC por cliente.
- [saúde] Semáforo SVRS global por IP (61–70 min), escalonamento 1h→6h, captcha vira `requer_humano`, certificado inválido pula CNPJ, reaper de jobs presos. Gaps: lease não cobre matriz/filial, bucket “desconhecido” pode ser adotado por vários IPs, sem alertas estruturados.
- [qa] 67 cenários em `docs/qa/QA-COMPLIANCE-DFE-COLETA.md`; 8 bloqueantes; recomendação NO-GO hoje para produção, GO COM RESSALVAS para piloto após 4 cenários prioritários + calibração ao vivo + soak 72h.
- [segurança] 12 ameaças STRIDE; 22 controles (P0 pendentes: allowlist mTLS, teto de download, situação XLSX não grava terminal, lease por certificado, auditoria DF-e na cadeia, proveniência nos jobs); migração do `appendAuditEvent` legado para `appendFileAuditEvent` pendente.
- [jurídico] 6 decisões dependem de jurídico/AC: validade do autXML como mandato, emissão de certificado por procuração, revogação CRL/OCSP, LGPD, limite de sessões, procuração eletrônica sem ICP-Brasil.
- [estudo] Documento completo em `docs/estudos/PESQUISA_COLETA_DFE_CNPJ_AUTORIZADO_2026-12-28.md`.

- relates_to [[Módulo DF-e]]
- relates_to [[Segurança e Cofre]]
- relates_to [[Clientes tipados SIGA/SVRS e status reais da saída]]