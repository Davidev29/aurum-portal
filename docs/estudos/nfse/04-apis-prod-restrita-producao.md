# 04 — APIs NFS-e Nacional: Produção, Produção Restrita e Cobertura do Sistema

> **Documento histórico.** Estudo datado de 3 de dezembro de 2026. A emissão de NFS-e foi
> descontinuada e removida do código ([ADR 0019](../../adr/0019-nfse-somente-coleta.md)); hoje o
> módulo NFS-e faz somente coleta de documentos do ADN Contribuintes. Este texto não descreve o
> escopo atual; consulte [Módulo NFS-e](../../../knowledge/nfse.md) para o presente.

- **Data:** 2026-12-03
- **Escopo:** mapear APIs oficiais da NFS-e Nacional (CNC, ADN, Parâmetros Municipais, DANFSe, SEFIN Nacional, Painel Administrativo Municipal), ambientes, rotas relevantes para emissão/pós-emissão, autenticação e comparação com o gateway atual do repositório.
- **Método:** leitura da página oficial de APIs do gov.br; leitura de documentação técnica/manuals públicos referenciados pelo portal (ADN Contribuintes v1.1, Manual Municípios API ADN v2.1, Manual Municípios Emissor Público/API v1.2, FAQ/perguntas frequentes); inspeção do código em `electron/main/nfse/**`; consulta web complementar para confirmar rotas publicadas em manuais/Swagger. **Limitação:** as páginas Swagger interativas (`/docs/index` e `/swagger.json`) retornaram 403/erro de transporte nesta execução, portanto rotas abaixo marcadas como “conforme manual/Swagger publicado” devem ser reconfirmadas no Swagger oficial antes de implementação.

## 1. Resumo executivo

1. **A página oficial lista 6 famílias de serviços** com bases de Produção Restrita e Produção: CNC (3 bases), ADN (3 bases), Parâmetros Municipais, DANFSe, SEFIN Nacional e Painel Administrativo Municipal. Fonte: gov.br, “APIs - Prod. Restrita e Produção”, publicada 01/10/2025, atualizada 20/08/2026.
2. **Nosso gateway cobre apenas parte da SEFIN Nacional** (`SefinNacionalAdapter`): emissão de DPS, consulta por chave, consulta por id DPS, registro de evento, consulta de tomadas, consulta de sequência e download XML/PDF por chave. Não há integração com ADN Contribuintes/Municípios, CNC, Parâmetros Municipais, DANFSe dedicado, Painel Municipal, decisão judicial ou distribuição por NSU.
3. **Há divergências de rota/base a validar com alta prioridade.** O código usa base `https://sefin.nfse.gov.br` + caminhos `/SefinNacional/dps`, `/SefinNacional/nfse/{chave}`, `/SefinNacional/tomadas`, `/SefinNacional/sequencia`. A documentação pública/Swagger divulgado indica endpoints SEFIN como `POST /nfse`, `GET /nfse/{chaveAcesso}`, `GET/HEAD /dps/{id}`, `POST /nfse/{chaveAcesso}/eventos`, etc., e a base Swagger de produção aparece como `https://sefin.nfse.gov.br/SefinNacional/docs/index` (produção restrita: `.../API/SefinNacional/docs/index`). As rotas `tomadas` e `sequencia` usadas no código não foram confirmadas na documentação pública consultada.
4. **Autenticação real exige mTLS com certificado ICP-Brasil + XML assinado (XMLDSig) para DPS/eventos.** O repositório já possui `mtls-transport.ts` e `xml-dsig.ts`; o adapter aceita `fetchImpl` injetado e tem modo simulado explícito quando não há transporte real. Em produção, ausência de transporte é fail-closed.
5. **Pós-emissão está incompleto para operação nacional.** Faltam: distribuição/ingestão ADN por NSU, consulta de eventos ADN, parametrização municipal antes da emissão, DANFSe oficial via API ADN/DANFSe, consulta CNC, manifestação do tomador/decisão judicial, reconciliação robusta e tratamento padronizado de erros por código oficial.

## 2. Inventário oficial de APIs e ambientes

Fonte primária: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao (acesso 2026-12-03).

