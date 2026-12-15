# 05 — NFS-e: RTC / Reforma Tributária do Consumo (IBS/CBS)

> **Documento histórico.** Estudo datado de 3 de dezembro de 2026. A emissão de NFS-e foi
> descontinuada e removida do código ([ADR 0019](../../adr/0019-nfse-somente-coleta.md)); hoje o
> módulo NFS-e faz somente coleta de documentos do ADN Contribuintes. Este texto não descreve o
> escopo atual; consulte [Módulo NFS-e](../../../knowledge/nfse.md) para o presente.

- **Data da análise:** 2026-12-03
- **Escopo:** página RTC do Portal NFS-e Nacional e artefatos listados (NT 001–010, Anexos VI/VII/VIII e correlatos), confrontados com a implementação local.
- **Método:** leitura da página RTC, Documentação Atual (Produção) e Produção Restrita no gov.br; inspeção do código local (`electron/main/nfse/*`, `shared/*nfse*`). PDFs/XLSX não foram extraídos textualmente pelo ambiente (webfetch retornou `application/pdf` não suportado); conclusões sobre conteúdo interno de PDF/XLSX são limitadas ao que está exposto nas páginas do portal, nomes/versões dos arquivos e implementação local. Onde houver inferência, está marcado.

## 1. Resumo executivo

- A RTC da NFS-e está materializada no portal em uma trilha de NTs 001–010 e anexos VI/VII/VIII. O artefato RTC mais recente publicado na página RTC é **NT 009 v1.02 (23/10/2026)**, acompanhado de **Anexo VI LeiautesRN_RTC_IBSCBS v1.04.02**, **Anexo VII IndOp_IBSCBS v1.03.00** e **Anexo VIII correlação v1.02.00 (26/10/2026)**.
- Para **produção**, a página “Documentação Atual (Produção)” (atualizada 25/11/2026) publica XSD `v1.01-20260209`, Anexo I `v1.01-20260209`, Anexo II `v1.01-20260122`, Anexo B `v1.01-20260122` e **Anexo C IndOp IBSCBS v1.01**. A NT 004 declara que a versão do piloto estava em Produção Restrita desde 10/12/2025 e seria disponibilizada em produção a partir de **05/01/2026**. Em 2026-12-03, a evidência de portal indica que o layout com grupos IBSCBS já é a base de produção/homologação; a confirmação operacional final depende do ambiente SEFIN/ADN e das regras vigentes no XSD/Anexo I de produção.
- O sistema local **já modela o núcleo IBSCBS** (`CST`, `cClassTrib`, `cIndOp`) no schema, builder, validação fiscal, catálogos e importação XML. Porém, a implementação é **parcial** frente ao escopo RTC: o XML do `IBSCBS` contém apenas 3 tags; não há cálculo/base/alíquotas/valores IBS/CBS por item; não há suporte a regras condicionais por CST (redução, diferimento, suspensão, transferência de crédito, ajustes); não há eventos de manifestação do adquirente (NT 010); e o DANFSe local não está evidenciado como aderente à NT 008 v1.02.
- **Risco principal:** conformidade estrutural insuficiente para o leiaute RTC completo. O sistema pode validar e montar um subconjunto do IBSCBS, mas não cobre todo o contrato que pode ser exigido pelo XSD/validador SEFIN para cenários além do caso simples.

## 2. Linha do tempo e artefatos (portal RTC)

Fonte: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc (atualizado em 02/12/2026).

