# Estudo 02 — Documentação Técnica NFS-e Nacional (Produção) x Sistema MULTI-GOV

> **Documento histórico.** Estudo datado de 3 de dezembro de 2026. A emissão de NFS-e foi
> descontinuada e removida do código ([ADR 0019](../../adr/0019-nfse-somente-coleta.md)); hoje o
> módulo NFS-e faz somente coleta de documentos do ADN Contribuintes. Este texto não descreve o
> escopo atual; consulte [Módulo NFS-e](../../../knowledge/nfse.md) para o presente.

- **Data:** 2026-12-03
- **Autor:** Subagente de conformidade NFS-e (OpenCode)
- **Escopo:** Página oficial “Documentação Atual (Produção)” e páginas técnicas correlatas do Portal Nacional NFS-e (`gov.br/nfse`), confrontadas com o módulo NFS-e do repositório `C:\Users\david\OneDrive\Documentos\MULTI-GOV`.
- **Base oficial primária:** https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual (capturada em 2026-12-03; página indica “Publicado em 10/12/2025 20h15 Atualizado em 25/11/2026 17h26”).
- **Fontes correlatas consultadas:** APIs Prod. Restrita/Produção, RTC, Documentação Técnica (Homologação/testes), auditoria interna `docs/relatorio-auditoria-nfse-2026-12-02.md`, ADRs 0011–0018 e código-fonte do módulo.

## Resumo executivo

**Veredito: NÃO APTO para emissão em produção no estado atual.** O sistema evoluiu substancialmente desde a auditoria de 2026-12-02 (há schema Zod, builder DPS, assinatura XMLDSig real/simulada, gateway com mTLS injetável, idempotência, mandato/lease, fail-closed parcial, catálogos NBS/CST/cClassTrib/cIndOp/municípios/países), mas **ainda não há evidência de conformidade ponta a ponta com o leiaute oficial Anexo I / XSD v1.01 / NT 009**. Os bloqueadores principais são: (1) **DPS XML simplificado e provavelmente não aderente ao XSD/anexo oficial** (estrutura/tags/namespaces/campos obrigatórios não comprovados contra o esquema); (2) **assinatura simulada em homologação e ausência de prova de assinatura real aceita pelo SEFIN**; (3) **transporte real depende de flag/certificado e não há evidência de emissão bem-sucedida em Produção Restrita**; (4) **validação XSD local estrutural é apenas string-contains, não validação contra XSD oficial**; (5) **lacunas de cobertura de eventos/cancelamento/rejeição/consulta por chave, parametrização municipal, DANFSe NT 008, e governança de catálogos/versões**. 

Para aptidão de produção, o mínimo é: validar DPS gerada contra `NFSe-ESQUEMAS_XSD-v1.01` (pacote oficial), emitir com sucesso em Produção Restrita com mTLS+XMLDSig real, tratar retorno/erros/eventos conforme manuais/Anexo II, e fechar trilha de evidências (protocolo, chave, XML autorizado, DANFSe, auditoria).

## 1. Inventário de artefatos — Documentação Atual (Produção)

> Observação: PDFs/XLSX/ZIP não foram extraídos binariamente nesta auditoria; metadados abaixo vêm do nome do arquivo, URL, texto/estrutura da página oficial e correlação com ADR/auditoria interna. Onde o conteúdo interno não foi confirmado, marquei “Conteúdo esperado (não extraído)”.

### 1.1 Guias

| Artefato | Versão / data (pelo nome/página) | URL | Finalidade (esperada/indicada) | Impacto na emissão | Obrigatoriedade prática |
|---|---|---:|---|---|---|
| Guia do Emissor Público Nacional Web | v1.3, 20261031 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/guia-emissor-publico-nacional-web-snnfse-ern-v1.3-20261031.pdf | Orienta uso do Emissor Web oficial; referência de comportamento de campos, regras de tela e fluxos. | Médio: referência funcional para validar UX/regras de negócio; não substitui XSD/Anexo I. | Recomendado |
| Guia do Painel Administrativo Municipal | v1.2, 20251001 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/guia-painel-administrativo-municipal-snnfse-v1.2-20251001.pdf | Parametrização municipal (alíquotas, benefícios, regras locais) via painel. | Alto para cálculo ISS correto por município: fonte de parametrização oficial. | Recomendado/Alto para ISS municipal |

### 1.2 Manuais

