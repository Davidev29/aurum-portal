# Relatório Técnico Consolidado — NFS-e Nacional (Aptidão para Emissão em Produção)

> **Documento histórico.** Estudo datado de 3 de dezembro de 2026. A emissão de NFS-e foi
> descontinuada e removida do código ([ADR 0019](../../adr/0019-nfse-somente-coleta.md)); hoje o
> módulo NFS-e faz somente coleta de documentos do ADN Contribuintes. Este texto não descreve o
> escopo atual; consulte [Módulo NFS-e](../../../knowledge/nfse.md) para o presente.

- **Data:** 2026-12-03
- **Repositório:** `C:\Users\david\OneDrive\Documentos\MULTI-GOV`
- **Escopo:** estudo multiagente da documentação técnica oficial do Portal Nacional NFS-e (`gov.br/nfse`) e comparação com o módulo emissor NFS-e do sistema.
- **Base oficial solicitada:** https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica
- **Veredito consolidado:** **NÃO APTO PARA EMISSÃO EM PRODUÇÃO**. O sistema possui base técnica relevante (schema Zod, builder DPS, assinatura XMLDSig real, mTLS injetável, idempotência, mandato/lease, catálogos locais, fail-closed parcial), mas ainda não apresenta evidência de conformidade ponta a ponta com os artefatos oficiais vigentes (XSD/Anexo I/NT 009/RTC/APIs) nem prova de emissão real aceita em Produção Restrita.

## 1. Método e cobertura multiagente

Foram direcionados **6 subagentes especialistas** para os sublinks técnicos da página de documentação, com relatórios consolidados em `docs/estudos/nfse/`. O 7º sublink (logos) foi avaliado como baixa relevância para conformidade de emissão.

| Sublink oficial | Relatório | Situação |
|---|---|---|
| Atualizações e Implantações | `01-atualizacoes-e-implantacoes.md` | Concluído |
| Documentação Atual (Produção) | `02-documentacao-atual-producao.md` | Concluído |
| Documentação Técnica (Homologação/testes) | `03-producao-restrita.md` | Concluído |
| APIs - Prod. Restrita e Produção | `04-apis-prod-restrita-producao.md` | Concluído |
| RTC | `05-rtc-reforma-tributaria.md` | Concluído |
| Leiaute e esquemas antigos | `06-leiautes-esquemas-antigos.md` | Concluído |
| Logos da NFS-e | (este consolidado) | Baixa relevância para emissão; identidade visual, sem regra de XML/API/fiscal. |

**Limitações declaradas pelos subagentes:** PDFs/XLSX/ZIP do portal não foram extraídos binariamente; metadados foram capturados por URL/nome/data da página. Swagger interativo retornou restrição/403 em parte da coleta; rotas detalhadas devem ser reconfirmadas no Swagger oficial antes de codificação final. Não houve emissão real contra SEFIN/ADN nesta execução.

## 2. Inventário da documentação oficial encontrada

### 2.1 Hub técnico
Fonte: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica (capturada 2026-12-03).

Sublinks: Atualizações e Implantações; Documentação Atual (Produção); Documentação Técnica (Homologação/testes); APIs - Prod. Restrita e Produção; RTC; Leiaute e esquemas antigos; Logos da NFS-e.

### 2.2 Documentação Atual (Produção)
Fonte: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual (atualizada 25/11/2026 na página).

| Categoria | Artefato | Versão/data | Impacto emissão |
|---|---|---|---|
| Guia | Emissor Público Nacional Web | v1.3 20261031 | Referência funcional |
| Guia | Painel Administrativo Municipal | v1.2 20251001 | Parametrização municipal |
| Manual | Contribuintes Emissor Público API | v1.0 20250317 | Crítico integração |
| Manual | Contribuintes APIs ADN | v1.1 20261103 | Alto |
| Manual | Emissão por Decisão Adm/Judicial | v1.0 20260126 | Condicional |
| Manual | Municípios ADN | v2.0 20251125 | Médio |
| Manual | Municípios CNC | v1.0 20250325 | Médio |
| Manual | Municípios Emissor Público | v1.0 20250317 | Baixo para emissor privado |
| XSD | NFSe-ESQUEMAS_XSD-v1.01 | 20260209 | **Obrigatório** |
| Anexo A | Município IBGE/Países ISO2 | v1.00 20251210 | **Obrigatório** |
| Anexo B | NBS2/Lista Serviço Nacional | v1.01 20260122 | **Obrigatório** |
| Anexo C | IndOp IBSCBS | v1.01 | **Obrigatório** |
| Anexo I | SEFIN_ADN DPS_NFSe | v1.01 20260209 | **Obrigatório** |
| Anexo II | SEFIN_ADN PEDREGEVT_EVT | v1.01 20260122 | **Obrigatório eventos** |
| Anexo III | CNC | v1.00 20251216 | Recomendado |
| Anexo IV | ADN | v1.00 20251216 | Recomendado |
| Anexo V | Painel Adm. Municipal | v1.00 20251216 | Recomendado |

