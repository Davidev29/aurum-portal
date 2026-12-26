---
title: e-CAC Serviços (Receita Federal) — mapeamento e estudo
type: note
tags:
  - ecac
  - receita-federal
  - integra-contador
  - servicos
  - fiscal
permalink: aurumbit-portal/ecac-servicos
---

# e-CAC Serviços (Receita Federal)

Estudo multiagente (3 subagentes: arquitetura, menus/viabilidade, compliance/QA) sobre automação dos serviços do e-CAC. Documento completo em `docs/estudos/ESTUDO_ECAC_SERVICOS.md`.

- [veredito] (25/dez/2026) NÃO fazer reverse-engineering (scraping) dos serviços do e-CAC: a SERPRO afirma explicitamente que web scraping do e-CAC é instável frente a mudanças frequentes de interface (portais JSF/ASP.NET com hCaptcha, antiabuso e mudanças de layout). A via oficial é a **API do e-CAC via Integra Contador** (SERPRO): 44+ serviços REST/JSON sobre HTTPS, autenticação por certificado e-CNPJ ICP-Brasil, contratação via Loja SERPRO. Produção: **NO-GO** (calibração viva, auditoria fail-closed/hash-chain, RBAC/SoD, isolamento/concorrência sem testes). Homologação controlada: **GO COM RESSALVAS** após bloqueantes mínimos.
- [servicos-mapeados] Situação Fiscal (SITFIS), Consulta de Débitos (dívida ativa), Parcelamento do Simples Nacional (PARCSN/PARCSN-ESP/PERTSN/RELPSN + MEI), DCTFWeb, Caixa Postal, Procurações RFB, Recálculo de guias DAS, Coleta de boletos de parcelamento.
- [calendario] Boleto de parcelamento disponível a partir do dia 10 do mês; guias DAS vencem dia 20; recálculo 1/dia/empresa; parcelamento Simples mínimo 2 parcelas, R$ 300,00/parcela, até 60 parcelas.
- [suporte-atual] O app suporta o e-CAC como portal de sessão (builtin `builtin-ecac`, login zero-tela com certificado, revelação atômica) mas NÃO automatiza nenhum serviço. Tudo o que existe de automação fiscal no repo é DFe/NFSe/SIGA.
- [arquitetura-recomendada] Opção 2 (agente local + serviço central Integra Contador), reusando padrão DF-e/SIGA: sessão invisível + fetch intra-página + ingestão única + filas duráveis + orçamento + lease + reaper + censo. Módulo novo `electron/main/ecac/` com tabelas `ecac_servicos`, `ecac_servico_jobs`, `ecac_documentos`, lease reusando `dfe_leases` com dimensão `ecac`.
- [integracao-obrigacoes] Quando o módulo e-CAC coleta um artefato, verifica se a obrigação correspondente existe no módulo de obrigações (por CNPJ + competência + tipo de documento); se existir mock/protocolo já arquivado, correlaciona (idempotência por sha256+fonte, como `client_revenue_imports`); arquiva no acervo canônico e atualiza a baixa da obrigação (`setDelivery`); registra no histórico de faturamento se aplicável.
- [compliance] Bloqueantes para piloto: concorrência (EC-CC-01..05), auditoria (EC-AU-01..06), LGPD minimização (EC-CO-01), rastreabilidade (EC-CO-03), calibração viva (ao menos 1 artefato coletado com protocolo), `verifyChain` ok=true com eventos e-CAC reais. Auditoria fail-closed/hash-chain para eventos e-CAC (hoje DF-e usa `appendAuditEvent` fora da cadeia, best-effort). NTP confiável para carimbo. RBAC/SoD e mandato para assinatura. Isolamento/concorrência sob carga sem testes. XMLDSig para artefatos XML.
- [ordem-implementacao] 1. Situação Fiscal (SITFIS), 2. Consulta de Débitos, 3. Caixa Postal, 4. Parcelamento do Simples Nacional, 5. DCTFWeb, 6. Procurações RFB, 7. Recálculo de guias DAS.
- [riscos] Martelada por bypass de cota (gate de orçamento), certificado errado (thumbprint+allowlist+fail-closed), vazão (Integra Contador), mudanças no portal (manter draft até validação), LGPD (isolamento+RBAC+mascaramento+auditoria fail-closed), artefato sobrescrito (tmp+rename+hash).
- [juridico] Validade da procuração eletrônica por serviço; retenção LGPD; contratação Integra Contador (Loja SERPRO); responsabilidade por uso indevido; confirmar com AC se PSC é credenciado pelo ITI.

- relates_to [[Módulo DF-e]]
- relates_to [[Faturamento de Declarações (PGDAS/ECF)]]
- relates_to [[Protocolo e Substituição de Documentos]]
- relates_to [[Segurança e Cofre]]
- relates_to [[Renderer e Telas]]