| Artefato | Versão/data no portal | Status observado | Evidência / observação |
|---|---|---:|---|
| NT 009 SE/CGNFS-e | v1.02 (23/10/2026) | Publicada no RTC; mais recente da trilha NT 009 | Página RTC lista como primeiro item; “adequações do layout da NFS-e, dado o contexto da Reforma Tributária do Consumo”. |
| Anexo VI — Leiautes RN RTC IBSCBS | v1.04.02 (NT 009 v1.02) | Publicado no RTC | Arquivo: `anexovi-leiautesrn_rtc_ibscbs-v1-04-02-nt009.xlsx`. |
| Anexo VII — IndOp IBSCBS | v1.03.00 (NT 009 v1.01) | Publicado no RTC | Nome do arquivo indica vínculo com NT 009 v1.01; página o lista junto à NT 009 v1.02. Requer confirmação de compatibilidade. |
| Anexo VIII — Correlação Item Serv./NBS/cClassTrib/cIndOp | v1.02.00 (26/10/2026) | **Não normativo para regra de negócio** | Aviso explícito no portal: “trabalho inicial, ainda em desenvolvimento; NÃO HÁ REGRAS DE NEGÓCIO BASEADAS NESTE ANEXO NO AMBIENTE DO PILOTO RTC (PRODUÇÃO RESTRITA) NEM EM PRODUÇÃO”. Sugestões para `municipios.nfs-e@rfb.gov.br`. |
| NT 010 SE/CGNFS-e | v1.00 | Publicada; escopo NFS-e Via + Manifestação do Adquirente | Página RTC aponta documentação em `/nfs-e-via/documentacao-tecnica`. Impacta eventos do adquirente, não o layout base da DPS padrão. |
| NT 008 SE/CGNFS-e | v1.02 (14/07/2026) | Publicada | “Dispõe sobre o DANFSe”. |
| NT 007 | v1.0 | Histórica/supersedida na trilha | Trazia Anexo VI v1.03.00 e Anexo VII v1.01.00. |
| NT 006 | — | Publicada; NFS-e Via | Adequações layout NFS-e Via. |
| Anexo VIII correlação | v1.01.00 | Histórica | Sem regras de negócio em piloto/produção. |
| Anexo VIII correlação | v1.00.00 | Histórica | Sem regras de negócio em piloto/produção; aviso citava disponibilidade em produção 01/01/2026. |
| NT 005 | — | **Não produção** (conforme texto) | “Esta versão NÃO estará disponível em ambiente de Produção em janeiro de 2026. A data de sua futura disponibilização será publicada neste portal.” |
| NT 004 | v2.00 (10/12/2025) | Piloto/homologação; produção a partir de 05/01/2026 (texto do portal) | “Disponível no ambiente de Produção Restrita... desde 10 de dezembro de 2025... será disponibilizada no ambiente de produção da NFS-e a partir de 5 de janeiro de 2026.” Inclui AnexoVI v1.01.03, AnexoVII v1.00.00, XSD RTC. |
| NT 003 | — | Histórica | Adequações layout RTC. |
| NT 002 | 28/02/2025 | Histórica | Adequações layout RTC. |
| NT 001 | — | Histórica | Adequações layout RTC. |

### 2.1 Documentação Atual (Produção) — evidência de vigência

Fonte: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual (atualizado 25/11/2026).

| Artefato | Versão/data | Observação |
|---|---|---|
| Guia Emissor Público Nacional Web | v1.3 20261031 | Produção. |
| Guia Painel Administrativo Municipal | v1.2 20251001 | Produção. |
| Manuais API (ADN/CNC/Emissor/Municípios/Decisão) | versões listadas na página | Inclui Emissão por Decisão Adm/Judicial v1.0 26/01/2026. |
| Esquemas XSD | `NFSe-ESQUEMAS_XSD-v1.01` (09/02/2026) | Validador estrutural de produção. |
| Anexo A — Município IBGE / Países ISO2 | v1.00 20251210 | Domínios de localização. |
| Anexo B — NBS2 / Lista Serviço Nacional | v1.01 20260122 | NBS/correlação serviço. |
| Anexo C — IndOp IBSCBS | v1.01 | Domínio de indicador de operação IBS/CBS em produção. |
| Anexo I — SEFIN_ADN DPS_NFSe | v1.01 20260209 | Layout DPS/NFS-e produção. |
| Anexo II — SEFIN_ADN PEDREGEVT_EVT | v1.01 20260122 | Eventos. |
| Anexos III/IV/V | v1.00 20251216 | CNC, ADN, Painel Adm Municipal. |

### 2.2 Produção Restrita (Homologação/Testes) — evidência de piloto

Fonte: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita (atualizado 25/11/2026).