### 2.3 Produção Restrita (Homologação/testes)
Fonte: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita (atualizada 25/11/2026).

Artefatos relevantes: Guia MAN Apuração v1.00 08abr2026; Guia Emissor Web v1.4 20261124; Guia Painel Municipal v1.4 20261123; Manual Municípios API ADN v2.1 20261123; Manual Municípios Emissor Público v1.2 20261123; NT 009 link; Anexo I prod restrita v1.01 20261124; Anexo II 20261020; Anexo B 20260122; Anexo C 20260122; **XSD Produção Restrita 20261124**.

**Observação crítica:** há artefatos de Produção Restrita mais novos que os da página Produção em alguns itens. O piloto deve validar contra o pacote de Produção Restrita vigente e a promoção para produção deve reconciliar versões por ambiente.

### 2.4 APIs - Prod. Restrita e Produção
Fonte: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao (atualizada 20/08/2026).

| Serviço | Produção Restrita | Produção |
|---|---|---|
| CNC | `https://adn.producaorestrita.nfse.gov.br/cnc/docs/index.html` | `https://adn.nfse.gov.br/cnc/docs/index.html` |
| CNC Município | `.../cnc/municipio/docs/index.html` | `.../cnc/municipio/docs/index.html` |
| CNC Consulta | `.../cnc/consulta/docs/index.html` | `.../cnc/consulta/docs/index.html` |
| ADN | `https://adn.producaorestrita.nfse.gov.br/docs/index.html` | `https://adn.nfse.gov.br/docs/index.html` |
| ADN Municípios | `.../municipios/docs/index.html` | `.../municipios/docs/index.html` |
| ADN Contribuintes | `.../contribuintes/docs/index.html` | `.../contribuintes/docs/index.html` |
| Parâmetros Municipais | `.../parametrizacao/docs/index.html` | `.../parametrizacao/docs/index.html` |
| DANFSe | `.../danfse/docs/index.html` | `.../danfse/docs/index.html` |
| SEFIN Nacional | `https://sefin.producaorestrita.nfse.gov.br/API/SefinNacional/docs/index` | `https://sefin.nfse.gov.br/SefinNacional/docs/index` |
| Painel Adm. Municipal | `https://www.producaorestrita.nfse.gov.br/PainelMunicipal/...` | `https://www.nfse.gov.br/PainelMunicipal/...` |

### 2.5 RTC (Reforma Tributária do Consumo)
Fonte: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc (atualizada 02/12/2026).

Artefatos relevantes: NT 009 v1.02 (23/10/2026), Anexo VI v1.04.02, Anexo VII IndOp v1.03.00, Anexo VIII correlação v1.02.00 (26/10/2026, **sem regra de negócio em produção/piloto**), NT 008 v1.02 (DANFSe), NT 010 v1.00 (NFS-e Via / Manifestação do Adquirente), NTs 001–007 históricas/supersedidas.

### 2.6 Atualizações e Implantações
Fonte: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/atualizacoes-e-implantacoes (consultada 2026-12-03).

Atualizações com impacto direto em emissão: CNPJ alfanumérico (10/08/2026 prod); DANFSe NT 008 e desativação API DANFSe ADN v1.0 (03/08/2026); regras E1577/E1549/E1554 (01/07/2026); E1000 e remapeamento de códigos (24/04/2026); ajustes 13/03/2026 (inclui 14.14, séries 80000–89999 para transcrição web, UTF-8, desligamento E1543/E1547/E1552/E0675); alterações de layout/regras em produção restrita 20/10, 25/11, 27/11/2026 (`verCalcIBSCBS`, `vAjusteBC`, reposicionamento CST/cClassTrib, novos fatos geradores, comércio exterior/destinatário, vigências cIndOp/CBS).

