# Estudo Multiagente — e-CAC Serviços (Receita Federal)

> **Status:** proposta (estudo) · **Data:** 25/dez/2026 · **Público:** desenvolvimento, arquitetura, QA e compliance
> **Método:** 3 agentes em paralelo (arquitetura / menus+viabilidade / compliance-QA) + síntese.
> **Fonte de verdade:** `knowledge/ecac-servicos.md`, `knowledge/clientes-tipados-siga-svrs.md`, `docs/estudos/ESTUDO_STORE_ECAC_ZERO_TELA.md`.

---

## 0. Veredito executivo (leia primeiro)

1. **Não fazer reverse-engineering (scraping) dos serviços do e-CAC.** A SERPRO afirma explicitamente que web scraping do e-CAC é instável frente a mudanças frequentes de interface (portais JSF/ASP.NET com hCaptcha, antiabuso e mudanças de layout). A via oficial é a **API do e-CAC via Integra Contador** (SERPRO): 44+ serviços REST/JSON sobre HTTPS, autenticação por certificado e-CNPJ ICP-Brasil, contratação via Loja SERPRO.
2. **O app já suporta o e-CAC como portal de sessão** (builtin `builtin-ecac`, login zero-tela com certificado, revelação atômica) — mas **não automatiza** nenhum serviço de coleta. Tudo o que existe de automação fiscal no repo é DFe/NFSe/SIGA.
3. **O desenho recomendado é "Opção 2"**: agente local + serviço central (Integra Contador), reusando o padrão DF-e/SIGA (sessão invisível + fetch intra-página + ingestão única + filas duráveis + orçamento + lease + reaper + censo). HSM (opção 4) apenas se houver provedor credenciado e orçamento.
4. **Produção: NO-GO** (calibração viva, auditoria fail-closed/hash-chain, RBAC/SoD, isolamento/concorrência sem testes). **Homologação controlada: GO COM RESSALVAS** após bloqueantes mínimos.

---

## 1. Serviços do e-CAC mapeados (matriz de viabilidade)

| Serviço | O que entrega | Portal (JSF) | Integra Contador (API) | Reverse-eng. | Recomendação |
|---|---|---|---|---|---|---|
| **Situação Fiscal (SITFIS)** | Relatório de situação fiscal perante RFB e PGFN (pendências, omissões, dívida ativa) — Portaria RFB/PGFN 1.751/2014 | JSF/ASP.NET, relatório assíncrono, captcha | `SITFIS`: `SOLICITARPROTOCOLO91` + `RELATORIOSITFIS92` (PDF base64) | Baixa | **Usar API** |
| **Consulta de Débitos (dívida ativa)** | Se o contribuinte está em dívida ativa (MEI via `DIVIDAATIVA24`; PJ via SITFIS) | Portal JSF | MEI: `DIVIDAATIVA24`; PJ: SITFIS | Baixa | **Usar API** |
| **Parcelamento do Simples Nacional** | PARCSN, PARCSN Especial, PERTSN, RELPSN (e MEI: PARCMEI, PARCMEI Especial, PERTMEI, RELPMEI) | Portal Simples/e-CAC, JSF | `PARCSN`/`PARCSN-ESP`/`PERTSN`/`RELPSN` (consultar pedidos, parcelamento, detalhe, parcelas, emitir DAS) | Baixa | **Usar API** |
| **DCTFWeb** | Transmissão e consulta da DCTF, geração de DARF | Portal e-CAC, JSF | `Integra-DCTFWeb` | Baixa | **Usar API** |
| **Caixa Postal** | Mensagens e intimações oficiais da RFB (88 milhões em 2024) | Portal e-CAC, JSF | `CAIXAPOSTAL`: `MSGCONTRIBUINTE61`, `MSGDETALHAMENTO62`, `INNOVAMSG63` | Média | **Usar API** |
| **Procurações RFB** | Procuração eletrônica para contador/representante (cadastro/cancelamento no e-CAC) | Portal e-CAC, JSF | `PROCURACOES`: `OBTERPROCURACAO41` (validade, sistemas) | Média | **API para consulta; cadastro/cancelamento só no portal** |
| **Recálculo de guias DAS** | Função do PGDAS-D ("Consolidar para outra data"/"Gerar DAS em atraso") | PGDAS-D, 1 recálculo/dia/empresa | Não exposto; SICALC calcula acréscimos | Baixa | **Portal assistido ou SICALC** |
| **Coleta de boletos de parcelamento** | Emitir DAS de parcela (disponível a partir do dia 10) | Portal, disponível a partir do dia 10 | `PARCSN`: `PARCELASPARAGERAR162` + `GERARDAS161` (PDF base64) | Baixa | **Usar API** |

---

## 2. Calendário de disponibilidade

