# F0a — Checklist de contratos por endpoint/cliente (NFS-e Nacional)

> **Documento histórico.** Estudo datado de 3 de dezembro de 2026. A emissão de NFS-e foi
> descontinuada e removida do código ([ADR 0019](../../adr/0019-nfse-somente-coleta.md)); hoje o
> módulo NFS-e faz somente coleta de documentos do ADN Contribuintes. Este texto não descreve o
> escopo atual; consulte [Módulo NFS-e](../../../knowledge/nfse.md) para o presente.

- **Data:** 2026-12-03
- **Status:** Rascunho de controle F0a. **Contratos devem ser confirmados no Swagger/XSD/NT oficial antes de implementação.**
- **Regra:** rotas usadas no código atual estão marcadas como **ASSUMIDO - CONFIRMAR** quando não houver evidência de Swagger/OpenAPI oficial congelado no repo.
- **Fontes:** `docs/estudos/nfse/04-apis-prod-restrita-producao.md`, `07-relatorio-tecnico-consolidado.md`, `electron/main/nfse/infrastructure/sefin-adapter.ts`, `electron/main/nfse/handlers.ts`, `electron/main/nfse/application/emission-service.ts`, portal APIs: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao.

## Legenda

| Status | Significado |
|---|---|
| CONFIRMADO NO PORTAL (BASE) | URL/base publicada na página oficial de APIs. Não equivale a contrato de rota confirmado. |
| ASSUMIDO - CONFIRMAR | Inferido do código atual ou de manual público; precisa confirmação no Swagger oficial e teste em PR. |
| NÃO IMPLEMENTADO | Sem cliente/rota no código atual; necessário para escopo alvo. |
| BLOQUEADO | Depende de credenciamento/certificado/ambiente ou decisão de escopo. |

## 1) SEFIN Nacional

| Endpoint/Cliente | Método | Path (código/esperado) | Auth | Request | Response esperada | Erros esperados | Idempotência | Fonte (Swagger/URL) | Status confirmação |
|---|---|---|---|---|---|---|---|---|---|
| Emissão DPS | POST | Código: `/SefinNacional/dps`. Esperado por manual público: `POST /nfse` (confirmar) | mTLS ICP-Brasil + XML DPS assinado (XMLDSig) | XML DPS assinado; headers `Content-Type: application/xml`, `Idempotency-Key`, `X-Cert-Thumbprint` | 2xx com protocolo/chave/NFSe autorizada ou rejeição; shape real PENDENTE | 4xx validação/fiscal, 401/403 cert, 409 duplicidade, 429/5xx, timeout | Obrigatória: idempotencyKey + consulta prévia por idDPS; considerar `HEAD /dps/{id}` | https://sefin.nfse.gov.br/SefinNacional/docs/index (prod), https://sefin.producaorestrita.nfse.gov.br/API/SefinNacional/docs/index (PR); código `sefin-adapter.ts:210-221` | **ASSUMIDO - CONFIRMAR** (divergência de rota provável) |
| Consulta NFSe por chave | GET | Código: `/SefinNacional/nfse/{chave}`. Manual público: `GET /nfse/{chaveAcesso}` (confirmar) | mTLS | Path param chaveAcesso | 200 com status/chave/metadados/documento conforme contrato; 404 não encontrada | 401/403, 404, 429/5xx, timeout | Idempotente (GET) | Swagger SEFIN; código `sefin-adapter.ts:223-229` | **ASSUMIDO - CONFIRMAR** |
| Consulta por id DPS / chave por DPS | GET | Código: `/SefinNacional/dps/{idDps}`. Manual público: `GET /dps/{id}` (confirmar semântica) | mTLS | Path param idDPS | 200 com chaveAcesso ou documento conforme contrato; 404 | 401/403, 404, 429/5xx | Idempotente; usar antes de reenviar | Swagger SEFIN; código `sefin-adapter.ts:231-237` | **ASSUMIDO - CONFIRMAR** |
| Verificar existência DPS | HEAD | Esperado: `/dps/{id}` | mTLS | Path param idDPS | 200/404/204 conforme contrato | 401/403, 429/5xx | Idempotente; recomendado para retry seguro | Manual público/estudo 04 | **NÃO IMPLEMENTADO / ASSUMIDO - CONFIRMAR** |
| Registrar evento (cancelar/substituir/manifestar) | POST | Código: `/SefinNacional/nfse/{chave}/eventos`. Manual público: `POST /nfse/{chaveAcesso}/eventos` | mTLS + XML Pedido de Registro de Evento assinado (Anexo II) | **Contrato oficial esperado:** XML evento assinado. **Código atual:** JSON `{tipo, ...payload}` | 2xx com protocolo/evento registrado; rejeição com código/mensagem | 4xx validação/regra, 401/403, 409, 429/5xx | Idempotência por chave+tipo+seq/hash do evento (confirmar) | Swagger SEFIN + Anexo II; código `sefin-adapter.ts:239-259`, `handlers.ts:328-345` | **ASSUMIDO - CONFIRMAR / GAP DE CONTRATO ALTO** |
| Consultar eventos por chave | GET | Esperado: `/nfse/{chaveAcesso}/eventos` | mTLS | Path param chaveAcesso | Lista de eventos | 401/403, 404, 429/5xx | Idempotente | Swagger SEFIN | **NÃO IMPLEMENTADO / ASSUMIDO - CONFIRMAR** |
| Consultar evento por tipo/seq | GET | Esperado: `/nfse/{chaveAcesso}/eventos/{tipoEvento}/{numSeqEvento}` | mTLS | Path params | Evento específico | 401/403, 404 | Idempotente | Swagger SEFIN | **NÃO IMPLEMENTADO / ASSUMIDO - CONFIRMAR** |