### 2.7 Leiautes e esquemas antigos
Fonte: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/leiaute-e-esquemas-antigos.

Acervo legado **julho/2022 a 28/09/2025** (pacote V1.00.02/XSD v1.00 produção). **Não usar para implementação atual.** Risco principal é confusão documental, não uso ativo no código atual.

## 3. Mapa do sistema atual (o que temos)

| Área | Estado atual observado | Evidência (código) | Avaliação |
|---|---|---|---|
| Contrato de entrada | Schema Zod forte para emissão/prévia/reemissão/cancelamento; competência `AAAA-MM`; leiaute `1.01`; tomador identificado/não identificado/exterior; IBSCBS com CST/cClassTrib/cIndOp. | `electron/main/nfse/domain/emitir-schema.ts` | **Bom alicerce**; ainda incompleto frente ao leiaute oficial completo. |
| Builder DPS | Gera XML DPS com `infDPS`, prest, toma, serv, valores, IBSCBS, obra, obs; versões congeladas em `NFSE_VERSIONS`. | `electron/main/nfse/infrastructure/dps-builder.ts` | **Parcial**; estrutura simplificada, não comprovada contra XSD. |
| Validação estrutural | `validateDpsXmlStructure` verifica tags mínimas por string. | `dps-builder.ts` | **Insuficiente** para produção; não substitui XSD. |
| Validação fiscal | Regras de ISS 2–5%, vBC, vISS, base IBS/CBS, obra 07.x, CST/cClassTrib/cIndOp, restrições Simples/MEI/imunidade. | `domain/fiscal-values-policy.ts`, `shared/nfse-tributos.ts` | **Bom núcleo**; falta cobertura RTC completa e regras condicionais. |
| Assinatura | XMLDSig enveloped real com PFX/cofre, auto-verificação, fail-closed em produção sem signer; simulada explícita em homologação sem signer. | `infrastructure/xml-dsig.ts`, `infrastructure/vault-signer.ts` | **Boa base técnica**; falta prova de aceite SEFIN real. |
| Transporte SEFIN | `SefinNacionalAdapter` com ambientes prod/restrita, mTLS injetável, simulado explícito sem fetch, fail-closed prod, timeout, idempotency header. | `infrastructure/sefin-adapter.ts`, `mtls-transport.ts` | **Boa base**; contrato de rotas/payloads precisa reconfirmação Swagger. |
| Fluxo de emissão | Job antes do envio, idempotência, consulta DPS pré-envio, sequência/NSU, mandato, lease de certificado, armazenamento canônico fail-closed, auditoria. | `application/emission-service.ts`, repos `nfse-jobs/sequences/leases/notes` | **Bom desenho**; falta prova end-to-end em PR. |
| Rejeição/reprocesso | Erro normalizado persistido com draft; handlers de rejeições. | `emission-service.ts`, `handlers.ts`, `shared/nfse-emissao.ts` | **Bom**. |
| Catálogos | CST, cClassTrib, cIndOp, NBS, cTribNac, LC116, municípios, países, manifest. | `shared/catalogos/*`, `shared/nfse-catalogo.ts` | **Bom ponto de partida**; governança de vigência/hash/fonte por ambiente precisa endurecer. |
| IPC | Maioria dos handlers com Zod; fail-closed de módulo/cofre; auditoria. | `electron/main/nfse/handlers.ts` | **Melhorou**; ainda há gaps de contrato/ambiente/certificado em auxiliares. |
| Parametrização municipal | Sem cliente dedicado à API de parametrização. | ausência em `electron/main/nfse` | **Lacuna alta**. |
| Eventos oficiais | Cancelar/registrarEvento/consultarDps existem, mas contrato/payload/ambiente/certificado têm gaps. | `sefin-adapter.ts`, `handlers.ts`, `emission-service.ts` | **Parcial/risco alto**. |
| DANFSe | Renderizador PDF local. | `infrastructure/danfse-renderer.ts` | **Parcial**; não comprovado NT 008; sem integração API DANFSe oficial. |