| Artefato | Versão / data | URL | Finalidade | Impacto na emissão | Obrigatoriedade prática |
|---|---|---:|---|---|---|
| API - Manual de Contribuintes - Emissor Público | v1.0, 20250317 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/manual-contribuintes-emissor-publico-api-snnfse-v1.0-20250317.pdf | Contrato de uso das APIs para contribuintes/emissores públicos; autenticação, endpoints, mensagens. | **Crítico**: define integração de emissão/consulta/eventos. | **Obrigatório para integração** |
| API - Manual de Contribuintes - Guia de Utilização das APIs do ADN | v1.1, 20261103 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/manual-contribuintes-api-adn-snnfse-v1-1-20261103.pdf | Uso das APIs do ADN por contribuintes (compartilhamento, consulta, documentos). | Alto: suporte a consultas/tomadas/documentos e conciliação. | Alto |
| API - Manual de Contribuintes - Emissor Público Nacional - Emissão por Decisão Administrativa ou Judicial | v1.0, 20260126 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/manual-contribuintes-emissor-publico-api-emissao-decisao-administrativa-judicial-v1.0-20260126.pdf | Fluxo especial de emissão por decisão administrativa/judicial. | Médio/condicional: obrigatório se o produto suportar esse caso. | Condicional |
| API - Manual de Municípios - ADN (Compartilhamento) | v2.0, 20251125 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/manual-municipios-api-adn-snnfse-v2.0-20251125.pdf | Compartilhamento ADN para municípios. | Baixo para emissor contribuinte; útil para interoperabilidade/conciliação. | Opcional para emissor |
| API - Manual de Municípios - CNC (Cadastro Nacional de Contribuintes) | v1.0, 20250325 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/manual-municipios-cnc-api-snnfse-v1.0-20250325.pdf | Cadastro Nacional de Contribuintes. | Médio: cadastro/validação cadastral e qualidade de dados. | Recomendado |
| API - Manual de Municípios - Emissor Público | v1.0, 20250317 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/manual-municipios-emissor-publico-api-snnfse-v1.0-20250317.pdf | Integração para municípios emissores. | Baixo para emissor privado/contribuinte. | Opcional |

### 1.3 Esquemas XSD

| Artefato | Versão / data | URL | Finalidade | Impacto na emissão | Obrigatoriedade prática |
|---|---|---:|---|---|---|
| NFSe-ESQUEMAS_XSD-v1.01 | v1.01, 20260209 (ZIP) | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/esquemas-xsd-v1.01-20260209.zip | Esquemas oficiais de validação XML (DPS/NFSe/eventos, conforme pacote). **Validador final.** | **Crítico**: emissão sem validação XSD oficial tem alto risco de rejeição. | **Obrigatório** |

### 1.4 Anexos de Domínio

| Artefato | Versão / data | URL | Finalidade | Impacto na emissão | Obrigatoriedade prática |
|---|---|---:|---|---|---|
| ANEXO_A-MUNICIPIO_IBGE-PAISES_ISO2 | v1.00, 20251210 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/anexo-a-municipio-ibge-paises-iso2-snnfse-v1.00-20251210.xlsx | Domínios de municípios IBGE (7 dígitos) e países ISO2. | **Crítico** para endereços/tomador/obra/local de prestação/incidência. | **Obrigatório** |
| ANEXO_B-NBS2-LISTA_SERVICO_NACIONAL | v1.01, 20260122 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/anexo-b-nbs2-lista-servico-nacional-snnfse-v1.01-20260122.xlsx | NBS 2.0 e lista de serviço nacional; correlações cTribNac/NBS/serviço. | **Crítico** para `cTribNac`, `NBS`, enquadramento de serviço. | **Obrigatório** |
| ANEXO_C-INDOP_IBSCBS | v1.01 (sem data no nome exibido) | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/anexo-c-indop-ibscbs-snnfse-v1.01.xlsx | Domínio `cIndOp` para IBS/CBS. | **Crítico** (RTC/IBSCBS). | **Obrigatório** |

### 1.5 Anexos de Layout