| Artefato | Versão/data | Observação |
|---|---|---|
| Guia Utilização do MAN | v1.00 08/04/2026 | Módulo de Apuração Nacional. |
| Guia Emissor Web (com formulário IBS/CBS) | v1.4 20261124 | Homologação com IBS/CBS. |
| Guia Painel Administrativo Municipal | v1.4 20261123 | Homologação. |
| Manual Municípios API ADN | v2.1 20261123 | Homologação. |
| Manual Municípios API Emissor Público | v1.2 20261123 | Homologação. |
| NT 009 | link para v1.01 no quadro de produção restrita | A página RTC lista NT 009 v1.02; a produção restrita ainda referencia NT 009 v1.01 no quadro — divergência de sinalização a confirmar. |
| Anexo I SEFIN ADN DPS NFSe Prod. Restrita | v1.01 20261124 | Layout teste. |
| Anexo II SEFIN ADN PEDREGEVT EVT Prod. Restrita | v1.01 20261020 | Eventos teste. |
| Anexo B NBS2 Lista Serviço Nacional Prod. Restrita | v1.01 20260122 | Domínio. |
| Anexo C IndOp IBSCBS Prod. Restrita | v1.01 20260122 | Referenciado como equivalente ao Anexo VII IndOp v1.00.00 da RTC. |
| Esquemas XSD Produção Restrita | 20261124 | Pacote de testes. |

## 3. Requisitos de emissão RTC (consolidados)

> **Nível de confiança:** alto para itens explicitados nas páginas do portal e no código local; médio para detalhes internos de PDFs/XLSX não extraídos; baixo onde marcado como inferência.

### 3.1 IBSCBS — presença e campos mínimos implementados localmente

O sistema local trata IBSCBS como obrigatório no builder e na validação estrutural:

- `dps-builder.ts` escreve `<IBSCBS><CST>...<cClassTrib>...<cIndOp>...</IBSCBS>` e rejeita ausência dessas tags (`validateDpsXmlStructure`). `NFSE_VERSIONS` declara `ntVersion: '009 v1.02'`, `anexoViVersion: 'v1.04.02'`, `anexoViiVersion: 'v1.03.00'`, `leiauteVersion: '1.01'`.
- `emitir-schema.ts` exige `ibsCbs.cst` (3 dígitos), `cClassTrib` (6 dígitos), `cIndOp` (6 dígitos).
- `fiscal-values-policy.ts` valida existência do CST, pertencimento de `cClassTrib` ao CST, existência de `cIndOp` e recorte `servico=true`; aplica restrições para Simples/MEI (`CST 000/200/410`) e imunidade/isenta (`CST 410`).
- `nfse-catalogo.ts` carrega catálogos CST/cClassTrib/cIndOp; `nfse-cst.json` contém 18 CSTs com flags `indRedAliq/indRedBC/indTransfCred/indDif` e lista de classes NFS-e.

### 3.2 cIndOp (Indicador de Operação)

- Portal produção publica **Anexo C — IndOp IBSCBS v1.01**; RTC publica **Anexo VII IndOp v1.03.00**. Há duas trilhas/versionamentos visíveis.
- Localmente: 39 códigos no catálogo, 23 marcados `servico=true`; validação bloqueia cIndOp inexistente ou não-serviço para NFS-e. Isso está alinhado com o recorte de serviço, mas depende da atualização do catálogo para a versão vigente.

### 3.3 cClassTrib e CST

- Localmente: 73 cClassTrib no recorte NFS-e (`nfse-cclasstrib.json`), cada um com CST pai, percentuais de redução IBS/CBS, tipo de alíquota, indicadores `indCredPresOper/indEstornoCred/indTribRegular`.
- Regra local: `findCclassTrib` pode exigir compatibilidade com CST; `fiscal-values-policy` rejeita combinação inválida. Bom controle de integridade referencial.
- Lacuna: os indicadores de redução/diferimento/regularização/crédito presumido **não são usados para calcular ou exigir grupos adicionais no XML**; são apenas metadados de catálogo.

### 3.4 Bases, alíquotas e valores IBS/CBS

