# F0a — Matriz de versões e artefatos por ambiente (NFS-e Nacional)

> **Documento histórico.** Estudo datado de 3 de dezembro de 2026. A emissão de NFS-e foi
> descontinuada e removida do código ([ADR 0019](../../adr/0019-nfse-somente-coleta.md)); hoje o
> módulo NFS-e faz somente coleta de documentos do ADN Contribuintes. Este texto não descreve o
> escopo atual; consulte [Módulo NFS-e](../../../knowledge/nfse.md) para o presente.

- **Data:** 2026-12-03
- **Status:** Rascunho de controle F0a (documentação). **Não substitui confirmação no Swagger/XSD/NT oficial.**
- **Escopo:** congelar referências de versão/artefato para Produção e Produção Restrita, com hash, vigência e responsável.
- **Fontes base (repo):** `docs/estudos/nfse/01-atualizacoes-e-implantacoes.md`, `02-documentacao-atual-producao.md`, `03-producao-restrita.md`, `04-apis-prod-restrita-producao.md`, `05-rtc-reforma-tributaria.md`, `06-leiautes-esquemas-antigos.md`, `07-relatorio-tecnico-consolidado.md`, `08-plano-aptidao-producao.md`, `shared/catalogos/catalog-manifest.json`, `electron/main/nfse/infrastructure/dps-builder.ts`.
- **Fontes oficiais (portal):** https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica, https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual, https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita, https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao, https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc.

## Regras de uso

| Regra | Detalhe |
|---|---|
| Confirmar antes de codar | Todo artefato com status `PENDENTE CONFIRMAÇÃO` deve ser validado no Swagger/XSD/NT/anexo oficial antes de implementação ou go-live. |
| Hash obrigatório | SHA-256 deve ser calculado sobre o arquivo baixado/espelhado (ZIP/PDF/XLSX/JSON). Placeholder interno **não** vale como evidência oficial. |
| Ambiente alvo | Usar o pacote do **ambiente alvo** (Produção ou Produção Restrita). Não assumir equivalência entre ambientes. |
| Snapshot de emissão | Toda emissão deve congelar versão, hash, ambiente, fonte e data de captura no snapshot/auditoria. |

## Matriz principal