| Artefato | Versão / data | URL | Finalidade | Impacto na emissão | Obrigatoriedade prática |
|---|---|---:|---|---|---|
| ANEXO_I-SEFIN_ADN-DPS_NFSe | v1.01, 20260209 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/anexo-i-sefin-adn-dps-nfse-snnfse-v1.01-20260209.xlsx | Layout canônico DPS/NFSe (campos, tipos, cardinalidade, regras). | **Crítico**: base do builder XML. | **Obrigatório** |
| ANEXO_II-SEFIN_ADN-PEDREGEVT_EVT | v1.01, 20260122 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/anexo-ii-sefin-adn-pedregevt-evt-snnfse-v1.01-20260122.xlsx | Layout de pedidos/registro de eventos (cancelamento, substituição, manifestação etc.). | **Crítico** para ciclo pós-emissão. | **Obrigatório** para eventos |
| ANEXO_III-CNC | v1.00, 20251216 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/anexo-iii-cnc-snnfse-v1.00-20251216.xlsx | Layout CNC. | Médio: cadastro/contribuintes. | Recomendado |
| ANEXO_IV-ADN | v1.00, 20251216 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/anexo-iv-adn-snnfse-v1.00-20251216.xlsx | Layout ADN. | Médio: compartilhamento/consulta documentos. | Recomendado |
| ANEXO_V-PAINEL_ADM_MUNICIPAL | v1.00, 20251216 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/anexo-v-painel-adm-municipal-snnfse-v1.00-20251216.xlsx | Layout/regras do painel administrativo municipal. | Alto para parametrização municipal. | Recomendado |

## 2. Artefatos correlatos obrigatórios para contexto de produção

A página “Documentação Atual” não é suficiente isoladamente. As páginas correlatas oficiais trazem endpoints, RTC e ambiente de homologação.

### 2.1 APIs — Produção Restrita e Produção

Fonte: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao (capturada 2026-12-03; página indica atualização 20/08/2026).

| Serviço | Produção Restrita | Produção | Impacto |
|---|---|---|---|
| CNC | `https://adn.producaorestrita.nfse.gov.br/cnc/docs/index.html` (+ municipio/consulta) | `https://adn.nfse.gov.br/cnc/docs/index.html` (+ municipio/consulta) | Cadastro/consulta contribuinte |
| ADN | `https://adn.producaorestrita.nfse.gov.br/docs/index.html` (+ municipios/contribuintes) | `https://adn.nfse.gov.br/docs/index.html` (+ municipios/contribuintes) | Compartilhamento, consultas, documentos |
| Parâmetros Municipais | `https://adn.producaorestrita.nfse.gov.br/parametrizacao/docs/index.html` | `https://adn.nfse.gov.br/parametrizacao/docs/index.html` | **Alíquota/regras municipais** |
| DANFSe | `https://adn.producaorestrita.nfse.gov.br/danfse/docs/index.html` | `https://adn.nfse.gov.br/danfse/docs/index.html` | Representação oficial/DANFSe |
| SEFIN Nacional | `https://sefin.producaorestrita.nfse.gov.br/API/SefinNacional/docs/index` | `https://sefin.nfse.gov.br/SefinNacional/docs/index` | **Emissão/consulta/eventos DPS/NFSe** |
| Painel Adm. Municipal | `https://www.producaorestrita.nfse.gov.br/PainelMunicipal/...` | `https://www.nfse.gov.br/PainelMunicipal/...` | Parametrização municipal |

**Observação de conformidade:** o sistema possui constantes de ambiente em `electron/main/nfse/infrastructure/sefin-adapter.ts` (produção/homologação), mas a página oficial lista endpoints com caminhos específicos (ex.: SEFIN produção `/SefinNacional/docs/index`, restrita `/API/SefinNacional/docs/index`). O código usa caminhos como `/SefinNacional/dps`, `/SefinNacional/nfse/{chave}`, `/SefinNacional/tomadas`, `/SefinNacional/sequencia` — **compatibilidade precisa ser validada contra Swagger oficial atual**.

### 2.2 RTC — Reforma Tributária do Consumo

Fonte: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc (capturada 2026-12-03; página indica atualização 02/12/2026 18h04).