- `nfse-tributos.ts` implementa regra de ouro: base IBS/CBS = `vServ - descIncond - dedução`; desconto condicionado não reduz; ISS/retenções não compõem base. Também modela sistemáticas Simples (`simples_das`, `regime_regular`, `hibrido`, `imune_isenta`) e calcula retenções.
- `fiscal-values-policy.ts` retorna `vBC_IbsCbs`, mas o builder **não serializa base/alíquota/valor IBS/CBS**; serializa apenas CST/cClassTrib/cIndOp.
- O payload de emissão (`nfse-emissao.ts`) carrega `pIbs/pCbs` e `simplesSistematica`, mas o `BuildDpsInput`/`buildDpsXml` não recebem esses campos. **Gap de ponta a ponta**: dados coletados podem não chegar ao XML.

### 3.5 Anexo VIII — correlação

- Portal é explícito: Anexo VIII é trabalho inicial, sem regra de negócio em piloto/produção. O uso correto é **sugestão/UX**, nunca bloqueio. O sistema local não deve endurecer validação com base nele.

### 3.6 DANFSe (NT 008)

- NT 008 v1.02 está publicada na RTC. O sistema tem `danfse-renderer.ts` para PDF local. Não foi evidenciada referência explícita à NT 008 v1.02 no código lido; é necessário conferir campos, QR, dados IBS/CBS e layout exigidos.

### 3.7 Manifestação do Adquirente (NT 010)

- NT 010 v1.00 trata de NFS-e Via e Evento de Manifestação do Adquirente; documentação relacionada está em `/nfs-e-via/documentacao-tecnica`. O repo não apresenta handlers/fluxos específicos de manifestação do adquirente. Gap se o produto pretende cobrir esse evento.

### 3.8 Eventos e operação

- Produção possui Anexo II v1.01 para eventos (PEDREGEVT/EVT). Cancelamento/substituição/manifestação devem seguir o evento oficial, não mutação local. O relatório de auditoria anterior já apontou reemissão local sem evento; esta análise RTC reforça: qualquer evento RTC-relacionado deve ser tratado pelo Anexo II/NT específica.

## 4. Matriz de conformidade (sistema x RTC)

| Tema | Evidência oficial | Implementação local | Status | Observação |
|---|---|---|---:|---|
| Versão leiaute | Produção: XSD/Anexo I v1.01 | `NFSE_VERSIONS.leiauteVersion='1.01'` | **Parcial** | Versão declarada ok; conformidade real depende do XML completo validar no XSD. |
| NT 009 | RTC: NT 009 v1.02 | `NFSE_VERSIONS.ntVersion='009 v1.02'` | **Parcial** | Metadado alinhado; conteúdo interno da NT não validado por PDF. |
| Anexo VI | RTC: v1.04.02 | `NFSE_VERSIONS.anexoViVersion='v1.04.02'` | **Parcial** | Metadado alinhado; builder não cobre todos os grupos possíveis do leiaute. |
| Anexo VII / IndOp | RTC: Anexo VII v1.03.00; Produção: Anexo C v1.01 | `NFSE_VERSIONS.anexoViiVersion='v1.03.00'`; catálogo 39 cIndOp, 23 serviço | **Atenção** | Duas referências de versão no portal; validar qual catálogo está vigente para o ambiente alvo. |
| IBSCBS mínimo | NT 009/Anexos RTC | `<IBSCBS><CST><cClassTrib><cIndOp>` | **Parcial** | Apenas campos mínimos. Sem bases/valores/alíquotas/indicadores condicionais. |
| CST | Anexo B/C/RTC | Catálogo 18 CSTs, flags de redução/dif/transfCred | **Bom (base)** | Falta aplicar comportamento por flag (exigir grupos/valores). |
| cClassTrib x CST | RTC | Validação de pertencimento e existência | **Bom** | Precisa manter catálogo sincronizado com versão vigente. |
| cIndOp serviço | Anexo C/Anexo VII | Bloqueia cIndOp não-serviço | **Bom** | Cobertura depende da atualização do catálogo. |
| Base IBS/CBS | LC 214/2025 art. 12 §2º V (regra implementada localmente) | `baseIbsCbs()` e `vBC_IbsCbs` calculados | **Parcial** | Cálculo existe, mas não é serializado no XML IBSCBS. |
| Alíquotas/valores IBS/CBS | RTC/layout | `pIbs/pCbs` existem no payload; não entram no DPS | **Gap** | Risco de rejeição/incompletude em cenários que exijam valores. |
| Simples Nacional sistemáticas | NT 009/LC 214 | `nfse-tributos.ts` modela 4 sistemáticas; validação fiscal limita CST para Simples/MEI | **Parcial** | Falta mapear sistemática para campos/grupos oficiais exigidos pelo leiaute. |
| Anexo VIII correlação | Portal: sem regra de negócio | Não há trava explícita encontrada; precisa garantir que nunca vire bloqueio | **OK/Atenção** | Manter como sugestão apenas. |
| DANFSe NT 008 | NT 008 v1.02 | `danfse-renderer.ts` existe | **Desconhecido/Gap** | Sem evidência de conformidade à NT 008 v1.02. |
| Manifestação do Adquirente NT 010 | NT 010 v1.00 | Não encontrado fluxo dedicado | **Gap** | Necessário se escopo incluir evento do adquirente. |
| Eventos Anexo II | Produção Anexo II v1.01 | `cancelar/reemitir` com lacunas históricas (auditoria prévia) | **Gap** | Confirmar implementação real de eventos SEFIN. |
| XSD validation | Produção XSD v1.01 | `validateDpsXmlStructure` faz checagem mínima de string | **Gap crítico** | Checagem de tags não substitui validação XSD. |