| Serviço | Base Produção Restrita (homologação/testes) | Base Produção | Tipo | Observação |
|---|---|---|---|---|
| CNC | `https://adn.producaorestrita.nfse.gov.br/cnc/docs/index.html` | `https://adn.nfse.gov.br/cnc/docs/index.html` | API Swagger | Cadastro Nacional de Contribuintes. |
| CNC Município | `https://adn.producaorestrita.nfse.gov.br/cnc/municipio/docs/index.html` | `https://adn.nfse.gov.br/cnc/municipio/docs/index.html` | API Swagger | Visão/consultas municipais no CNC. |
| CNC Consulta | `https://adn.producaorestrita.nfse.gov.br/cnc/consulta/docs/index.html` | `https://adn.nfse.gov.br/cnc/consulta/docs/index.html` | API Swagger | Consulta CNC. |
| ADN (geral) | `https://adn.producaorestrita.nfse.gov.br/docs/index.html` | `https://adn.nfse.gov.br/docs/index.html` | API Swagger | Recepção/compartilhamento/distribuição de DF-e. |
| ADN Municípios | `https://adn.producaorestrita.nfse.gov.br/municipios/docs/index.html` | `https://adn.nfse.gov.br/municipios/docs/index.html` | API Swagger | DF-e para municípios conveniados. |
| ADN Contribuintes | `https://adn.producaorestrita.nfse.gov.br/contribuintes/docs/index.html` | `https://adn.nfse.gov.br/contribuintes/docs/index.html` | API Swagger | Distribuição/consulta para contribuintes. |
| Parâmetros Municipais | `https://adn.producaorestrita.nfse.gov.br/parametrizacao/docs/index.html` | `https://adn.nfse.gov.br/parametrizacao/docs/index.html` | API Swagger | Convênio, alíquotas, benefícios, regimes, retenções. |
| DANFSe | `https://adn.producaorestrita.nfse.gov.br/danfse/docs/index.html` | `https://adn.nfse.gov.br/danfse/docs/index.html` | API Swagger | Geração/obtenção de DANFSe pelo padrão nacional. |
| SEFIN Nacional | `https://sefin.producaorestrita.nfse.gov.br/API/SefinNacional/docs/index` | `https://sefin.nfse.gov.br/SefinNacional/docs/index` | API Swagger | Emissão, consulta, eventos, DPS, decisão judicial. |
| Painel Administrativo Municipal | `https://www.producaorestrita.nfse.gov.br/PainelMunicipal/...` | `https://www.nfse.gov.br/PainelMunicipal/...` | Aplicação web | Parametrização/gestão municipal; não é endpoint REST de integração direta no mesmo modelo Swagger. |

## 3. Mapa de endpoints relevantes (emissão e pós-emissão)

> **Legenda de confiança:** `Confirmado (página oficial)` = URL/base publicada na página oficial de APIs. `Conforme manual público` = rota/método descrito em manual/FAQ oficial ou documentação técnica pública consultada; confirmar no Swagger antes de codar. `Observado no código` = comportamento atual do repositório.

### 3.1 SEFIN Nacional — emissão, consulta, eventos