## 2) ADN Contribuintes

| Endpoint/Cliente | Método | Path (código/esperado) | Auth | Request | Response esperada | Erros esperados | Idempotência | Fonte (Swagger/URL) | Status confirmação |
|---|---|---|---|---|---|---|---|---|---|
| Distribuição DF-e por NSU | GET | Esperado: `/DFe/{NSU}` (confirmar) | mTLS ICP-Brasil; regras de titular/procurador | Path NSU; possivelmente filtros `cnpjConsulta/cpfConsulta`, lote/tipoNSU (confirmar) | Lote/DF-e com NSU, chave, XML, metadados | 401/403, 404, 429/5xx | Idempotente; dedupe por NSU/chave | https://adn.nfse.gov.br/contribuintes/docs/index.html; estudo 04 | **NÃO IMPLEMENTADO / ASSUMIDO - CONFIRMAR** |
| Eventos por chave NFSe | GET | Esperado: `/NFSe/{ChaveAcesso}/Eventos` (confirmar) | mTLS | Path chaveAcesso | Eventos vinculados | 401/403, 404, 429/5xx | Idempotente | Swagger ADN Contribuintes | **NÃO IMPLEMENTADO / ASSUMIDO - CONFIRMAR** |
| Consulta NFSe por chave (ADN) | GET | Esperado: `/NFSe/{ChaveAcesso}` (confirmar) | mTLS | Path chaveAcesso | XML/metadados NFSe | 401/403, 404 | Idempotente | Manual/Swagger ADN | **NÃO IMPLEMENTADO / ASSUMIDO - CONFIRMAR** |

## 3) Tomadas / Entradas (estado atual no código)

| Endpoint/Cliente | Método | Path (código/esperado) | Auth | Request | Response esperada | Erros esperados | Idempotência | Fonte (Swagger/URL) | Status confirmação |
|---|---|---|---|---|---|---|---|---|---|
| Consultar tomadas (código atual) | GET | Código: `/SefinNacional/tomadas?tomador=...&competencia=...` | mTLS quando real; simulado sem fetch | Query tomador/competência/período/limite | JSON com lista `tomadas` | 401/403, 404, 429/5xx, timeout | GET idempotente; persistência deve deduplicar por chave | `electron/main/nfse/infrastructure/sefin-adapter.ts:261-316`; `application/tomadas-service.ts` | **ASSUMIDO - CONFIRMAR / RISCO ALTO** (não confirmado no Swagger público consultado) |
| Obter documento por chave (código atual) | GET | Código: `/SefinNacional/nfse/{chave}/{xml|pdf}` | mTLS quando real | Path chave + formato | Binário/XML/PDF | 401/403, 404, 429/5xx | GET idempotente | `sefin-adapter.ts:364-386` | **ASSUMIDO - CONFIRMAR** (DANFSe pode ter API própria) |
| Consultar sequência (código atual) | GET | Código: `/SefinNacional/sequencia?serie=...` | mTLS quando real | Query série | JSON com nsu/serie/ultimoNumero | 401/403, 404, 429/5xx | GET idempotente; alocação local deve ser lockada | `sefin-adapter.ts:318-362`; `emission-service.ts:240-278` | **ASSUMIDO - CONFIRMAR / RISCO ALTO** |

## 4) Parametrização Municipal