## 5. Gaps, ações e prioridade

| Prioridade | Gap | Impacto | Ação recomendada | Evidência local |
|---:|---|---|---|---|
| P0 | IBSCBS serializado apenas com CST/cClassTrib/cIndOp | Rejeição SEFIN ou não conformidade em cenários que exigem bases/valores/grupos | Mapear Anexo VI v1.04.02/Anexo I v1.01 e expandir `BuildDpsInput`, builder, schema, testes XSD/golden. | `dps-builder.ts:106-107`, `emitir-schema.ts:79-83` |
| P0 | Sem validação XSD real | Falso positivo de “XML válido” | Validar DPS assinável contra pacote XSD vigente por ambiente; fail-closed antes de assinar/enviar. | `dps-builder.ts:114-140` |
| P0 | Versões congeladas por ambiente não governadas | Emissão com leiaute errado | Criar fonte única de versões por ambiente (produção/homologação), congelar no snapshot do job/nota, expor na UI/auditoria. | `NFSE_VERSIONS` hardcoded |
| P1 | pIbs/pCbs/sistemática não chegam ao XML | Perda de dado fiscal e divergência cálculo x documento | Propagar campos do payload ao domínio/builder; definir regra por sistemática conforme NT 009. | `nfse-emissao.ts:235-239`, `dps-builder.ts:39-71` |
| P1 | Flags CST/cClassTrib sem efeito comportamental | Aceite de XML incompleto para casos de redução/diferimento/suspensão | Implementar motor de regras condicionais por CST/cClassTrib/indicadores; testes por cenário. | `nfse-cst.json` flags, `nfse-cclasstrib.json` indicadores |
| P1 | Catálogos possivelmente defasados frente à versão vigente | Rejeição por código inválido ou combinação desatualizada | Versionar catálogos com `fonte/versao/data/hash`; rotina de atualização controlada; comparar Anexo C v1.01 vs Anexo VII v1.03.00. | `shared/catalogos/nfse-*.json` |
| P1 | DANFSe sem evidência de aderência NT 008 v1.02 | PDF auxiliar não conforme | Revisar `danfse-renderer.ts` contra NT 008 v1.02; testes visuais e de conteúdo. | `electron/main/nfse/infrastructure/danfse-renderer.ts` |
| P2 | Manifestação do adquirente NT 010 ausente | Incapacidade de cobrir evento do adquirente | Levantar escopo NFS-e Via/manifestação; se aplicável, implementar eventos Anexo II/NT 010 com gateway real. | ausência de handlers dedicados |
| P2 | Anexo VIII pode ser usado indevidamente como regra | Bloqueio indevido de emissões válidas | Se implementar sugestão, marcar como “não normativo” e nunca bloquear; logar apenas aviso. | Portal RTC aviso explícito |
| P2 | Observabilidade de versão no XML/snapshot insuficiente | Dificulta auditoria e troubleshooting | Persistir `leiaute/nt/anexoVI/anexoVII/xsdHash/ambiente/urlBase` no snapshot e no evento de auditoria. | `emission-service.ts` usa NFSE_VERSIONS parcialmente |