| Item | Produção | Produção Restrita | Método/Rota (conforme manual público/Swagger divulgado) | Finalidade | Auth | Uso no nosso sistema | Gap / observação |
|---|---|---|---|---|---|---|---|
| Emissão de NFS-e a partir da DPS | `https://sefin.nfse.gov.br/SefinNacional/...` | `https://sefin.producaorestrita.nfse.gov.br/API/SefinNacional/...` | `POST /nfse` (recebe DPS/XML assinado, processamento síncrono) | Enviar DPS e obter NFS-e autorizada/rejeição. | mTLS ICP-Brasil + XMLDSig; payload conforme XSD/layout vigente. | `SefinNacionalAdapter.emitirDps` chama `POST /SefinNacional/dps` (`sefin-adapter.ts:210-221`). | **Divergência de rota a confirmar.** Código usa `/SefinNacional/dps`; documentação pública indica `/nfse`. Validar contrato real (JSON+GZip+Base64 vs XML) no Swagger. |
| Consulta NFS-e por chave | idem | idem | `GET /nfse/{chaveAcesso}` | Consultar NFS-e/documento por chave. | mTLS. | `consultarStatus` chama `GET /SefinNacional/nfse/{chave}` (`sefin-adapter.ts:223-229`). | Nome de rota próximo; confirmar path exato, códigos de retorno e shape. `consultarStatus` não recebe ambiente por requisição. |
| Consulta chave por id DPS | idem | idem | `GET /dps/{id}` | Recuperar chave de acesso da NFS-e a partir do id da DPS (quando aplicável). | mTLS; regras de sigilo podem restringir dados. | `consultarDps` chama `GET /SefinNacional/dps/{idDps}` (`sefin-adapter.ts:231-237`). | Validar semântica: retorno é chave ou documento? Código espera `chaveAcesso`. |
| Verificar existência de NFS-e por DPS | idem | idem | `HEAD /dps/{id}` (conforme manual público) | Saber se DPS já gerou NFS-e antes de reenviar. | mTLS/certificado válido; manual indica abrangência ampla. | **Não implementado.** | **Gap importante para idempotência/retry seguro.** Hoje há consulta GET pré-retry, mas HEAD é o mecanismo documentado para checagem leve. |
| Registrar evento | idem | idem | `POST /nfse/{chaveAcesso}/eventos` | Cancelamento, substituição, manifestação, carta de correção quando aplicável, etc., conforme Anexo II. | mTLS + XML assinado do Pedido de Registro de Evento (conforme layout). | `registrarEvento` chama `POST /SefinNacional/nfse/{chave}/eventos` com body JSON `{tipo,...payload}` (`sefin-adapter.ts:247-259`). | **Gap de contrato.** Evento oficial é DF-e XML assinado; código envia JSON. Também `cancelar` envia `{tipo:'101101', motivo}` sem layout completo. |
| Consultar eventos por chave | idem | idem | `GET /nfse/{chaveAcesso}/eventos` | Listar eventos vinculados à NFS-e. | mTLS. | **Não implementado.** | Necessário para conciliação pós-emissão. |
| Consultar eventos por tipo | idem | idem | `GET /nfse/{chaveAcesso}/eventos/{tipoEvento}` | Filtrar eventos por tipo. | mTLS. | **Não implementado.** | Útil para cancelamento/substituição/manifestação. |
| Consultar evento por tipo e seq | idem | idem | `GET /nfse/{chaveAcesso}/eventos/{tipoEvento}/{numSeqEvento}` | Obter evento específico. | mTLS. | **Não implementado.** | Útil para auditoria e reconciliação. |
| Emissão por decisão administrativa/judicial | idem | idem | `POST /nfse/decisaojudicial` / `POST /decisao-judicial/nfse` (nomes variam em fontes públicas; confirmar Swagger) | Fluxo específico de decisão. | mTLS + XML assinado. | **Não implementado.** | Gap de escopo; expor como não suportado na UI até implementar. |

### 3.2 ADN — distribuição, compartilhamento, consulta de DF-e