| Artefato | Disponibilidade | Observação |
|---|---|---|
| **Boleto de parcelamento** | Parcelas (exceto a primeira) disponíveis para impressão a partir do **dia 10** do mês da parcela | Vencimento no último dia útil do mês |
| **Guias DAS** | Vencimento dia 20 (prorrogado para o dia útil seguinte) | DAS em atraso recalculável com data de pagamento |
| **Recálculo** | 1 recálculo por dia por empresa (DAS e DARF de DCTFWeb) | — |
| **Parcelamento Simples** | Mínimo 2 parcelas, valor mínimo R$ 300,00/parcela, até 60 parcelas | — |
| **Declarações/recibos** | Por competência (mensal/anual conforme obrigação) | Coletar após prazo de entrega + disponibilidade no portal |

---

## 3. Arquitetura reutilizável (padrão DF-e/SIGA)

### 3.1 Camadas a reutilizar

| Componente | Padrão DF-e/SIGA | Arquivo de referência |
|---|---|---|
| **Sessão invisível** | `SessionManager.open({background:true, captureAuthorization:true, injectScripts})` + `executeInSession` | `electron/main/dfe/dfe-siga-sessao-fonte.ts` |
| **Fetch intra-página** | Bearer capturado do main em cada chamada; hook de página como fallback | `dfe-siga-sessao-fonte.ts:325-343` |
| **Ingestão única** | `validarXmlDfe`/`persistirDocumentoDfe` (DV mod-11, DOCTYPE/ENTITY, XMLDSig, posse, status-policy) | `electron/main/dfe/dfe-ingestao.ts` |
| **Filas duráveis** | `dfe_chave_jobs` (CAS, backoff, idempotência); `dfe_portal_jobs` (lease por empresa) | `repositories/dfe-chave-jobs.ts`, `repositories/dfe-portal-jobs.ts` |
| **Orçamento** | `dfe_orcamentos` por dimensão (SEFAZ por CNPJ, SVRS por IP) | `repositories/dfe-orcamentos.ts`, `repositories/dfe-portal-consumo.ts` |
| **Lease** | `dfe_leases` (CAS + fencing token + TTL + heartbeat) | `repositories/dfe-leases.ts`, `dfe-company-lease.ts` |
| **Reaper** | `consultando` preso, `baixando` antigo, documentos `COLETANDO` sem job | `dfe-chave-recovery.ts:723-799` |
| **Censo de erros** | `dfe_erro_censo` + fingerprint normalizado + promoção humana | `repositories/dfe-erro-censo.ts`, `orquestrador/censo-erros.ts` |
| **Classificação de erros** | `classificarCStat` / `classificarHttp` / `classificarFalhaSiga` | `dfe-error-classification.ts`, `dfe-siga-sessao-fonte.ts` |
| **Auditoria** | `appendAuditEvent` (best-effort) + `appendFileAuditEvent` (hash chain, fail-closed) | `db/repositories/audit.ts`, `files/audit.ts` |
| **Acervo** | `<CLIENTE>\DEPARTAMENTOS\FISCAL\<modelo>\<AAAA>\<AAAA-MM>\<ENTRADA\|SAIDA>\<XML\|PDF>` | `files/storage.ts:322-362` |
| **IPC** | Contratos Zod em `shared/contracts.ts`, preload, handlers dedicados | `electron/main/dfe/dfe-handlers.ts` |
| **UI** | Componentes em `src/components/dfe/*`, queries em `src/lib/dfe-queries.ts`, API em `src/lib/dfe-api.ts` | `src/components/dfe/dfe-requer-humano-section.tsx` |

### 3.2 Desenho recomendado para "e-CAC Serviços"

```
electron/main/ecac/
├── ecac-worker.ts          # tick, single-flight, lease por certificado
├── ecac-ingestao.ts        # validação + gravação canônica + upsert + status
├── ecac-sessao-fonte.ts    # sessão invisível + fetch intra-página (template SIGA)
├── ecac-error-classification.ts
└── repositories/
    ├── ecac-servicos.ts    # catálogo de serviços (situação fiscal, débitos, parcelamento, ...)
    ├── ecac-jobs.ts        # fila durável por (empresa, serviço, competência)
    └── ecac-documentos.ts  # artefatos coletados (PDF/HTML/JSON) + idempotência
```

- **Tabelas novas:** `ecac_servicos`, `ecac_servico_jobs`, `ecac_documentos`, lease (reusar `dfe_leases` com dimensão `ecac`).
- **Arquivamento:** `<CLIENTE>\DEPARTAMENTOS\FISCAL\e-CAC\<serviço>\<AAAA>\<AAAA-MM>\<PDF|HTML|JSON>`.
- **IPC:** `ecac:*` em `shared/contracts.ts`, handlers dedicados, API `src/lib/ecac-api.ts`, queries `src/lib/ecac-queries.ts`, componentes `src/components/ecac/*`.
- **Dashboard:** em tempo real refletindo estado do worker (throttle, nunca debounce).
- **Concorrência:** lease por certificado + fencing, orçamento por dimensão, reaper, censo de erros, backoff 1h→72h, captcha vira `requer-humano`.

### 3.3 Integração com o módulo de obrigações