| Artefato | Versão / data | URL | Finalidade | Impacto |
|---|---|---:|---|---|
| NT SE/CGNFS-e nº 009 | v1.02, 23/10/2026 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/nt-009-se-cgnfse-v1-02.pdf | Adequações de layout NFS-e para RTC/IBSCBS. | **Crítico** |
| Anexo VI - Leiautes RN RTC IBSCBS | v1.04.02 (NT 009 v1.02) | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/anexovi-leiautesrn_rtc_ibscbs-v1-04-02-nt009.xlsx | Leiautes/regras de negócio RTC IBSCBS. | **Crítico** |
| Anexo VII - IndOp IBSCBS | v1.03.00 (NT 009 v1.01) | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/anexovii-indop_ibscbs_v1-03-00-nt009.xlsx | Indicadores de operação IBSCBS. | **Crítico** |
| Anexo VIII - Correlação Item Serv., NBS, cClassTrib, cIndOp | v1.02.00, 26/10/2026 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/anexo_viii-tabela-correlacao-v01-02-00-20261026.xlsx | Correlação orientativa. Página traz aviso: “trabalho inicial, ainda em desenvolvimento; NÃO HÁ REGRAS DE NEGÓCIO BASEADAS NESTE ANEXO NO AMBIENTE DO PILOTO RTC... NEM EM PRODUÇÃO”. | **Médio: usar como sugestão, nunca trava dura** |
| NT 010 SE/CGNFS-e | v1.00 | https://www.gov.br/nfse/pt-br/nfs-e-via/documentacao-tecnica/notas-tecnicas/nt-010-se-cgnfse-leiaute-nfse-via-v-1.00.pdf | NFS-e Via e Evento de Manifestação do Adquirente. | Médio/condicional (manifestação/eventos) |
| NT 008 SE/CGNFS-e | v1.02, 14/07/2026 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/nt-008-se-cgnfse-danfse-20260714-v1-02.pdf | Layout DANFSe. | Alto para DANFSe oficial |

**Alinhamento parcial no código:** `NFSE_VERSIONS` em `electron/main/nfse/infrastructure/dps-builder.ts` declara `leiauteVersion: '1.01'`, `ntVersion: '009 v1.02'`, `anexoViVersion: 'v1.04.02'`, `anexoViiVersion: 'v1.03.00'`, `xsdVersion: 'v1.01-20260209'` — compatível com os artefatos listados. Porém o hash XSD é `sha256:vendored-nfse-esquemas-xsd-v1-01` (placeholder lógico), **não um hash calculado do ZIP oficial**.

### 2.3 Produção Restrita (Homologação/Testes)

Fonte: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita (capturada 2026-12-03; atualização 25/11/2026 15h59).

| Artefato | Versão / data | URL | Impacto |
|---|---|---:|---|
| Guia Utilização do MAN | v1.00, 08abr2026 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/guia-utilizacao-do-man-v1-00-08abr2026.pdf | Apuração nacional; médio |
| Guia Emissor Público Nacional Web (com IBS/CBS) | v1.4, 20261124 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/prod-res-guia-emissor-publico-nacional-web-snnfse-ern-v1-4-20261124.pdf | Referência funcional homolog |
| Guia Painel Administrativo Municipal | v1.4, 20261123 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/prod-res-guia-painel-administrativo-municipal-snnfse-v1-4-20261123.pdf | Parametrização municipal |
| Manual Municípios API ADN | v2.1, 20261123 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/prod-res-manual-municipios-apis-adn-snnfse-v2-1-20261123.pdf | ADN homolog |
| Manual Municípios API Emissor Público | v1.2, 20261123 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/prod-res-manual-municipios-emissor-publico-api-snnfse-v1-2-20261123.pdf | Municípios/emissor |
| Anexo I SEFIN ADN DPS NFSe Prod. Restrita | v1.01, 20261124 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/anexo_i-sefin_adn-dps_nfse-snnfse_prodrest-v1-01-20261124.xlsx | **Crítico**: confirmar se difere da produção |
| Anexo II SEFIN ADN PEDREGEVT EVT Prod. Restrita | v1.01, 20261020 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/anexo_ii-sefin_adn-pedregevt_evt-snnfse_prodrest-v1-01-20261020.xlsx | Eventos homolog |
| Anexo B NBS2 Lista Serviço Nacional Prod. Restrita | v1.01, 20260122 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/anexo_b-nbs2-lista_servico_nacional-snnfse-prodrest-v1-01-20260122.xlsx | Domínio |
| Anexo C IndOp IBSCBS Prod. Restrita | v1.01, 20260122 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/anexo_c-indop_ibscbs-snnfse-prodrest-v1-01-20260122.xlsx | Domínio |
| Esquemas XSD Produção Restrita | 20261124 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/esquemas-xsd-producao-restrita-20261124.zip | **Crítico**: validar antes de promover |