| Item | Produção | Produção Restrita | Método/Rota (conforme manual público) | Finalidade | Auth | Uso no nosso sistema | Gap / observação |
|---|---|---|---|---|---|---|---|
| ADN Contribuintes — DF-e por NSU | `https://adn.nfse.gov.br/contribuintes/docs/index.html` | `https://adn.producaorestrita.nfse.gov.br/contribuintes/docs/index.html` | `GET /DFe/{NSU}` (v1.1: suporta `cnpjConsulta/cpfConsulta`, valida CNPJ base/procuração; resposta indica `TipoConsulta`) | Baixar documentos fiscais do contribuinte a partir do NSU. | mTLS; certificado do titular/procurador conforme regras. | **Não implementado.** | **Gap crítico para tomadas/entradas e reconciliação.** Nosso `consultarTomadas` usa endpoint SEFIN não confirmado (`/SefinNacional/tomadas`). |
| ADN Contribuintes — eventos por chave | idem | idem | `GET /NFSe/{ChaveAcesso}/Eventos` | Listar eventos vinculados à chave. | mTLS. | **Não implementado.** | Necessário para manifestação/cancelamento refletido no acervo. |
| ADN Contribuintes — distribuição em lote/NSU | idem | idem | Comunidade/manual indicam parâmetros como `tipoNSU=DISTRIBUICAO`, `lote=true`; **confirmar no Swagger oficial**. | Distribuição contínua de DF-e por NSU. | mTLS. | **Não implementado.** | Usar somente após confirmar contrato no Swagger. |
| ADN Municípios — recepção de lote DF-e | `https://adn.nfse.gov.br/municipios/docs/index.html` | `https://adn.producaorestrita.nfse.gov.br/municipios/docs/index.html` | `POST /DFe` (manual municípios v2.1) | Municípios/SEFINs autorizadoras compartilham DF-e. | mTLS. | **Não aplicável ao emissor privado típico.** | Não implementar no MVP do emissor, mas documentar. |
| ADN Municípios — distribuição por último NSU | idem | idem | `GET /DFe/{UltimoNSU}` | Obter lote de DF-e a partir do último NSU conhecido. | mTLS. | **Não implementado.** | Aplicável se atuarmos como município/interessado; avaliar caso de uso. |
| ADN Municípios — DF-e por NSU | idem | idem | `GET /DFe/{NSU}` | Recuperar DF-e específico por NSU. | mTLS. | **Não implementado.** | Reconciliação. |
| ADN Municípios — NFS-e por chave | idem | idem | `GET /NFSe/{ChaveAcesso}` | Obter NFS-e por chave. | mTLS. | **Não implementado.** | Pode servir como fallback de consulta. |
| ADN Municípios — primeiro NSU por data | idem | idem | `GET /DFe/PrimeiroNSU/{data}` (v2.1) | Encontrar ponto inicial de sincronização por data. | mTLS. | **Não implementado.** | Útil para bootstrap de sync. |

### 3.3 Parâmetros Municipais — pré-emissão e parametrização

| Item | Produção | Produção Restrita | Método/Rota (conforme manual público) | Finalidade | Auth | Uso no nosso sistema | Gap / observação |
|---|---|---|---|---|---|---|---|
| Convênio | `https://adn.nfse.gov.br/parametrizacao/docs/index.html` | `https://adn.producaorestrita.nfse.gov.br/parametrizacao/docs/index.html` | `GET /parametrizacao/{codigoMunicipio}/convenio` | Verificar adesão/convenção do município. | mTLS (consultas geralmente autenticadas; confirmar). | **Não implementado.** | Necessário no onboarding do prestador/tomador. |
| Alíquota por serviço/competência | idem | idem | `GET /parametrizacao/{codigoMunicipio}/{codigoServico}/{competencia}/aliquota` | Obter alíquota parametrizada. | mTLS. | **Não implementado.** | Gap alto: hoje alíquota é digitada/livre. |
| Histórico de alíquotas | idem | idem | `GET /parametrizacao/{codigoMunicipio}/{codigoServico}/historicoaliquotas` | Histórico para auditoria/competências passadas. | mTLS. | **Não implementado.** | Útil para retroatividade. |
| Benefício municipal | idem | idem | `GET /parametrizacao/{codigoMunicipio}/{numeroBeneficio}/{competencia}/beneficio` | Detalhar benefício. | mTLS. | **Não implementado.** | Afeta cálculo ISS. |
| Regimes especiais | idem | idem | `GET /parametrizacao/{codigoMunicipio}/{codigoServico}/{competencia}/regimes_especiais` | Regras de regime especial. | mTLS. | **Não implementado.** | Afeta validação fiscal. |
| Retenções | idem | idem | `GET /parametrizacao/{codigoMunicipio}/{competencia}/retencoes` | Regras de retenção ISS. | mTLS. | **Não implementado.** | Gap alto para ISS retido. |
| Exceções de retenção | idem | idem | `GET /parametrizacao/{codigoMunicipio}/{Competencia}/retencoes/excecoes` e `POST .../excecoes/{idManut}` (manual v1.2) | Consultar/manter exceções. | mTLS; POST restrito a perfil municipal. | **Não implementado.** | GET pode ser útil; POST fora do escopo emissor privado. |
| Serviços administrados | idem | idem | `GET /parametrizacao/{codigoMunicipio}/{Competencia}/servicos` (manual v1.2) | Listar cTribNac/cTribMun administrados. | mTLS. | **Não implementado.** | Útil para validar cTribMun antes da emissão. |
| Manutenções (benefício/regime/retenção) | idem | idem | `POST /parametrizacao/.../{idManut}` (vários) | Municípios enviam arquivos PARAM. | mTLS + perfil autorizado. | **Não implementado / não aplicável.** | Não faz parte do emissor prestador. |