| Ambiente | Família | Artefato | Versão | Data (nome/página) | URL oficial | SHA-256 | Vigência / status | Responsável | Data confirmação |
|---|---|---|---|---|---|---|---|---|---|
| Produção | XSD | Pacote NFSe Esquemas XSD | v1.01-20260209 | 09/02/2026 (nome) | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/esquemas-xsd-v1.01-20260209.zip | PENDENTE CONFIRMAÇÃO (calcular sobre ZIP oficial) | Vigente para produção conforme página “Documentação Atual”; **confirmar vigência efetiva no endpoint SEFIN** | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |
| Produção Restrita | XSD | Pacote Esquemas XSD Produção Restrita | 20261124 (nome arquivo) | 24/11/2026 (nome) | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/esquemas-xsd-producao-restrita-20261124.zip | `1ca83c1a7929f6d5684c9a17700fe3d3a375e4ea12b7ccb832bfc369768902c0` | BAIXADO+HASH 2026-12-03 (`artefatos-oficiais/2026-12-03/`); confirmar vigência/uso no PR | Agente (F0a) | 2026-12-03 |
| Produção | Layout | Anexo I - SEFIN/ADN DPS/NFSe | v1.01-20260209 | 09/02/2026 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/anexo-i-sefin_adn-dps_nfse-snnfse-v1-01-20260209.xlsx | PENDENTE CONFIRMAÇÃO | Layout canônico DPS/NFSe produção; **confirmar no XSD/anexo baixado** | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |
| Produção Restrita | Layout | Anexo I - SEFIN/ADN DPS/NFSe Prod. Restrita | v1.01-20261124 | 24/11/2026 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/anexo_i-sefin_adn-dps_nfse-snnfse_prodrest-v1-01-20261124.xlsx | `cf4d1d36daae5600060db2b36d9a84a703aa209cb099a0abbd7d3793c3e7e928` | BAIXADO+HASH 2026-12-03; confirmar diferenças vs produção | Agente (F0a) | 2026-12-03 |
| Produção | Eventos | Anexo II - SEFIN/ADN PEDREGEVT/EVT | v1.01-20260122 | 22/01/2026 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/anexo-ii-sefin_adn-pedregevt_evt-snnfse-v1-01-20260122.xlsx | PENDENTE CONFIRMAÇÃO | Layout de eventos; confirmar tipos/seq/campos antes de implementar | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |
| Produção Restrita | Eventos | Anexo II - SEFIN/ADN PEDREGEVT/EVT Prod. Restrita | v1.01-20261020 | 20/10/2026 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/anexo_ii-sefin_adn-pedregevt_evt-snnfse_prodrest-v1-01-20261020.xlsx | `6e0660d18def5dc674923f0e2f3731ada5bdbfac966f1dc615c090104d28688d` | BAIXADO+HASH 2026-12-03; confirmar diferenças vs produção | Agente (F0a) | 2026-12-03 |
| Produção | Domínio | Anexo A - Municípios IBGE / Países ISO2 | v1.00-20251210 | 10/12/2025 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/anexo-a-municipio-ibge-paises-iso2-snnfse-v1.00-20251210.xlsx | PENDENTE CONFIRMAÇÃO | Domínio cMun/ISO2; usar versão atual do anexo, não confundir com layout legado | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |
| Produção | Domínio | Anexo B - NBS2 / Lista Serviço Nacional | v1.01-20260122 | 22/01/2026 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/anexo-b-nbs2-lista-servico-nacional-snnfse-v1.01-20260122.xlsx | PENDENTE CONFIRMAÇÃO | Domínio NBS/cTribNac/correlação; validar completude | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |
| Produção Restrita | Domínio | Anexo B - NBS2 / Lista Serviço Nacional Prod. Restrita | v1.01-20260122 | 22/01/2026 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/anexo_b-nbs2-lista_servico_nacional-snnfse-prodrest-v1-01-20260122.xlsx | `1c07fd27ea447adca6c55efef3bb1de1efd97dfe4bac019389844dad9d86fd35` | BAIXADO+HASH 2026-12-03; confirmar conteúdo idêntico à produção | Agente (F0a) | 2026-12-03 |
| Produção | Domínio | Anexo C - IndOp IBSCBS | v1.01 | PENDENTE CONFIRMAÇÃO (nome sem data completa na página) | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/anexo-c-indop-ibscbs-snnfse-v1.01.xlsx | PENDENTE CONFIRMAÇÃO | Referência produção; conciliar com Anexo VII RTC | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |
| Produção Restrita | Domínio | Anexo C - IndOp IBSCBS Prod. Restrita | v1.01-20260122 | 22/01/2026 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/anexo_c-indop_ibscbs-snnfse-prodrest-v1-01-20260122.xlsx | `f13b08dc802e82c3c43d591d06575922095595a17c94e61bc4a37c41633a744b` | BAIXADO+HASH 2026-12-03; confirmar equivalência RTC/produção | Agente (F0a) | 2026-12-03 |
| Produção / RTC | RTC | NT 009 SE/CGNFS-e | v1.02 | 23/10/2026 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/nt-009-se-cgnfse-v1-02.pdf | PENDENTE CONFIRMAÇÃO | Adequações layout RTC/IBSCBS; confirmar vigência por ambiente | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |
| Produção Restrita / RTC | RTC | NT 009 SE/CGNFS-e (referenciada PR) | v1.01 | 08/04/2026? PENDENTE CONFIRMAÇÃO | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/nota-tecnica-009-se-cgnfs-e-v-1-01.pdf | `cc86c9402e317e84eb3a9f48bbd5e0b8e3dcd84f2645700190c84d45bf1ea58e` | BAIXADO+HASH 2026-12-03; confirmar se suplantada por v1.02 | Agente (F0a) | 2026-12-03 |
| Produção / RTC | RTC | Anexo VI - Leiautes RN RTC IBSCBS | v1.04.02 (NT 009 v1.02) | 02/10/2026? PENDENTE CONFIRMAÇÃO (nome indica v1.04.02; data exata confirmar) | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/anexovi-leiautesrn_rtc_ibscbs-v1-04-02-nt009.xlsx | PENDENTE CONFIRMAÇÃO | Regras/leiautes IBS/CBS; base para implementação | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |
| Produção / RTC | RTC | Anexo VII - IndOp IBSCBS | v1.03.00 (NT 009 v1.01) | PENDENTE CONFIRMAÇÃO | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/anexovii-indop_ibscbs_v1-03-00-nt009.xlsx | PENDENTE CONFIRMAÇÃO | Vigência cIndOp; observar atualização 27/11/2026 em PR (v1.03.00, vigência 01/11/2026) — confirmar artefato exato | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |
| Produção / RTC | RTC | Anexo VIII - Correlação Item Serviço/NBS/cClassTrib/cIndOp | v1.02.00 | 26/10/2026 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/anexo_viii-tabela-correlacao-v01-02-00-20261026.xlsx | PENDENTE CONFIRMAÇÃO | **Sem regra de negócio em produção/piloto** (aviso oficial). Usar apenas como sugestão | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |
| Produção / RTC | DANFSe | NT 008 SE/CGNFS-e - DANFSe | v1.02 | 14/07/2026 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/nt-008-se-cgnfse-danfse-20260714-v1-02.pdf | PENDENTE CONFIRMAÇÃO | Layout DANFSe; API DANFSe ADN v1.0 desativada 03/08/2026 (confirmar impacto) | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |
| Produção / RTC | Eventos | NT 010 SE/CGNFS-e - NFS-e Via / Manifestação Adquirente | v1.00 | PENDENTE CONFIRMAÇÃO | https://www.gov.br/nfse/pt-br/nfs-e-via/documentacao-tecnica/notas-tecnicas/nt-010-se-cgnfse-leiaute-nfse-via-v-1.00.pdf | PENDENTE CONFIRMAÇÃO | Fora do piloto inicial (D13); manter bloqueio explícito na UI se não suportado | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |
| Produção | APIs | SEFIN Nacional (Swagger docs) | PENDENTE CONFIRMAÇÃO | Página APIs atualizada 20/08/2026 | https://sefin.nfse.gov.br/SefinNacional/docs/index | N/A (documentação web) | Confirmar paths/métodos/schemas reais; capturar swagger.json se disponível | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |
| Produção Restrita | APIs | SEFIN Nacional (Swagger docs) | PENDENTE CONFIRMAÇÃO | Página APIs atualizada 20/08/2026 | https://sefin.producaorestrita.nfse.gov.br/API/SefinNacional/docs/index | N/A (documentação web) | Ambiente de homologação; confirmar contrato real e diferenças de path base | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |
| Produção | APIs | ADN Contribuintes (Swagger docs) | PENDENTE CONFIRMAÇÃO | Página APIs atualizada 20/08/2026 | https://adn.nfse.gov.br/contribuintes/docs/index.html | N/A | Confirmar NSU/eventos/DFe | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |
| Produção Restrita | APIs | ADN Contribuintes (Swagger docs) | PENDENTE CONFIRMAÇÃO | Página APIs atualizada 20/08/2026 | https://adn.producaorestrita.nfse.gov.br/contribuintes/docs/index.html | N/A | Homologação | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |
| Produção | APIs | Parâmetros Municipais (Swagger docs) | PENDENTE CONFIRMAÇÃO | Página APIs atualizada 20/08/2026 | https://adn.nfse.gov.br/parametrizacao/docs/index.html | N/A | Confirmar rotas de convênio/alíquota/regimes/retenções | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |
| Produção Restrita | APIs | Parâmetros Municipais (Swagger docs) | PENDENTE CONFIRMAÇÃO | Página APIs atualizada 20/08/2026 | https://adn.producaorestrita.nfse.gov.br/parametrizacao/docs/index.html | N/A | Homologação | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |
| Produção | APIs | DANFSe (Swagger docs) | PENDENTE CONFIRMAÇÃO | Página APIs atualizada 20/08/2026 | https://adn.nfse.gov.br/danfse/docs/index.html | N/A | Confirmar contrato oficial DANFSe; NT 008 | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |
| Produção Restrita | APIs | DANFSe (Swagger docs) | PENDENTE CONFIRMAÇÃO | Página APIs atualizada 20/08/2026 | https://adn.producaorestrita.nfse.gov.br/danfse/docs/index.html | N/A | Homologação | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |

| Produção Restrita | Manual | Guia utilização MAN (PR) | v1.00-08abr2026 | 08/04/2026 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/guia-utilizacao-do-man-v1-00-08abr2026.pdf | `36b091e4cff418330825ebd8eb9ee3d03bf623118b00c0b66ffb274af73c2626` | BAIXADO+HASH 2026-12-03 | Agente (F0a) | 2026-12-03 |
| Produção Restrita | Manual | Guia Emissor Público Nacional Web SNNFSe (PR) | v1.4-20261124 | 24/11/2026 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/prod-res-guia-emissor-publico-nacional-web-snnfse-ern-v1-4-20261124.pdf | `322e5c5c86163dd18fe565d9887dd4ef1a28b20ea2ac36db1b1b14ece60186ec` | BAIXADO+HASH 2026-12-03 | Agente (F0a) | 2026-12-03 |
| Produção Restrita | Manual | Manual Municípios APIs ADN SNNFSe (PR) | v2.1-20261123 | 23/11/2026 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/prod-res-manual-municipios-apis-adn-snnfse-v2-1-20261123.pdf | `34fd821da3c3ecdbfa9603ad3925863cffc7e8b92c42d1e670dd7c4c705fa718` | BAIXADO+HASH 2026-12-03; extrair contratos/endpoints | Agente (F0a) | 2026-12-03 |
| Produção Restrita | Manual | Manual Municípios Emissor Público API SNNFSe (PR) | v1.2-20261123 | 23/11/2026 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/prod-res-manual-municipios-emissor-publico-api-snnfse-v1-2-20261123.pdf | `79d2832343c5cffa6d178824e5029a115a04f4ba72753e310e4d36113700695e` | BAIXADO+HASH 2026-12-03 | Agente (F0a) | 2026-12-03 |