**Risco:** existem artefatos de produção restrita com datas/nomes diferentes dos de produção. O sistema precisa tratar **versão por ambiente/competência** e não assumir que o ZIP de produção restrita é idêntico ao de produção.

## 3. Matriz de conformidade (documentação x sistema)

Legenda: **Conforme** = evidência clara no código; **Parcial** = implementado de forma incompleta/simplificada; **Não conforme** = ausente ou contraditório; **Não verificado** = depende de artefato binário/swagger/teste real.

| Requisito oficial | Evidência no sistema | Status | Observações / risco |
|---|---|---:|---|
| Uso de leiaute vigente 1.01 | `NFSE_VERSIONS.leiauteVersion='1.01'` (`dps-builder.ts`); schema aceita `leiaute='1.01'` (`emitir-schema.ts`) | Parcial | Versão declarada, mas XML não comprovado contra XSD 1.01. |
| XSD oficial como validação final | `validateDpsXmlStructure` faz checagem por string/contains (`dps-builder.ts`) | **Não conforme** | Não valida contra `NFSe-ESQUEMAS_XSD-v1.01`. Rejeição provável em SEFIN. |
| DPS com grupos obrigatórios do Anexo I | Builder inclui `infDPS`, prest, toma, serv, valores, IBSCBS, obra opcional (`dps-builder.ts`) | Parcial | Estrutura simplificada; faltam campos/grupos típicos do Anexo I (ex.: `tpAmb`, `tpEmit`, `verAplic`, `cMotivoEmisTI`, estrutura detalhada de `prest/toma/end`, `tribMun/tribFed/totTrib`, `indFinal` etc.). **Não verificado contra XSD**. |
| Identificador DPS (`Id`, série, nDPS) | `dpsId` formato `DPS...`, validação `validateDpsId`; série 5 dígitos; nDPS alocado por sequência (`numbering-policy.ts`, `emission-service.ts`) | Parcial | Falta confirmação de regra oficial exata de `Id`/chave DPS conforme manual SEFIN/Anexo I. `dpsId` é montado localmente por concatenação simples. |
| `dCompet` e `dhEmi` válidos | `competencia AAAA-MM`, `dCompet=AAAA-MM-01`, `dhEmi` ISO com timezone, rejeita futuro >5min (`emitir-schema.ts`, `emission-service.ts`) | Parcial | Bom baseline; falta validar regras oficiais completas (janela retroativa municipal, fuso, formato aceito pelo XSD, coerência com competência). |
| Prestador completo (CNPJ/IM/endereço/cMun/UF/regime) | `resolvePrestador` exige `cMun`, `UF`, usa tax settings (`emission-service.ts`) | Parcial | Endereço completo do prestador não aparece no XML; IM opcional; regime enviado como string interna, não mapeamento oficial. |
| Tomador identificado/não identificado/exterior | Schema discriminado e builder suporta 3 tipos (`emitir-schema.ts`, `dps-builder.ts`) | Parcial | Endereço/email/telefone/NIF/país tratados simplificadamente; falta aderência fina ao Anexo I/XSD. |
| Serviço: cTribNac, cTribMun, NBS, descrição, local prestação | Presentes no schema/builder/validação fiscal (`emitir-schema.ts`, `fiscal-values-policy.ts`, `dps-builder.ts`) | Parcial | Falta confirmar nomes/tags e hierarquia exata do XSD (`cServ`, `locPrest`, etc.). |
| Valores ISS (vServ, descontos, dedução, vBC, pAliq, vISS, retenção) | `validateValores` calcula vBC/vISS; builder escreve tags básicas (`fiscal-values-policy.ts`, `dps-builder.ts`) | Parcial | Cobre regra básica; não cobre estrutura oficial completa de `valores` (tribMun/tribFed/totais/benefícios/retencões federais no layout). |
| IBS/CBS (CST, cClassTrib, cIndOp, bases/valores) | Valida existência/compatibilidade e escreve CST/cClassTrib/cIndOp (`fiscal-values-policy.ts`, `dps-builder.ts`) | **Não conforme / Parcial crítico** | Grupo IBSCBS no builder contém apenas 3 campos. NT 009/Anexo VI exigem estrutura muito mais rica; risco alto de rejeição XSD/regra. |
| Anexo A (IBGE/país ISO2) | Catálogos `nfse-municipios.json`, `nfse-paises.json` existem (`shared/catalogos`) | Parcial | Presença de arquivos é positiva; falta manifesto de versão/vigência/hash/fonte e prova de alinhamento com Anexo A v1.00. |
| Anexo B (NBS/cTribNac) | `nfse-nbs.json`, `nfse-nbs-subitens.json`, `nfse-ctribnac.json`, `nfse-lc116.json`; normalização/lookup (`shared/nfse-catalogo.ts`) | Parcial | Boa base local; falta governança de atualização por versão oficial e validação de completude contra Anexo B v1.01. |
| Anexo C / Anexo VII (cIndOp) | `nfse-cindop.json`, validação de serviço (`fiscal-values-policy.ts`) | Parcial | Precisa confirmar aderência à versão vigente (C v1.01 / VII v1.03.00) e regras de vigência. |
| Assinatura XMLDSig enveloped ICP-Brasil | `xml-dsig.ts` implementa RSA-SHA256, exc-c14n, enveloped, ref infDPS; `vault-signer.ts` tem caminho real via PFX; auto-verificação (`xml-dsig.ts`) | Parcial | Implementação promissora; falta prova de interoperabilidade com SEFIN (cert A1 ICP-Brasil real, cadeia, política de assinatura exigida). Homologação sem HSM usa assinatura simulada. |
| mTLS com certificado ICP-Brasil | `createMtlsFetch` injetável; `resolveRealTransportFetch` abre PFX do cofre (`sefin-adapter.ts`) | Parcial | Depende de flag `nfseRealTransportEnabled`, cert no cofre e PFX/senha. Sem evidência de teste ponta a ponta. |
| Ambiente Produção Restrita antes de Produção | Ambientes mapeados; emissão default `homologacao`; produção bloqueada por flags (`emission-service.ts`, `sefin-adapter.ts`) | Conforme (guarda) / Parcial (operação) | Guarda fail-closed existe; falta fluxo operacional completo validado em PR. |
| Eventos Anexo II (cancelamento/substituição/manifestação) | `cancelar`/`registrarEvento` IPC chamam gateway; `reemitir` registra intenção e evento 105102 (`handlers.ts`, `emission-service.ts`) | Parcial | Cobertura incompleta; payloads simplificados; sem validação contra Anexo II/XSD de eventos; manifestação adquirente não claramente exposta. |
| Consulta status/DPS/nota | `consultarStatus`, `consultarDps`, `verificarStatus` existem (`sefin-adapter.ts`, `handlers.ts`) | Parcial | Endpoints/contratos precisam ser validados no Swagger oficial; UI/fluxo operacional não auditado aqui. |
| Parametrização municipal | Página APIs aponta endpoint de parametrização; sistema não mostra cliente dedicado | **Não verificado / provável lacuna** | Não encontrei consumo de `/parametrizacao` no módulo NFS-e. Risco de alíquota/regra municipal incorreta. |
| DANFSe conforme NT 008 | Existe `danfse-renderer.ts` (não inspecionado a fundo) e endpoint DANFSe no portal | Não verificado | Precisa conferência com NT 008 v1.02. |
| Catálogos versionados com rastreabilidade | Arquivos JSON em `shared/catalogos`; `NFSE_VERSIONS` no builder | Parcial | Sem `catalog-manifest.json` com hash/vigência/fonte por arquivo; README descreve curadoria manual. |
| Fail-closed/auditoria | Mandato, lease, idempotência, bloqueio produção, `file_store_failed` marca falha, auditoria em eventos (`emission-service.ts`, ADR 0017) | Parcial | Bom avanço; ainda há pontos best-effort e trilha/auditoria completa conforme ADR 0017 não verificada ponta a ponta. |
| IPC/schema no limite | Handlers usam Zod em quase todos canais; `nfse.catalogos` e `nfse.status` sem input (`handlers.ts`) | Conforme/Parcial | Melhora grande vs auditoria anterior; ainda revisar exposição de `simulado: true` fixo em `status` e coerência de ambientes. |
| Rejeição tratada e reprocessável | Notas rejeitadas persistidas com `erroNormalizado` e draft (`emission-service.ts`, `handlers.ts`) | Parcial | Bom para operação; precisa mapear códigos/mensagens oficiais SEFIN/ADN. |