## 6. Recomendações de execução (curto prazo)

1. **Congelar matriz de versões por ambiente** (Produção e Produção Restrita) com fonte, data de consulta e hash dos pacotes XSD/anexos.
2. **Implementar validador XSD** no pipeline de pré-assinatura; bloquear emissão em falha.
3. **Expandir IBSCBS** do mínimo (3 campos) para o modelo exigido pelo Anexo VI/I vigente, com testes por CST/cenário.
4. **Separar “sugestão” de “regra”**: Anexo VIII apenas advisory.
5. **Revisar DANFSe** conforme NT 008 v1.02 e eventos conforme Anexo II/NT 010 quando aplicável.

## 7. Fontes

Fontes oficiais (consultadas em 2026-12-03):

- RTC: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc
- Documentação técnica: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica
- Documentação Atual (Produção): https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual
- Produção Restrita (Homologação/testes): https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita

Artefatos citados na RTC (URLs conforme página):

- NT 009 v1.02: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/nt-009-se-cgnfse-v1-02.pdf
- Anexo VI v1.04.02: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/anexovi-leiautesrn_rtc_ibscbs-v1-04-02-nt009.xlsx
- Anexo VII v1.03.00: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/anexovii-indop_ibscbs_v1-03-00-nt009.xlsx
- Anexo VIII v1.02.00: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/anexo_viii-tabela-correlacao-v01-02-00-20261026.xlsx
- NT 010 v1.00: https://www.gov.br/nfse/pt-br/nfs-e-via/documentacao-tecnica/notas-tecnicas/nt-010-se-cgnfse-leiaute-nfse-via-v-1.00.pdf
- NT 008 v1.02: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/nt-008-se-cgnfse-danfse-20260714-v1-02.pdf
- NT 004: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/nt-004-se-cgnfse-novo-layout-rtc-v2-00-20251210.pdf
- NT 005: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/nt-005-se-cgnfse-novo-layout-rtc.pdf

Fontes locais inspecionadas:

- `electron/main/nfse/infrastructure/dps-builder.ts`
- `electron/main/nfse/domain/emitir-schema.ts`
- `electron/main/nfse/domain/fiscal-values-policy.ts`
- `electron/main/nfse/application/emission-service.ts`
- `shared/nfse-catalogo.ts`
- `shared/nfse-tributos.ts`
- `shared/nfse-emissao.ts`
- `shared/catalogos/nfse-cst.json`
- `shared/catalogos/nfse-cclasstrib.json`
- `shared/catalogos/nfse-cindop.json`
- `src/lib/nfse-xml-import.ts`
- `docs/relatorio-auditoria-nfse-2026-12-02.md`

## 8. Limitações desta análise

- Não foi possível extrair texto de PDFs/XLSX via `webfetch` (tipo binário não suportado). A análise usa metadados/descrições das páginas oficiais e evidência do código local.
- A página RTC e as páginas de Produção/Produção Restrita apresentam trilhas de versão parcialmente distintas (ex.: NT 009 v1.02 no RTC; quadro de Produção Restrita referencia NT 009 v1.01). Antes de implementação, confirmar a matriz “ambiente x artefato x versão” no pacote oficial vigente.
- “Vigente em produção hoje” foi inferido a partir das páginas de Documentação Atual e do texto da NT 004; a confirmação definitiva deve considerar o comportamento do SEFIN/ADN e o XSD aceito no endpoint de produção na data da emissão.