## 4. Comparativo consolidado — o que temos de acerto vs. o que precisa melhorar

### 4.1 Acertos (manter e fortalecer)

| Acerto | Por que importa | Evidência |
|---|---|---|
| Separação de ambientes SEFIN prod/restrita e bloqueio de produção por flags | Evita disparo acidental em produção sem readiness. | `sefin-adapter.ts:7-16`; `emission-service.ts:139-148`; `shared/settings.ts`. |
| Fail-closed em produção sem transporte mTLS real | Impede emissão "fake" em produção. | `sefin-adapter.ts:135-144`. |
| Assinatura XMLDSig enveloped com auto-verificação | Boa base criptográfica; detecta assinatura inválida antes de persistir/enviar. | `xml-dsig.ts`; `vault-signer.ts:90-92`. |
| Idempotência por job + consulta pré-DPS | Reduz risco de duplicidade em retry/crash. | `emission-service.ts:221-376`. |
| Mandato + lease de certificado antes de consumir número | Endurece governança e uso de certificado. | `emission-service.ts:214-238`; repos `nfse-authorizations`, `nfse-leases`. |
| Validação fiscal com base IBS/CBS separada de ISS | Alinha com regra de ouro LC 214/2025 no núcleo de cálculo. | `fiscal-values-policy.ts:101-108`; `nfse-tributos.ts`. |
| Catálogos locais para NBS/CST/cClassTrib/cIndOp/cTribNac/municípios | Melhora UX e validação prévia. | `shared/catalogos/*`, `shared/nfse-catalogo.ts`. |
| Persistência de rejeição com draft | Permite correção e reprocesso operacional. | `emission-service.ts:377-413`; `handlers.ts:386-406`. |
| Armazenamento canônico fail-closed | Evita nota "autorizada sem prova" local. | `emission-service.ts:460-493`. |

### 4.2 Precisa melhorar (gaps que impedem ou fragilizam produção)

| Tema | Estado atual | Exigência/risco oficial | Gap | Prioridade |
|---|---|---|---|---|
| Validação XSD oficial | Checagem estrutural por `includes`. | XSD oficial é validador final; produção restrita publica pacote 20261124; produção publica 20260209. | Sem validação XSD real por ambiente/versão. | **P0** |
| Aderência completa ao DPS/Anexo I/VI | XML simplificado; IBSCBS com 3 campos. | Anexo I/VI/NT 009 exigem layout detalhado e regras condicionais. | Builder não comprovado contra XSD; IBSCBS incompleto. | **P0** |
| Prova de interoperabilidade em Produção Restrita | Sem evidência de emissão aceita com protocolo/chave real. | Piloto em PR é pré-requisito prático antes de produção. | Falta execução end-to-end real. | **P0** |
| Contrato de rotas/payloads SEFIN/ADN | Rotas implementadas, mas algumas não confirmadas no Swagger; eventos enviados como JSON. | Swagger/manuais oficiais definem contrato; eventos são DF-e XML assinados. | Risco de incompatibilidade total em ambiente real. | **P0** |
| Parametrização municipal | Não consumida. | API de parametrização oficial existe; alíquota/benefício/retenção/regime variam por município. | Cálculo/regra municipal pode divergir. | **P0/P1** |
| Eventos fiscais (Anexo II) | Cancelar/registrar/reemitir parciais; handlers auxiliares com `certificateId: null` e gateway homologado fixo. | Ciclo pós-emissão depende de eventos oficiais aceitos. | Cobertura e contrato incompletos. | **P0/P1** |
| IBSCBS efetivo/RTC completo | Calcula base IBS/CBS, mas não serializa grupos/valores completos; falta `pAliqEfet*`, `vAjusteBC`, `verCalcIBSCBS` conforme atualizações. | NT 009/atualizações 2026 indicam evolução do layout/regras. | Risco de rejeição e cálculo incompleto. | **P0** |
| CNPJ alfanumérico ponta a ponta | Validação por formato com ressalva; normalizações por dígitos em pontos críticos. | Produção tem evolução para CNPJ alfanumérico. | Pode corromper/invalidar dados. | **P0** |
| DANFSe NT 008 / API oficial | PDF local simples. | NT 008 define layout DANFSe; API DANFSe ADN v1.0 foi desativada. | Documento auxiliar pode não ser conforme. | **P1** |
| Status/telemetria operacional | `nfse:status` retorna ambiente `homologacao` e `simulado: true` fixo. | Operação precisa distinguir simulado, homologação real e produção. | Pode enganar suporte/operador. | **P1** |
| Governança de versões de catálogo/layout | Manifesto existe, mas sem rotina completa de vigência por ambiente e hash real do pacote XSD. | Documentação e XSD mudam; PR pode estar à frente da produção. | Risco de drift silencioso. | **P1** |
| Cobertura de testes de conformidade | Existem testes unitários, mas não suíte XSD/golden/contrato portal. | Domínio fiscal exige regressão por layout e regra. | Regressão fiscal provável. | **P1** |