O módulo de obrigações (`src/components/obligations/*`, `electron/main/db/repositories/obligations.ts`) já tem:
- Calendário mensal (`listMonthOverview` ~1007)
- Baixa de guias (`setDelivery` ~1098)
- Catálogo de obrigações (`obligations`, `obligationGroups`, `clientObligations`)
- Conferência de documentos (dropzone, reconhecimento, protocolo)

**Ponto de integração:** quando o módulo e-CAC coleta um artefato (declaração, recibo, guia DAS, boleto de parcelamento), ele:
1. Verifica se a obrigação correspondente existe no módulo de obrigações (por CNPJ + competência + tipo de documento).
2. Se existir um mock/protocolo já arquivado, correlaciona (idempotência por sha256+fonte, como `client_revenue_imports`).
3. Arquiva o artefato no acervo canônico e atualiza a baixa da obrigação (`setDelivery`).
4. Registra no histórico de faturamento se aplicável (como `revenue-collector.ts` faz para declarações).

---

## 4. Requisitos de compliance/QA (veredito)

- **Produção: NO-GO** (calibração viva, auditoria fail-closed/hash-chain, RBAC/SoD, isolamento/concorrência sem testes).
- **Homologação controlada: GO COM RESSALVAS** após bloqueantes mínimos.
- **Bloqueantes para piloto:** EC-CC-01..05 (concorrência), EC-AU-01..06 (auditoria), EC-CO-01 (LGPD minimização), EC-CO-03 (rastreabilidade), calibração viva do portal (ao menos 1 artefato coletado com protocolo), `verifyChain` ok=true com eventos e-CAC reais.

---

## 5. Ordem de implementação recomendada

| Fase | Serviço | Complexidade | Valor |
|---|---|---|---|
| 1 | **Situação Fiscal (SITFIS)** | Baixa | Alto (certidão negativa para o contador) |
| 2 | **Consulta de Débitos (dívida ativa)** | Baixa | Alto (saber se cliente tem dívida) |
| 3 | **Caixa Postal** | Média | Alto (intimações oficiais) |
| 4 | **Parcelamento do Simples Nacional** | Média | Alto (boleto de parcela, status) |
| 5 | **DCTFWeb** | Alta | Médio (declarações por período) |
| 6 | **Procurações RFB** | Média | Médio (gestão de procurações) |
| 7 | **Recálculo de guias DAS** | Baixa | Baixo (1 recálculo/dia, portal assistido) |

---

## 6. Pontos a confirmar com jurídico/AC

1. Validade da procuração eletrônica no e-CAC para cada serviço (código de procuração por serviço, conforme tabela SERPRO).
2. Se o escritório pode atuar como procurador para todos os serviços listados.
3. Retenção de dados da API (LGPD) e prazo de guarda.
4. Contratação e custo do Integra Contador (Loja SERPRO) e responsabilidade por uso indevido.
5. Se o app deve manter sessão de portal para ações que exigem assinatura (ato jurídico) vs. consulta.
6. Calendário de migração e-CAC → Portal de Serviços da RFB e impacto nos endpoints.
7. Confirmar com AC se o provedor de certificado em nuvem (PSC) é credenciado pelo ITI, caso se opte por centralizar chaves em HSM.

---

## 7. Riscos principais

| Risco | Mitigação |
|---|---|
| Martelada por bypass de cota → bloqueio de IP escalonado | Gate de orçamento antes de abrir (mesmo padrão do SVRS) |
| Certificado errado apresentado → `sem-acesso`/cancelamento | Thumbprint + allowlist + fail-closed |
| Vazão de ~1 serviço/h tornar o manual inviável para lotes grandes | Integra Contador (API oficial) em vez de portal |
| Mudanças no portal quebram o cliente gerado | Manter como "draft" até validação; fallback para sessão visível |
| LGPD: vazamento entre tenants | Isolamento por tenant + RBAC + mascaramento + auditoria fail-closed |
| Artefato sobrescrito | `overwriteIfComplete` + tmp+rename + hash (padrão DF-e) |

---

## 8. Referências

- `knowledge/ecac-servicos.md` (gerado pelo subagente de arquitetura)
- `knowledge/clientes-tipados-siga-svrs.md` (clientes tipados SIGA/SVRS + status reais)
- `docs/estudos/ESTUDO_STORE_ECAC_ZERO_TELA.md` (estudo do login e-CAC zero tela)
- `docs/estudos/FLUXO_COLETA_SAIDA_SIGA.md` (fluxo de coleta de saída)
- `knowledge/modulo-dfe.md` (módulo DF-e)
- `knowledge/protocolo-substituicao-documentos.md` (protocolo e substituição)
- `knowledge/faturamento-declaracoes.md` (faturamento de declarações PGDAS/ECF)
- `knowledge/seguranca-e-cofre.md` (segurança e cofre)
- SERPRO Integra Contador: https://loja.serpro.gov.br (contratação)
- Portaria RFB/PGFN 1.751/2014 (situação fiscal)
- RFB: limite de 15 sessões simultâneas por contribuinte (ago/2023)
