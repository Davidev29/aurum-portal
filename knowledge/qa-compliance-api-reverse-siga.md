---
title: QA e compliance — API reverse SIGA
type: note
tags:
  - qa
  - compliance
  - siga
  - api-reverse
  - coleta-fiscal
permalink: aurumbit-portal/qa-compliance-api-reverse-siga
---

# QA e compliance — API reverse SIGA

- [proposta] (27/dez/2026) Seção de QA e compliance para o plano de criar uma API reverse do SIGA (cliente HTTP tipado gerado a partir do tráfego real), em `docs/qa/QA-COMPLIANCE-API-REVERSE-SIGA.md`. Cobre estratégia de testes (unit, integração, stress, liveness, e2e Playwright), 40 cenários críticos (coleta por competência, paginação, Bearer 401, sessão expirada, captcha, bloqueio IP, idempotência, XMLDSig), critérios go/no-go para piloto e produção, evidências, riscos de não-teste (R1–R10) e matriz de rastreabilidade (15 requisitos).
- [portais] Portais alvo: SIGA CE (fonte de chaves), Portal SVRS (download XML mTLS), SSO Keycloak (Bearer). Concorrência alvo: 6 empresas/tick, 1 A1 por empresa, 10 downloads/h/IP no SVRS, lease TTL 10 min.
- [veredito] NO-GO hoje para produção; GO COM RESSALVAS para piloto após QA-REV-001..040 verdes + calibração de 1 chave 55 e 1 chave 65 com XMLDSig válido + soak 72 h.
- [bloqueantes] Uso de certificado sem autorização registrada, vazamento entre sessões, perda/adulteração de evento de auditoria, XML sem XMLDSig/DV inválido, captcha resolvido automaticamente, nota de terceiro sob empresa que só consultou.
- [gaps] R1 parser XLSX sem fixture real; R2 concorrência não testada com N empresas simultâneas; R3 reconciliação Parcial inexistente; R4 429 genérico; R5 lease por companyId em memória; R6 `ja_arquivado` sem teste; R7 audit/run com falha engolida; R8 contrato Zod não calibrado; R9 redação de segredos; R10 modo `on` não validado ao vivo.
- relates_to [[Módulo DF-e]]
- relates_to [[Portal SIGA CE e NF-e por chave]]
- relates_to [[Calibração da fonte SIGA (gaps mapeados)]]
- relates_to [[Ciclo do Bearer do SIGA e estratégias determinísticas]]
- relates_to [[Fonte de token do SIGA (arquitetura alvo)]]
- relates_to [[Reverse API Engineer (skill global)]]