### 3.4 DANFSe, CNC e Painel Municipal

| Serviço | Produção | Produção Restrita | Finalidade | Uso no nosso sistema | Gap / observação |
|---|---|---|---|---|---|
| DANFSe | `https://adn.nfse.gov.br/danfse/docs/index.html` | `https://adn.producaorestrita.nfse.gov.br/danfse/docs/index.html` | Obter/gerar DANFSe oficial conforme padrão nacional. | **Não usa API DANFSe oficial.** `danfse-renderer.ts` gera PDF localmente com `pdf-lib`. | **Gap de conformidade.** Para valor fiscal/visual oficial, confirmar contrato da API DANFSe e NT 008/atualizações. PDF local pode ser “prévia”, não substituto oficial sem validação. |
| CNC | `https://adn.nfse.gov.br/cnc/docs/index.html` (+ `/municipio`, `/consulta`) | `https://adn.producaorestrita.nfse.gov.br/cnc/...` | Cadastro Nacional de Contribuintes NFS-e; consultas e manutenção conforme perfil. | **Não implementado.** | Útil para onboarding, validação cadastral e consulta de inscrição municipal/nacional conforme exposição da API. Confirmar rotas no Swagger. |
| Painel Administrativo Municipal | `https://www.nfse.gov.br/PainelMunicipal/...` | `https://www.producaorestrita.nfse.gov.br/PainelMunicipal/...` | Parametrização e gestão pelo município. | **Não integrado.** | Não é API REST para o emissor; usar como referência operacional/manual, não como dependência de backend sem contrato. |

## 4. Comparação com o gateway atual

### 4.1 O que o código cobre hoje

Fonte: `electron/main/nfse/infrastructure/sefin-adapter.ts`.

| Capacidade no código | Método | Rota atual | Cobertura real |
|---|---|---|---|
| Emitir DPS | `emitirDps` | `POST /SefinNacional/dps` | Parcial. Há build XML, assinatura, idempotência, validações. Rota/contrato precisam confirmação contra Swagger. |
| Consultar status/chave | `consultarStatus` | `GET /SefinNacional/nfse/{chave}` | Parcial. Usa ambiente do construtor, não por requisição. |
| Consultar DPS | `consultarDps` | `GET /SefinNacional/dps/{idDps}` | Parcial. |
| Cancelar | `cancelar` | `POST /SefinNacional/nfse/{chave}/eventos` | Parcial/incorreto provável. Envia JSON simplificado, não Pedido de Registro de Evento XML assinado. |
| Registrar evento | `registrarEvento` | `POST /SefinNacional/nfse/{chave}/eventos` | Parcial/incorreto provável. Mesmo problema de contrato. |
| Consultar tomadas | `consultarTomadas` | `GET /SefinNacional/tomadas?tomador=...` | **Não confirmado na documentação pública.** Parece endpoint interno/assumido; risco alto de incompatibilidade. |
| Consultar sequência | `consultarSequencia` | `GET /SefinNacional/sequencia?serie=...` | **Não confirmado na documentação pública.** Risco alto. |
| Obter XML/PDF | `obterDocumento` | `GET /SefinNacional/nfse/{chave}/{xml|pdf}` | **Não confirmado.** DANFSe oficial tem API própria; XML por chave pode exigir endpoint diferente. |

### 4.2 Gaps principais