## 4. Gaps críticos para aptidão de emissão em produção

### Bloqueadores (P0 — impedir go-live)

1. **Sem validação XSD oficial.** `validateDpsXmlStructure` apenas verifica substrings. Obrigatório validar contra o ZIP `NFSe-ESQUEMAS_XSD-v1.01-20260209` (e pacote vigente por ambiente). Evidência: `electron/main/nfse/infrastructure/dps-builder.ts`.
2. **DPS provavelmente não conforme ao Anexo I/XSD.** O builder gera XML simplificado com tags como `prest`, `toma`, `serv`, `valores`, `IBSCBS`, `obs`; não há evidência de campos/estruturas exigidos pelo leiaute oficial (ex.: `tpAmb`, `tpEmit`, `verAplic`, `cMotivoEmisTI`, estruturas oficiais de prestador/tomador/serviço/tributação municipal/federal/totais, regras de formatação). Evidência: `dps-builder.ts`, `emitir-schema.ts`.
3. **IBSCBS incompleto para RTC.** Builder grava apenas `CST`, `cClassTrib`, `cIndOp`. NT 009/Anexo VI v1.04.02 definem leiaute RTC detalhado; isso é alto risco de rejeição. Evidência: `dps-builder.ts`, `NFSE_VERSIONS`.
4. **Sem evidência de emissão real em Produção Restrita.** O código suporta transporte real por injeção mTLS, mas default operacional e status retornam simulação em vários caminhos; não há evidência de protocolo/chave reais do SEFIN em teste integrado. Evidência: `sefin-adapter.ts`, `handlers.ts` `nfse.status` retorna `simulado: true`.
5. **Assinatura real não comprovada com SEFIN.** XMLDSig existe, mas assinatura simulada é usada em homologação sem signer; produção exige signer/HSM/cofre. Falta teste de aceitação com certificado ICP-Brasil e validação pelo SEFIN. Evidência: `vault-signer.ts`, `xml-dsig.ts`.
6. **Contratos de API não verificados contra Swagger oficial.** Paths como `/SefinNacional/dps`, `/SefinNacional/tomadas`, `/SefinNacional/sequencia` são implementados, mas precisam ser confirmados nos Swagger de produção/restrita. Divergência de path/payload = falha de integração. Evidência: `sefin-adapter.ts`, página APIs.

