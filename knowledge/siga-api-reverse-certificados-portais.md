---
title: Plano API reverse SIGA — certificados e portais governamentais
type: note
tags:
- dfe
- sefaz-ce
- siga
- certificado
- api-reverse
- prioridade-maxima
permalink: aurumbit-portal/siga-api-reverse-certificados-portais
---

# Plano API reverse SIGA — certificados e portais governamentais

- [escopo] Seção focada em certificados ICP-Brasil e portais governamentais (SIGA CE) para o plano de API reverse SIGA com coleta de prioridade máxima. Documento completo em `docs/estudos/PLANO_API_REVERSE_SIGA_CERTIFICADOS_PORTAIS.md`.
- [prioridade] Coleta de chaves de saída pelo SIGA é caminho prioritário de entrada de dados; nenhuma otimização de vazão relaxa fail-closed de certificado/partição.
- [certificado] Apenas A1/PFX exportável. A3/token/HSM/PKCS#11 não suportados. Cofre AES-256-GCM + DPAPI. Seleção mTLS fail-closed por thumbprint SHA-256 (score ≥ 70), allowlist de host, HTTPS obrigatório.
- [sessao] Keycloak broker certificado-digital em `sso.sefaz.ce.gov.br`, clique único em `#social-certificado-digital`, terminação em `/ui/selecao-contribuinte`. Bearer capturado da SPA (JWT em memória), nunca de scripts próprios (nonce `X-AurumBit-Req`). Cookies JSESSIONID/KEYCLOAK na partição persistente.
- [isolamento] Partição `persist:client:<clientId>:cert:<certificateId>`. Lease durável por empresa (fencing, TTL) — um A1 por vez. Limite de 15 sessões simultâneas por contribuinte (RFB/GOV.BR) → reserva/fila, não concorrência livre. Pool mTLS máx. 5 sockets.
- [riscos] Certificado sem relação com a nota é recusado (CNPJ base difere) — contratual. `autXML` não dá posse; certificado só com vínculo `certificate_clients` + raiz-8. Procuração: confirmar com jurídico/AC (certificado de contador liberaria consulta, ingestão exige polo). A3/HSM não suportado. Sigilo fiscal/LGPD: log complementa, não substitui mandato.
- [api-reverse] API não recebe PFX; opera sobre sessão/partição autenticada. Não logar token (redaction). Rotação proativa ≤60 s; expiração bloqueia coleta; revogação a confirmar com AC. Auditoria append-only com hash chain por operação (sem token/cookie/chave).
- [aceite] Critérios de aceite específicos de certificado/portal/coleta listados na seção 6 do documento.
- [juridico] Pontos a confirmar com jurídico/AC: procuração no SIGA, PSC/HSM credenciamento ITI, revogação online, atos personalíssimos, LGPD/retenção, termos anti-bot, limite de sessões do portal estadual.

- relates_to [[Portal SIGA CE e NF-e por chave]]
- relates_to [[Segurança e Cofre]]
- relates_to [[Fonte de token do SIGA (arquitetura alvo)]]
- relates_to [[Ciclo do Bearer do SIGA e estratégias determinísticas]]
- relates_to [[Plano API reverse SIGA DF-e]]
- relates_to [[Segurança e auditoria — API reverse-engineered do SIGA]]
- relates_to [[QA e compliance — API reverse SIGA]]
- relates_to [[UX da coleta de saída SIGA (operador e terminal controlado)]]