| Gap | Impacto | Evidência | Prioridade |
|---|---|---|---|
| Sem ADN Contribuintes (`/DFe/{NSU}`, `/NFSe/{chave}/Eventos`) | Não há distribuição confiável de notas tomadas/eventos; reconciliação incompleta. | Ausência no `sefin-adapter.ts`; `tomadas-service.ts` depende de `consultarTomadas` SEFIN não confirmado. | P0 |
| Sem Parâmetros Municipais | Emissão pode usar alíquota/regra desatualizada; risco de rejeição e cálculo incorreto. | Não há cliente de parametrização; auditoria anterior já apontou. | P0 |
| Contrato de eventos provavelmente incorreto | Cancelamento/substituição/manifestação podem falhar no ambiente real. | `registrarEvento` envia JSON; oficial exige evento DF-e conforme Anexo II. | P0 |
| Rotas SEFIN não validadas contra Swagger | Integração pode falhar já no primeiro teste real. | `/SefinNacional/dps`, `/tomadas`, `/sequencia`, `/nfse/{chave}/{xml|pdf}`. | P0 |
| Sem `HEAD /dps/{id}` | Retry/idempotência menos seguro após timeout/rede. | Não existe método. | P1 |
| Sem consulta de eventos SEFIN/ADN | Pós-emissão sem trilha completa. | Não existem métodos GET de eventos. | P1 |
| Sem DANFSe oficial | PDF local pode divergir do layout oficial. | `danfse-renderer.ts` local. | P1 |
| Sem CNC | Cadastro/validação de contribuinte limitada. | Nenhuma integração. | P2 |
| Handlers auxiliares fixos em homologação e sem cert | `nfse:cancelar`, `nfse:registrarEvento`, `nfse:consultarDps`, `nfse:verificarStatus` usam `homologGateway` com `certificateId: null`. | `handlers.ts:96-113,328-350,571-580`. | P1 |
| Ambiente por requisição inconsistente | Métodos que usam `this.ambiente` ignoram ambiente da nota/entrada. | `consultarStatus/consultarDps/cancelar/registrarEvento/consultarTomadas/consultarSequencia/obterDocumento`. | P1 |

## 5. Requisitos de autenticação, assinatura e transporte