### Altos (P1 — risco de rejeição/divergência)

7. **Parametrização municipal não integrada.** Endpoint oficial existe (`/parametrizacao`); sem consumo, alíquota ISS/benefícios/regras podem divergir por município. 
8. **Eventos Anexo II incompletos.** Cancelamento/substituição/manifestação precisam seguir layouts e regras do Anexo II; `reemitir` atual registra evento 105102 com payload mínimo e depende de gateway homolog. 
9. **`nfse.status` hardcoded/simulado.** `handlers.ts` retorna `ambiente: 'homologacao'`, `simulado: true` fixo, mesmo havendo flags de produção. Isso pode enganar operação/suporte.
10. **Governança de catálogos insuficiente.** Não há `catalog-manifest.json` com versão, vigência, fonte, hash por arquivo; Anexo A/B/C/RTC precisam rastreabilidade. 
11. **CNPJ alfanumérico tratado de forma conservadora.** `validation-policy.ts` aceita formato alfanumérico quando flagada, mas comenta que algoritmo final não foi confirmado; precisa alinhamento com regra oficial vigente antes de habilitar produção.
12. **DANFSe não verificado contra NT 008 v1.02.** Risco de documento auxiliar incorreto/incompleto.

### Médios (P2 — robustez operacional)

13. **Cobertura de testes de conformidade insuficiente.** A auditoria interna indicava apenas teste de catálogo; é necessário suíte com golden XMLs válidos/invalidos por XSD, cenários RTC, eventos, idempotência, erro de portal.
14. **Observabilidade e trilha fiscal por ambiente/versão.** Guardar `xsdPackageHash` real, versão do catálogo, endpoint/base URL, resposta bruta normalizada (sem PII/sigilo), protocolo/chave.
15. **Fluxo de decisão administrativa/judicial não suportado.** Manual específico existe; se cliente solicitar, será gap funcional.

## 5. Comparação com auditoria interna (2026-12-02)