| Endpoint/Cliente | Método | Path (código/esperado) | Auth | Request | Response esperada | Erros esperados | Idempotência | Fonte (Swagger/URL) | Status confirmação |
|---|---|---|---|---|---|---|---|---|---|
| Convênio municipal | GET | Esperado: `/parametrizacao/{codigoMunicipio}/convenio` | mTLS (confirmar) | Path cMun | Dados de adesão/convenio | 401/403, 404, 429/5xx | Idempotente; cache com vigência | https://adn.nfse.gov.br/parametrizacao/docs/index.html; estudo 04 | **NÃO IMPLEMENTADO / ASSUMIDO - CONFIRMAR** |
| Alíquota por serviço/competência | GET | Esperado: `/parametrizacao/{codigoMunicipio}/{codigoServico}/{competencia}/aliquota` | mTLS (confirmar) | Path cMun, serviço, competência | Alíquota/regras vigentes | 401/403, 404, 422, 429/5xx | Idempotente; cache auditado | Swagger Parametrização | **NÃO IMPLEMENTADO / ASSUMIDO - CONFIRMAR** |
| Regimes especiais | GET | Esperado: `/parametrizacao/{codigoMunicipio}/{codigoServico}/{competencia}/regimes_especiais` | mTLS (confirmar) | Path params | Regimes aplicáveis | 401/403, 404 | Idempotente | Swagger Parametrização | **NÃO IMPLEMENTADO / ASSUMIDO - CONFIRMAR** |
| Retenções | GET | Esperado: `/parametrizacao/{codigoMunicipio}/{competencia}/retencoes` | mTLS (confirmar) | Path params | Regras de retenção | 401/403, 404 | Idempotente | Swagger Parametrização | **NÃO IMPLEMENTADO / ASSUMIDO - CONFIRMAR** |
| Benefício municipal | GET | Esperado: `/parametrizacao/{codigoMunicipio}/{numeroBeneficio}/{competencia}/beneficio` | mTLS (confirmar) | Path params | Detalhe benefício | 401/403, 404 | Idempotente | Swagger Parametrização | **NÃO IMPLEMENTADO / ASSUMIDO - CONFIRMAR** |

## 5) DANFSe

| Endpoint/Cliente | Método | Path (código/esperado) | Auth | Request | Response esperada | Erros esperados | Idempotência | Fonte (Swagger/URL) | Status confirmação |
|---|---|---|---|---|---|---|---|---|---|
| Obter DANFSe oficial | GET/POST (confirmar) | PENDENTE CONFIRMAÇÃO no Swagger DANFSe | mTLS (confirmar) | Chave/XML/parâmetros conforme contrato | PDF/imagem DANFSe conforme NT 008 | 401/403, 404, 409, 429/5xx | GET idempotente; POST depende do contrato | https://adn.nfse.gov.br/danfse/docs/index.html, NT 008 v1.02 | **NÃO IMPLEMENTADO / ASSUMIDO - CONFIRMAR** |

## 6) CNC / Outros (escopo piloto)

| Endpoint/Cliente | Método | Path (código/esperado) | Auth | Request | Response esperada | Erros esperados | Idempotência | Fonte (Swagger/URL) | Status confirmação |
|---|---|---|---|---|---|---|---|---|---|
| CNC Consulta | GET | PENDENTE CONFIRMAÇÃO | mTLS (confirmar) | CNPJ/CPF/parâmetros | Dados cadastrais | 401/403, 404 | Idempotente | https://adn.nfse.gov.br/cnc/consulta/docs/index.html | **NÃO IMPLEMENTADO / ASSUMIDO - CONFIRMAR** |
| Painel Administrativo Municipal | Web | N/A (aplicação web) | Login gov.br/cert conforme portal | N/A | UI de parametrização | N/A | N/A | https://www.nfse.gov.br/PainelMunicipal/... | **FORA DO CONTRATO API REST (referência operacional)** |

## Observações críticas

1. **Contrato de evento:** código atual envia JSON em `registrarEvento/cancelar`; documentação/Anexo II indica Pedido de Registro de Evento XML assinado. Tratar como **gap P0**.
2. **Ambiente por requisição:** `consultarStatus/consultarDps/cancelar/registrarEvento/consultarTomadas/consultarSequencia/obterDocumento` usam `this.ambiente` do adapter; revisar contrato para ambiente explícito por operação.
3. **Handlers auxiliares:** `nfse:cancelar`, `nfse:registrarEvento`, `nfse:consultarDps`, `nfse:verificarStatus` usam gateway de homologação com `certificateId: null` (`handlers.ts:103-113,328-350,571-580`). **ASSUMIDO - CONFIRMAR** apenas para simulação; inadequado para operação real.
4. **Tomadas:** rota SEFIN `/tomadas` no código não foi confirmada; alvo provável para produção é ADN Contribuintes por NSU. Confirmar antes de depender.
5. **Parametrização municipal:** ausência de cliente é gap para cálculo/validação fiscal por município/competência.