| Requisito | Expectativa oficial (documentação pública) | Estado no repo | Ação |
|---|---|---|---|
| mTLS | Certificado ICP-Brasil A1/A3; conexão TLS com autenticação mútua. | `mtls-transport.ts` implementa `https.Agent` com PFX, `rejectUnauthorized: true`, `minVersion TLSv1.2`, timeout, sem redirect. | Validar cadeia/servidor e requisitos de cipher/protocolo do ambiente real. |
| Assinatura XMLDSig | DPS e Pedido de Registro de Evento assinados digitalmente; esquema/XSD vigente. | `xml-dsig.ts` e `vault-signer.ts` existem; emissão assina DPS. Eventos no adapter são JSON. | Implementar assinatura de evento e validar canonicalização/refs exigidas pelo Anexo II. |
| Certificado/procuração | Emissão pode usar certificado do titular ou procurador autorizado, conforme regra do portal. | Há mandato/lease no domínio; falta integração com regras de procuração eletrônica/ADN. | Modelar origem do certificado: próprio, procurador, matriz/filial, A3/PSC futuro. |
| Idempotência | Reenvio da mesma DPS não deve duplicar nota; consultar DPS antes de reenviar. | Job com idempotencyKey, consulta prévia por idDPS, `Idempotency-Key` header. | Adicionar `HEAD /dps/{id}` conforme manual; registrar protocolo/chave retornados. |
| Fail-closed produção | Não emitir em produção sem transporte/certificado/flags. | `ensureTransport` bloqueia produção sem fetchImpl; settings `nfseRealTransportEnabled` e `nfseProductionEnabled`; resposta simulada em produção bloqueada. | Manter. Adicionar testes de contrato de ambiente. |
| Headers | `Content-Type` e eventualmente `Accept` específicos; `Idempotency-Key` útil no cliente. | Emissão envia `application/xml`; consultas/tomadas enviam `Accept: application/json` em alguns métodos. | Confirmar headers aceitos por endpoint no Swagger. |
| Erros | Códigos/mensagens oficiais (E####, Rej####, etc.). | `normalizePortalError` e `erroNormalizado`; parser JSON genérico. | Mapear catálogo de erros por API e persistir payload bruto para diagnóstico. |

## 6. Matriz de conformidade (resumo)

| Domínio | Situação | Evidência | Veredito |
|---|---|---|---|
| Inventário de bases oficiais | Conhecido | Página oficial de APIs com 10 URLs de API + Painel Municipal. | **OK** |
| Emissão SEFIN | Parcial | Adapter tem emitirDps, assinatura, mTLS opcional, simulação/fail-closed. | **PARCIAL** |
| Consulta NFS-e/DPS | Parcial | GET por chave e por idDPS existem; HEAD ausente; ambiente fixo em alguns fluxos. | **PARCIAL** |
| Eventos/cancelamento/substituição | Parcial/alto risco | Endpoint de eventos existe, mas payload JSON simplificado; sem GET eventos. | **GAP ALTO** |
| Tomadas/entradas via ADN | Ausente no contrato oficial | Implementação usa `/SefinNacional/tomadas` não confirmado. | **GAP ALTO** |
| Parâmetros municipais | Ausente | Nenhum cliente `parametrizacao`. | **GAP ALTO** |
| DANFSe oficial | Ausente | PDF local em `danfse-renderer.ts`. | **GAP MÉDIO/ALTO** |
| CNC | Ausente | Nenhum cliente CNC. | **GAP MÉDIO** |
| Observabilidade/auditoria | Parcial | Audit events e erro normalizado existem; falta correlação com códigos oficiais por endpoint. | **PARCIAL** |

## 7. Riscos

| Risco | Probabilidade | Impacto | Mitigação |
|---|---|---:|---|
| Rotas SEFIN assumidas divergirem do Swagger oficial | Alta | Alto | Antes de qualquer teste real, congelar contrato a partir do Swagger oficial baixado/versionado no repo. |
| Eventos enviados em JSON serem rejeitados | Alta | Alto | Implementar Pedido de Registro de Evento XML assinado conforme Anexo II. |
| Tomadas/Sequência usarem endpoints inexistentes | Alta | Alto | Substituir por ADN Contribuintes/fluxo oficial; remover ou esconder feature até contrato confirmado. |
| Cálculo fiscal sem parametrização municipal | Média | Alto | Consultar API de parametrização e cachear por município/competência com fonte e data. |
| DANFSe local não aceito como documento oficial | Média | Médio | Rotular como prévia/local até integrar DANFSe oficial ou validar conformidade NT 008. |
| Certificado/procuração mal resolvidos | Média | Alto | Validar thumbprint, validade, cadeia, CNPJ raiz/procuração e lease por operação. |
| Falha de rede gerando duplicidade | Média | Alto | Usar idempotencyKey, HEAD/GET DPS, persistência de protocolo/chave, retries só seguros. |

## 8. Ações recomendadas (prioridade)

| Prioridade | Ação | Dono sugerido | Critério de aceite |
|---|---|---|---|
| P0 | Baixar/espelhar Swagger/OpenAPI oficial de SEFIN, ADN, Parametrização, DANFSE e CNC em `docs/estudos/nfse/swagger/` com data/hash. | Integração | Arquivos versionados com data de coleta e checksum; matriz rota→método→schema. |
| P0 | Corrigir contrato SEFIN no `SefinNacionalAdapter` conforme Swagger real. | Backend | Emissão, consulta, DPS, eventos e erros validados em produção restrita. |
| P0 | Implementar eventos como XML assinado (Pedido de Registro de Evento). | Backend/Fiscal | Cancelamento e evento de teste aceitos em produção restrita. |
| P0 | Substituir tomadas por ADN Contribuintes (`DFe/{NSU}`, eventos). | Backend | Sync por NSU com checkpoint, dedupe por chave, armazenamento XML/PDF. |
| P1 | Criar cliente de Parâmetros Municipais com cache e auditoria da fonte. | Backend | Emissão consulta alíquota/regime/retenção por município+serviço+competência. |
| P1 | Adicionar `HEAD /dps/{id}` e GET eventos SEFIN/ADN. | Backend | Reenvio seguro e reconciliação de pós-emissão. |
| P1 | Tornar ambiente/certificado explícitos em todos os handlers auxiliares. | Backend | `cancelar/registrarEvento/consultarDps/verificarStatus` aceitam ambiente/certificado e não usam `homologacao` hardcoded. |
| P1 | Integrar DANFSe oficial ou marcar PDF local como prévia não oficial. | Produto/Fiscal | UI e metadados distinguem “DANFSe oficial” de “prévia local”. |
| P2 | Avaliar CNC para onboarding/validação cadastral. | Produto/Backend | Decisão documentada: usar ou não; se usar, endpoint e cache definidos. |

## 9. Fontes

| Fonte | Tipo | Data de publicação/atualização visível | Acesso |
|---|---|---|---|
| [APIs - Prod. Restrita e Produção — Portal NFS-e](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao) | Oficial gov.br | Publicado 01/10/2025; atualizado 20/08/2026 | 2026-12-03 |
| [Documentação Técnica (Produção Restrita) — Portal NFS-e](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita) | Oficial gov.br | Atualizado 25/11/2026 (conforme busca) | 2026-12-03 |
| [Documentação Atual — Portal NFS-e](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual) | Oficial gov.br | Atualizado 25/11/2026 (conforme busca) | 2026-12-03 |
| [Manual Contribuintes API ADN SNNFSe v1.1 (03/11/2026)](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/manual-contribuintes-api-adn-snnfse-v1-1-20261103.pdf) | Manual oficial (PDF) | 03/11/2026 | 2026-12-03, via busca/snippets |
| [Manual Municípios APIs ADN SNNFSe v2.1 (23/11/2026)](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/prod-res-manual-municipios-apis-adn-snnfse-v2-1-20261123.pdf) | Manual oficial (PDF) | 23/11/2026 | 2026-12-03, via busca/snippets |
| [Manual Municípios Emissor Público API SNNFSe v1.2 (23/11/2026)](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/prod-res-manual-municipios-emissor-publico-api-snnfse-v1-2-20261123.pdf) | Manual oficial (PDF) | 23/11/2026 | 2026-12-03, via busca/snippets |
| [Perguntas Frequentes NFS-e — gov.br](https://www.gov.br/nfse/pt-br/perguntas-frequentes) | Oficial gov.br | Página dinâmica | 2026-12-03, via busca/snippets |
| Código: `electron/main/nfse/infrastructure/sefin-adapter.ts` | Repositório | Estado local | 2026-12-03 |
| Código: `electron/main/nfse/application/emission-service.ts` | Repositório | Estado local | 2026-12-03 |
| Código: `electron/main/nfse/handlers.ts` | Repositório | Estado local | 2026-12-03 |
| Código: `electron/main/nfse/infrastructure/mtls-transport.ts` | Repositório | Estado local | 2026-12-03 |
| Código: `electron/main/nfse/infrastructure/xml-dsig.ts` | Repositório | Estado local | 2026-12-03 |
| Código: `electron/main/nfse/application/tomadas-service.ts` | Repositório | Estado local | 2026-12-03 |
| Código: `electron/main/nfse/application/status-worker.ts` | Repositório | Estado local | 2026-12-03 |
| Auditoria interna: `docs/relatorio-auditoria-nfse-2026-12-02.md` | Repositório | 02/12/2026 | 2026-12-03 |

## 10. Observações de rastreabilidade

- **Não inventar rotas:** onde este relatório cita rotas de manual/Swagger publicado, a confirmação final deve ser feita no Swagger oficial da respectiva base antes de codificação.
- **Separar oficial vs local:** o PDF gerado por `danfse-renderer.ts` deve ser tratado como artefato local/auxiliar até validação de conformidade com a API/NT DANFSe.
- **Ambiente e certificado por operação:** handlers e workers que fazem chamadas externas devem receber ambiente/certificado/contexto explícito; hardcode `homologacao` e `certificateId: null` são aceitáveis só em modo simulado claramente sinalizado.
- **Contrato de evento:** tratar Pedido de Registro de Evento como DF-e XML assinado, não como JSON genérico.