A auditoria `docs/relatorio-auditoria-nfse-2026-12-02.md` concluiu “NÃO IR PARA PRODUÇÃO”. Desde então houve melhorias visíveis: builder real (não mais placeholder de 8 tags), schema Zod forte, IBSCBS/cMun/NBS/cTribNac presentes no fluxo, assinatura XMLDSig com xml-crypto, gateway com ambientes oficiais e mTLS injetável, mandato/lease, idempotência, persistência de rejeição. **Contudo**, os bloqueadores de conformidade normativa permanecem: validação XSD oficial, aderência completa ao Anexo I/VI, prova de interoperabilidade SEFIN em PR, e completude de eventos/parametrização/DANFSe. Portanto o veredito permanece **NÃO APTO**.

## 6. Plano de ação recomendado (priorizado)

| Prioridade | Ação | Entrega objetiva | Critério de aceite |
|---:|---|---|---|
| P0 | Empacotar XSD oficial v1.01 e validador real | Validação XML contra XSD antes de assinar/enviar; hash SHA-256 real do ZIP | 100% dos golden files válidos passam; inválidos falham com erro claro |
| P0 | Reescrever/ajustar `buildDpsXml` conforme Anexo I + Anexo VI | XML aderente ao leiaute oficial, incluindo IBSCBS completo | XML passa no XSD e é aceito em Produção Restrita |
| P0 | Prova de integração SEFIN Produção Restrita | Emissão real com certificado ICP-Brasil, mTLS, XMLDSig | Retorno com protocolo/chave reais; consulta confirma autorização |
| P0 | Corrigir `nfse.status`/telemetria de ambiente | Status reflete ambiente real, flags, simulado/real | Sem hardcode enganoso; UI mostra PR/Produção/Simulado corretamente |
| P1 | Implementar cliente de Parametrização Municipal | Consulta/cache por cMun, fonte e data | Alíquota efetiva rastreável; divergência gera alerta |
| P1 | Completar eventos Anexo II | Cancelamento, substituição, manifestação, consultas | Eventos aceitos em PR; estados locais conciliados |
| P1 | Manifesto de catálogos | `catalog-manifest.json` com versão/fonte/hash/vigência | Atualização auditável; teste detecta drift |
| P1 | DANFSe NT 008 | Render/consumo conforme NT 008 v1.02 | Layout e campos obrigatórios conferidos |
| P2 | Suíte de conformidade automatizada | Testes XSD, golden XML, mocks de portal, idempotência, eventos | CI bloqueia regressão fiscal |

## 7. Fontes consultadas

Consultadas em **2026-12-03**:

- Portal Nacional NFS-e — Documentação Atual (Produção): https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual
- Portal Nacional NFS-e — APIs Prod. Restrita e Produção: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao
- Portal Nacional NFS-e — RTC: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc
- Portal Nacional NFS-e — Documentação Técnica (Homologação/testes): https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita
- Auditoria interna: `docs/relatorio-auditoria-nfse-2026-12-02.md`
- ADRs: `docs/adr/0011-nfse-modulo-main-local-only.md`, `0012-nfse-gateway-versionado.md`, `0013-nfse-fila-lease-idempotencia.md`, `0014-nfse-tenant-perfil-versionado.md`, `0015-nfse-numeracao-reemissao.md`, `0016-nfse-armazenamento-canonico.md`, `0017-nfse-fail-closed-auditoria.md`, `0018-nfse-tomadas-entradas-saidas.md`
- Código: `electron/main/nfse/application/emission-service.ts`, `electron/main/nfse/infrastructure/dps-builder.ts`, `electron/main/nfse/domain/emitir-schema.ts`, `electron/main/nfse/domain/validation-policy.ts`, `electron/main/nfse/domain/fiscal-values-policy.ts`, `electron/main/nfse/infrastructure/sefin-adapter.ts`, `electron/main/nfse/infrastructure/vault-signer.ts`, `electron/main/nfse/infrastructure/xml-dsig.ts`, `electron/main/nfse/handlers.ts`, `src/lib/nfse-forms.ts`, `shared/nfse-catalogo.ts`, `shared/catalogos/README.md`.

## 8. Limitações deste estudo

- Não foi possível extrair conteúdo interno de PDF/XLSX/ZIP por limitação de binários; o inventário usa metadados de nome/URL/página e descrição esperada. 
- Não foi realizada chamada real ao SEFIN/ADN/DANFSe/Parametrização; conformidade de interoperabilidade está marcada como parcial/não verificada.
- A avaliação do XML foi feita por inspeção estática do builder, não por validação contra os XSD oficiais. Isso é deliberadamente tratado como gap bloqueador.