## 5. Gaps críticos (bloqueadores de go-live)

1. **Validar DPS contra XSD oficial por ambiente** (produção restrita e produção), com hash real do pacote e falha bloqueante antes de assinar/enviar.
2. **Adequar builder DPS ao Anexo I/VI vigente**: comprovar estrutura, nomes, cardinalidade, tipos, grupos IBSCBS, eventos e regras condicionais por XSD/NT.
3. **Executar piloto real em Produção Restrita** com certificado ICP-Brasil válido: emissão autorizada, consulta, rejeição tratada, evento, idempotência/retry, XML/PDF canônicos.
4. **Corrigir contrato de integração**: confirmar endpoints/payloads no Swagger oficial; implementar eventos como Pedido de Registro de Evento XML assinado quando exigido.
5. **Integrar Parametrização Municipal** para alíquota/regras/retenções/benefícios por município/competência com fonte rastreável.
6. **Eliminar hardcodes enganosos**: `nfse:status` simulado fixo; handlers auxiliares com `certificateId: null`/ambiente fixo.

## 6. Plano de ação priorizado

### P0 — Bloqueadores (antes de qualquer piloto real com efeito fiscal)

| Ação | Entrega | Critério de aceite |
|---|---|---|
| Congelar matriz de versões por ambiente | Manifesto com ambiente, artefato, versão, data, URL, SHA-256, status. | Toda emissão registra versão usada; CI acusa drift. |
| Validador XSD real | Validação XSD no pipeline pré-assinatura/envio. | XML inválido é bloqueado localmente com erro acionável. |
| Reconciliação DPS x Anexo I/VI/NT 009 | Builder/schema/validador alinhados ao leiaute vigente. | XML passa XSD e é aceito em PR. |
| Revisar contrato SEFIN/ADN | Cliente API baseado em Swagger oficial versionado. | Rotas/payloads confirmados por teste em PR. |
| Eventos XML assinados | Cancelamento/substituição/manifestação conforme Anexo II. | Eventos aceitos em PR; estados conciliados. |
| Corrigir status/ambiente/certificado | `nfse:status` real; handlers auxiliares resolvem cert/ambiente. | Sem "simulado" fixo; operações reais usam mTLS quando habilitado. |

### P1 — Conformidade operacional

| Ação | Entrega | Critério de aceite |
|---|---|---|
| Parametrização Municipal | Cliente + cache + auditoria da fonte. | Alíquota/retenção exibem fonte e data. |
| DANFSe NT 008 | PDF/API conforme decisão de conformidade. | Documento rotulado corretamente e aderente à NT 008. |
| Catálogos com governança | Rotina de atualização versionada e testes. | Anexo A/B/C/VII atualizados com rastreabilidade. |
| Suíte de conformidade | Golden XML, XSD, idempotência, eventos, rejeição, CNPJ alfanumérico. | CI bloqueia regressão fiscal. |
| Observabilidade fiscal | Snapshot/auditoria com versão, ambiente, endpoint, hashes, protocolo. | Diagnóstico sem expor segredo/PII. |

### P2 — Robustez e escopo ampliado