## Artefatos internos (repo) — estado atual

| Ambiente | Família | Artefato | Versão / valor | Data | Fonte (repo) | SHA-256 | Vigência / status | Responsável | Data confirmação |
|---|---|---|---|---|---|---|---|---|---|
| Código | Versões | `NFSE_VERSIONS` | leiaute 1.01; NT 009 v1.02; Anexo VI v1.04.02; Anexo VII v1.03.00; XSD v1.01-20260209 | 2026-12-03 (inspeção) | `electron/main/nfse/infrastructure/dps-builder.ts` | N/A | Hardcoded; revisar por ambiente/competência | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |
| Código | XSD hash | `NFSE_VERSIONS.xsdPackageHash` | `sha256:vendored-nfse-esquemas-xsd-v1-01` | 2026-12-03 | `electron/main/nfse/infrastructure/dps-builder.ts`, `shared/catalogos/catalog-manifest.json` | **PLACEHOLDER - NÃO OFICIAL** | Substituir por SHA-256 real do pacote oficial baixado | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |
| Código | Catálogos | `catalog-manifest.json` | Anexo A v1.00-20251210, Anexo B v1.01-20260122, Anexo C v1.01, vigenciaDesde 2026-01-05 | 2026-12-03 | `shared/catalogos/catalog-manifest.json` | PENDENTE CONFIRMAÇÃO (calcular por arquivo) | Manifesto interno sem hash por arquivo; aviso Anexo VIII não normativo | PENDENTE CONFIRMAÇÃO | PENDENTE CONFIRMAÇÃO |

## Lacunas encontradas

1. **Hash oficial ausente:** nenhum SHA-256 oficial foi calculado/registrado para ZIP/PDF/XLSX baixados do portal.
2. **Conflito de trilha de versão:** RTC aponta NT 009 v1.02/Anexo VII v1.03.00; produção restrita em alguns quadros referencia NT 009 v1.01 e pacotes com datas diferentes. Confirmar matriz ambiente x artefato x vigência.
3. **Placeholder de XSD no código:** `xsdPackageHash` é placeholder, não evidência de pacote vendorizado.
4. **Swagger não congelado:** não há espelho versionado de swagger.json/OpenAPI para SEFIN/ADN/Parametrização/DANFSe/CNC.
5. **Vigência operacional não modelada:** código não seleciona versão por ambiente/competência/fato gerador.

## Recomendações

- Criar pasta `docs/estudos/nfse/swagger/` e armazenar OpenAPI/Swagger capturado com data, URL, SHA-256 e ambiente.
- Criar script de verificação que baixa artefatos oficiais permitidos, calcula SHA-256 e compara com esta matriz.
- Tratar Anexo VIII como sugestão (não bloqueio), conforme aviso oficial.
- Antes de F2, exigir evidência de XSD validado e contrato de endpoint confirmado no Swagger oficial.