| Ação | Entrega | Critério de aceite |
|---|---|---|
| ADN Contribuintes/NSU | Sync de tomadas por distribuição NSU. | Tomadas conciliadas sem depender de endpoint não confirmado. |
| CNC para onboarding | Consulta/validação cadastral opcional. | Cadastro enriquecido com fonte oficial. |
| Decisão Adm/Judicial e NT 010 | Suporte explícito ou bloqueio claro na UI. | Sem comportamento ambíguo. |
| Manifesto de transição de layout | Playbook 1.01 -> próximo leiaute. | Atualização de layout sem patch ad-hoc. |

## 7. Critérios de go/no-go para produção

### GO (somente se todos atendidos)

- [ ] DPS válida no XSD oficial vigente do ambiente alvo (PR e Produção, conforme aplicável).
- [ ] Emissão real em Produção Restrita com mTLS + XMLDSig ICP-Brasil + protocolo/chave reais.
- [ ] Reenvio idempotente não duplica DPS/número/nota.
- [ ] Cancelamento/substituição/eventos testados e conciliados por chave.
- [ ] Alíquota/regras municipais com fonte rastreável (Parametrização/Painel).
- [ ] `nfse:status` e UI distinguem claramente Simulado / Homologação real / Produção.
- [ ] Sem `z.any()`/hardcodes críticos em canais fiscais; sem `simulado: true` fixo.
- [ ] Catálogos e XSD com manifesto, hash e vigência.
- [ ] Trilha de auditoria bloqueante e verificável (ADR 0017).

### NO-GO (estado atual)

- [x] Falta validação XSD oficial no pipeline.
- [x] Falta prova de emissão aceita em Produção Restrita.
- [x] Contratos de API/eventos não totalmente confirmados contra Swagger/Anexo II.
- [x] IBSCBS/DPS não comprovados como completos para o leiaute vigente.
- [x] Parametrização municipal não integrada.
- [x] Status operacional pode ser enganoso (simulado fixo/hardcodes).

## 8. Conclusão executiva

O MULTI-GOV **não está pronto para emissão em produção** hoje, mas também **não está no estágio inicial**: já existem fundações importantes de segurança, idempotência, assinatura, mTLS e modelagem fiscal. O caminho para produção é objetivo: **conformidade contratual (XSD/Swagger/Anexos) + prova real em Produção Restrita + governança de versões e eventos**. Sem essas três evidências, qualquer liberação para produção seria risco fiscal e operacional.

## 9. Fontes

### Oficiais (consultadas em 2026-12-03)
- Hub documentação técnica: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica
- Atualizações e implantações: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/atualizacoes-e-implantacoes
- Documentação atual (Produção): https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual
- Produção restrita (Homologação/testes): https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita
- APIs Prod. Restrita e Produção: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao
- RTC: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc
- Leiaute e esquemas antigos: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/leiaute-e-esquemas-antigos
- Logos da NFS-e: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/logos-da-nfs-e

### Relatórios locais gerados nesta execução
- `docs/estudos/nfse/01-atualizacoes-e-implantacoes.md`
- `docs/estudos/nfse/02-documentacao-atual-producao.md`
- `docs/estudos/nfse/03-producao-restrita.md`
- `docs/estudos/nfse/04-apis-prod-restrita-producao.md`
- `docs/estudos/nfse/05-rtc-reforma-tributaria.md`
- `docs/estudos/nfse/06-leiautes-esquemas-antigos.md`

### Código-fonte inspecionado
- `electron/main/nfse/application/emission-service.ts`
- `electron/main/nfse/domain/emitir-schema.ts`
- `electron/main/nfse/domain/fiscal-values-policy.ts`
- `electron/main/nfse/domain/validation-policy.ts`
- `electron/main/nfse/infrastructure/dps-builder.ts`
- `electron/main/nfse/infrastructure/sefin-adapter.ts`
- `electron/main/nfse/infrastructure/vault-signer.ts`
- `electron/main/nfse/infrastructure/xml-dsig.ts`
- `electron/main/nfse/infrastructure/danfse-renderer.ts`
- `electron/main/nfse/handlers.ts`
- `shared/nfse-emissao.ts`
- `shared/nfse-tributos.ts`
- `shared/nfse-catalogo.ts`
- `shared/catalogos/*`
- `docs/relatorio-auditoria-nfse-2026-12-02.md`
- `docs/adr/0011-0018-*nfse*`
