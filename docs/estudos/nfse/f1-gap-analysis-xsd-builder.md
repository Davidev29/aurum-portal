# F1 — Gap Analysis: XSD / Builder / IBSCBS (Piloto Enxuto NFS-e Nacional)

> **Documento histórico.** Estudo datado de 3 de dezembro de 2026. A emissão de NFS-e foi
> descontinuada e removida do código ([ADR 0019](../../adr/0019-nfse-somente-coleta.md)); hoje o
> módulo NFS-e faz somente coleta de documentos do ADN Contribuintes. Este texto não descreve o
> escopo atual; consulte [Módulo NFS-e](../../../knowledge/nfse.md) para o presente.

- **Data:** 2026-12-03
- **Escopo:** análise técnica implementável para fechar gaps P0 de XSD, builder DPS e IBSCBS no piloto enxuto (SIGMA 53.795.990/0001-68, Fortaleza/2304400/CE, cenário inicial R$ 1,00, contabilidade, homologação primeiro).
- **Status:** **NÃO APTO / NÃO CONFORME COMPROVADO**. Este documento não afirma conformidade oficial com Anexo I/VI, NT 009 ou qualquer XSD do Portal Nacional.
- **Fontes locais:** `docs/estudos/nfse/07-relatorio-tecnico-consolidado.md`, `docs/estudos/nfse/08-plano-aptidao-producao.md`, código em `electron/main/nfse/**`, `shared/nfse-tributos.ts`, `shared/nfse-catalogo.ts`.
- **Fontes oficiais citadas por metadados (não extraídas binariamente nesta execução):** Portal Nacional NFS-e — Documentação Atual (Produção), Produção Restrita, RTC/NT 009/Anexo VI/VII, APIs. **CONFIRMAR NO XSD/NT** antes de codificar regra dependente de layout.

## 1. Resumo executivo

| Tema | Estado atual | Gap P0 | Bloqueio piloto |
|---|---|---|---|
| Validação XSD | `validateDpsXmlStructure` faz checagem por string/tags mínimas | Sem validação XSD real por ambiente/versão/hash | Sim |
| Builder DPS | XML simplificado com grupos principais | Aderência completa ao Anexo I/VI/NT 009 não comprovada | Sim |
| IBSCBS | Apenas CST/cClassTrib/cIndOp; base IBS/CBS calculada no domínio | Faltam grupos/valores RTC completos conforme cenário | Sim (cenário piloto) |
| Manifesto de versões | `NFSE_VERSIONS` hardcoded em `dps-builder.ts` | Sem manifesto por ambiente/artefato/hash/vigência/auditoria | Sim |
| CNPJ alfanumérico | Formato aceito em pontos; normalização remove não-dígitos em outros | Risco de corromper identificadores alfanuméricos | Sim |
| Golden cases | Testes unitários existem, sem suíte XSD/golden oficial | Sem evidência de aceitação XSD/PR | Sim |

## 2. Gaps por arquivo

### 2.1 `electron/main/nfse/infrastructure/dps-builder.ts`

| Achado | Evidência | Impacto | Ação | Status |
|---|---|---|---|---|
| Versões hardcoded no builder | `NFSE_VERSIONS` contém leiaute/NT/anexos/XSD/hash placeholder (`sha256:vendored-nfse-esquemas-xsd-v1-01`) | Drift silencioso; sem prova de pacote oficial | Migrar referência para manifesto por ambiente; manter compatibilidade de leitura | P0 |
| Validação estrutural não é XSD | `validateDpsXmlStructure` verifica tags com `xml.includes` e rejeita mock | XML pode passar localmente e falhar no SEFIN; falso positivo/negativo | Inserir validador XSD real pré-assinatura/envio; manter estrutural só como fast-fail opcional | P0 |
| Layout DPS simplificado | Builder monta `<prest>`, `<toma>`, `<serv>`, `<valores>`, `<IBSCBS>` com subconjunto de campos | Não comprovado contra Anexo I v1.01 | Mapear campo a campo DPS x Anexo I; gerar golden XMLs; validar com XSD real | P0 |
| IBSCBS incompleto | Grupo `<IBSCBS>` serializa apenas `CST`, `cClassTrib`, `cIndOp` | NT 009/Anexo VI podem exigir grupos/valores adicionais por cenário | Expandir modelo de domínio/builder conforme cenário piloto; campos desconhecidos = CONFIRMAR NO XSD/NT | P0 |
| `cLocEmi`/`cLocPrestacao` como string sanitizada | `String(...).replace(/\D/g, '')` | OK para IBGE numérico; revisar se algum campo futuro aceitar alfanumérico | Manter só para campos definidos como numéricos pelo XSD | P1 |
| Tomador identificado usa `CNPJCPF` único | Sem distinção explícita CPF/CNPJ no nome da tag além do valor | Pode divergir do leiaute oficial; CONFIRMAR NO XSD/NT | Validar nomenclatura/tag exata no XSD Anexo I | P0 |
| Endereço/tomador/obra sem cobertura completa | Campos opcionais/condicionais podem faltar | Rejeição SEFIN por cardinalidade/regra condicional | Matriz de obrigatoriedade por tipo de tomador/operação | P0 |
| Namespace/versão fixos | `xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01"` | Correto se confirmado; risco se ambiente exigir pacote diferente | CONFIRMAR NO XSD/NT namespace/atributos por schema | P0 |
| Sem canonicalização/ordem garantida por XSD | Serialização manual por template string | Ordem/estrutura pode divergir do schema | Validar com XSD; evitar reformatar após assinatura | P0 |
| Regra de obra 07.x parcial | Builder inclui obra quando passada; validação existe no domínio | Cobertura de campos obrigatórios da obra não comprovada | Criar matriz obra 07.xx x Anexo I | P1 |

### 2.2 `electron/main/nfse/domain/emitir-schema.ts`

| Achado | Evidência | Impacto | Ação | Status |
|---|---|---|---|---|
| Schema forte, mas subconjunto | Zod cobre campos principais; `leiauteSchema = z.enum(['1.01'])` | Campos oficiais ausentes não são capturados/validados | Expandir por fases após mapeamento Anexo I/VI; manter fail-closed | P0/P1 |
| `dhEmi` aceita string com tamanho mínimo | `z.string().min(20)` | Pode aceitar formato inválido para XSD | Validar ISO-8601 com timezone e regra do leiaute; CONFIRMAR NO XSD/NT formato exato | P1 |
| CNPJ/CPF tomador como `docSchema` genérico | `z.string().min(11).max(18)` | Não distingue CPF/CNPJ/alfanumérico com regra específica | Reusar `validateCpfCnpj(..., allowAlfanumericCnpj)` e normalização canônica | P0 |
| `servico.cLocPrestacao` opcional regex 7 dígitos | OK para IBGE | Confirmar obrigatoriedade condicional por operação/município | CONFIRMAR NO XSD/NT | P1 |
| `valores.pAliq` 2–5% | LC 116 geral | Casos especiais/isenção/retenção podem ter regra específica | Confirmar com parametrização municipal e XSD/regras | P1 |
| IBSCBS schema mínimo | `cst/cClassTrib/cIndOp` 3/6/6 dígitos | Não cobre campos RTC adicionais | Estender schema por cenário piloto; campos extras versionados | P0 |

### 2.3 `electron/main/nfse/domain/fiscal-values-policy.ts`

| Achado | Evidência | Impacto | Ação | Status |
|---|---|---|---|---|
| Base ISS e base IBS/CBS separadas | `vBC` ISS e `vBC_IbsCbs = sharedBaseIbsCbs(...)` | Bom alinhamento com regra de ouro | Preservar; adicionar testes golden | P0 |
| Cálculo IBS/CBS não serializa valores completos | Retorna `vBC_IbsCbs`, mas builder não emite valores IBS/CBS | Divergência entre cálculo interno e XML oficial | Mapear quais valores IBSCBS entram no DPS no cenário piloto; CONFIRMAR NO XSD/NT | P0 |
| `cIndOp` exige `servico === true` | Bloqueia operações não-serviço | Correto para NFS-e; precisa cobertura de catálogo vigente | Validar contra Anexo C/VII atualizados | P1 |
| Simples/MEI CST restrito a 000/200/410 | Regra local | Pode estar incompleta conforme NT 009/cenário | CONFIRMAR NO XSD/NT/NT 009 | P0 |
| Imunidade/isenta exige CST 410 | Regra local | NT 009 pode aceitar 400 em cenários específicos | CONFIRMAR NO XSD/NT | P1 |
| Sem validação de parametrização municipal | Não consulta API parametrização | Alíquota/retenção/benefício podem divergir do município | Integrar consulta parametrização antes de produção | P0/P1 |

### 2.4 `shared/nfse-tributos.ts`

| Achado | Evidência | Impacto | Ação | Status |
|---|---|---|---|---|
| Regra de ouro base IBS/CBS implementada | `baseIbsCbs = vServ - vDescIncond - deducao` | Base correta para regra geral | Manter e cobrir com golden cases | Manter |
| Retenções separadas da base | `calcRetencoes` sobre bruto; não altera base | Alinhado com regra informada | Confirmar incidências específicas por cenário/município | P1 |
| Sistemáticas Simples modeladas | 4 opções com `cstSugerido` e `destacaIbsCbs` | Bom para UX/prévia | Validar mapeamento exato para campos NT 009/Anexo VI | P0 |
| Sem cálculo completo de tributos IBS/CBS efetivos | Não calcula pAliqEfet/vIBS/vCBS/vTot tributos do layout completo | Incompleto para layout RTC completo | Implementar apenas campos exigidos pelo cenário piloto, com evidência | P0 |

### 2.5 `electron/main/nfse/application/emission-service.ts`

| Achado | Evidência | Impacto | Ação | Status |
|---|---|---|---|---|
| Pré-assinatura só chama `validateDpsXmlStructure` | `validateDpsXmlStructure(xml)` antes de assinar | Não há gate XSD | Adicionar `validateXmlAgainstXsd` após build e antes de assinar, fail-closed | P0 |
| `NFSE_VERSIONS` usado no snapshot/job | Snapshot grava leiaute/catalog/xsdPackageHash do builder | Se manifesto divergir, auditoria fica inconsistente | Centralizar em manifesto por ambiente | P1 |
| CNPJ/CPF normalizado por dígitos | `tomadorDoc.replace(/\D/g, '')`, `prest.cnpj` vem de `client.document.replace(/\D/g,'')` | **Risco CNPJ alfanumérico**: perde letras | Criar normalizador canônico que preserva A-Z/0-9 para CNPJ alfanumérico; dígitos só onde XSD exigir | P0 |
| Consulta DPS pré-envio e idempotência | Bom controle operacional | Não substitui validação de layout | Manter | Manter |
| Sem evidência de validação de pacote XSD por hash | Não verifica hash real do XSD | Pode validar contra pacote errado | Integrar manifesto + verificação de hash | P0 |
| Evento/substituição/cancelamento parciais | `reemitir` usa gateway homologação fixo e certificado nulo em pontos (conforme docs anteriores) | Fora do foco F1, mas afeta produção | Tratar em F3 | P1 |

### 2.6 Lacunas transversais (sem arquivo único)

| Lacuna | Impacto | Ação |
|---|---|---|
| Sem pacote XSD vendorizado/verificado | Impossível validar localmente contra oficial | Baixar pacote oficial por ambiente, calcular SHA-256, registrar no manifesto, armazenar em local controlado |
| Sem golden cases XML | Regressão fiscal/layout | Criar fixtures mínimas por cenário do piloto e casos de borda |
| Sem rotina de drift de catálogo/layout | Mudança oficial silenciosa | CI/check periódico comparando manifesto com fonte aprovada |
| Sem prova PR real | Não há aceite SEFIN | Executar F2 em Produção Restrita com evidências |

## 3. O que falta para Anexo I / Anexo VI / NT 009

> **CONFIRMAR NO XSD/NT**: os itens abaixo são backlog técnico derivado do que o código atual não cobre e do que os estudos 01-08 indicam. A lista final deve ser fechada contra os XSDs/Anexos/NTs oficiais vigentes do ambiente alvo.

### 3.1 Anexo I — DPS/NFSe (SEFIN_ADN)

| Item | Situação no código | Necessário para piloto | Confirmar |
|---|---|---:|---|
| Campos obrigatórios do `infDPS` completos | Parcial | Sim | CONFIRMAR NO XSD/NT cardinalidade/tipos |
| Identificação/tipo de tomador (CPF/CNPJ/NIF/não identificado) | Parcial | Sim | CONFIRMAR NO XSD/NT tags exatas |
| Endereço nacional/exterior completo | Parcial | Sim | CONFIRMAR NO XSD/NT |
| Serviço: cTribNac/cTribMun/NBS/xDesc/local prestação | Parcial | Sim | CONFIRMAR NO XSD/NT |
| Valores: vServ, descontos, dedução, vBC, pAliq, vISS, retenções conforme layout | Parcial | Sim | CONFIRMAR NO XSD/NT campos de retenção no DPS |
| Obra 07.xx | Parcial | Condicional | CONFIRMAR NO XSD/NT |
| Regime/tributação municipal e campos condicionais | Parcial | Sim | CONFIRMAR NO XSD/NT |
| Regras de formatação (decimais, datas, timezone, tamanho) | Parcial | Sim | CONFIRMAR NO XSD/NT |
| Assinatura e referência ao nó assinado | Parcial (XMLDSig existe) | Sim | CONFIRMAR NO XSD/NT URI/Id/canonicalização |

### 3.2 Anexo VI / NT 009 — IBS/CBS

| Item | Situação no código | Necessário para piloto | Confirmar |
|---|---|---:|---|
| CST/cClassTrib/cIndOp | Existe no schema/builder/catálogos | Sim | Confirmar vigência/compatibilidade no ambiente |
| Base IBS/CBS (regra de ouro) | Existe no domínio | Sim | Validar contra NT 009 vigente |
| Valores IBS/CBS por sistemática do Simples | Parcial (prévia/cálculo interno) | Sim, se cenário exigir destaque | CONFIRMAR NO XSD/NT grupos/nomes/tipos |
| `pAliqEfet*`, alíquotas efetivas | Não implementado | Condicional | CONFIRMAR NO XSD/NT |
| `vAjusteBC` / `verCalcIBSCBS` | Não implementado | Condicional | CONFIRMAR NO XSD/NT (atualizações 2026) |
| Diferenciação CBS/IBS no híbrido | Modelada em `nfse-tributos`, não serializada no DPS | Condicional | CONFIRMAR NO XSD/NT |
| Imunidade/isenção/exportação | Parcial | Condicional | CONFIRMAR NO XSD/NT CST/cClassTrib permitidos |
| Indicadores de operação/serviço | Parcial | Sim | Confirmar Anexo VII/C vigente |

## 4. Estratégia de validador XSD por ambiente

### 4.1 Princípios

- **Fail-closed:** sem validador real configurado, a validação retorna `ok:false` e o fluxo de produção não deve avançar.
- **Por ambiente:** `producao` e `homologacao` podem ter pacotes XSD distintos; o manifesto escolhe artefato/versão/hash esperado.
- **Antes de assinar:** validar XML gerado antes da assinatura; após assinatura, validar envelope assinado apenas se o XSD exigir/permitir (CONFIRMAR NO XSD/NT).
- **Sem dependência pesada no piloto:** scaffold com injeção de `realValidator`; implementação real pode usar processo externo (`xmllint`/`xsd`/Java) ou lib avaliada.

### 4.2 Contrato proposto (scaffold criado)

Arquivo: `electron/main/nfse/infrastructure/xsd-validator.ts`

```ts
validateXmlAgainstXsd(xml, { ambiente, schemaName, schemaPath?, schemaVersion?, schemaHash? }, { realValidator?, throwOnPlaceholder? })
```

Resultado tipado:
- `ok`, `ambiente`, `schemaName`, `schemaVersion`, `schemaHash`
- `issues[]` com `code/message/path/line/column/severity`
- `validatedByRealEngine`, `engine`, `validatedAt`

### 4.3 Pipeline alvo

1. `buildDpsXml(input)` gera XML.
2. `validateDpsXmlStructure(xml)` (fast-fail local, opcional).
3. `validateXmlAgainstXsd(xml, {ambiente, schemaName:'dps', schemaVersion/hash do manifesto})` **obrigatório**.
4. Se `!ok`: bloquear, auditar, não assinar, não enviar.
5. Assinar.
6. (Opcional/confirmar) validar XML assinado contra XSD de DPS assinado, se aplicável.
7. Enviar ao SEFIN.
8. Persistir snapshot com `schemaVersion/schemaHash/engine/validatedAt`.

### 4.4 Seleção de implementação real

| Opção | Prós | Contras | Recomendação |
|---|---|---|---|
| `xmllint` (libxml2) via child process | Maduro, bom erro de linha/coluna | Depende de binário no ambiente | Bom para CI/dev controlado; empacotar no desktop com cuidado |
| Validador Java (Xerces) via processo | Muito usado em fiscal | Requer runtime Java | Evitar no piloto desktop se possível |
| Lib Node nativa/WASM | Integração JS | Suporte XSD 1.0/1.1 e imports pode variar | Avaliar prova de conceito com pacote oficial antes de adotar |
| Serviço local interno (sidecar) | Isola dependência | Mais operação | Só se necessário |

**Recomendação piloto:** iniciar com injeção de validador real por processo (`xmllint` ou equivalente) atrás da interface, com hash-check do pacote XSD do manifesto. Não adicionar dependência NPM pesada antes da PoC.

## 5. Estratégia de golden cases

### 5.1 Estrutura sugerida

```
tests/fixtures/nfse/
  xsd/
    producao/<versao>/...   # pacote oficial, NÃO commitar se licença/restrição; preferir download controlado
    homologacao/<versao>/...
  golden/
    dps/
      piloto-contabilidade-r1.xml
      piloto-contabilidade-r1.json   # input normalizado
      piloto-contabilidade-r1.expect.json
    eventos/
      ...
```

### 5.2 Casos mínimos (piloto enxuto)

| Caso | Objetivo | Esperado |
|---|---|---|
| DPS contabilidade R$ 1,00 tomador identificado | Caso base SIGMA/Aurum | Passa schema Zod, builder, XSD real, snapshot fiscal |
| Rejeição por campo obrigatório ausente | Fast-fail antes de envio | Erro acionável com campo/caminho |
| Desconto incondicionado/dedução | Base ISS/IBSCBS correta | vBC e vBC_IbsCbs conforme regra |
| ISS retido tomador não identificado | Bloqueio de regra | AppError VALIDATION |
| Obra 07.xx sem obra | Bloqueio condicional | AppError VALIDATION |
| CNPJ alfanumérico prestador/tomador | Preservação de formato | XML preserva A-Z/0-9; não remove letras |
| Idempotência/retry (integração) | Não duplicar DPS | Mesmo idempotencyKey => mesmo resultado/consulta prévia |

### 5.3 Regras dos golden cases

- Comparar XML canônico **apenas onde seguro**; evitar comparar assinatura/timestamps variáveis.
- Para XML assinado, validar assinatura e XSD separadamente; usar snapshot estável dos campos de negócio.
- Cada fixture deve registrar: ambiente, versão XSD, hash pacote, data, origem (manual oficial/PR real).
- Casos fiscais devem ter validação do contador para o cenário piloto antes de virar "golden aprovado".

## 6. Riscos de CNPJ alfanumérico

| Risco | Onde aparece hoje | Severidade | Mitigação |
|---|---|---|---|
| Remoção de letras por `replace(/\D/g,'')` | `emission-service.ts` normaliza tomador/prestador; `dps-builder` sanitiza alguns campos | **Alta** | Criar `normalizeCnpjCpf` com modo `digitsOnly` e `alnumPreserve` conforme campo/XSD |
| Validação de formato incompleta | `validation-policy.ts`/schema aceitam formato, mas regra alfanumérica precisa ser exata | Alta | CONFIRMAR NO XSD/NT regex/tamanho/checksum (se aplicável) do CNPJ alfanumérico |
| Comparação/lookup por chave normalizada diferente | DB, mandato, certificado, tomador | Média/Alta | Persistir formato canônico original e chave normalizada explícita |
| Assinatura/certificado CNPJ alfanumérico | Identidade do certificado pode ter representações diferentes | Média | Testar com certificado real do piloto; não assumir só dígitos |
| Rotas/params externos | SEFIN/ADN/CNC podem ter encoding/regra específica | Média | CONFIRMAR NO XSD/NT/Swagger |

**Ação imediata:** inventariar todos os `replace(/\D/g,'')` no fluxo NFS-e e classificar por campo: "somente dígitos por XSD" vs "preservar alfanumérico".

## 7. Backlog técnico detalhado

### P0 — Bloqueadores

1. **Manifesto de versões por ambiente** (scaffold criado)
   - Arquivo: `electron/main/nfse/domain/nfse-version-manifest.ts`
   - Aceite: ambiente, artefato, versão, data, URL, SHA-256, vigência, status; consulta por ambiente/kind; lista pendências.
2. **Validador XSD fail-closed com injeção** (scaffold criado)
   - Arquivo: `electron/main/nfse/infrastructure/xsd-validator.ts`
   - Aceite: interface tipada; placeholder não finge sucesso; realValidator injetável; erro acionável.
3. **PoC validador real**
   - Escolher engine (xmllint/libxml2 ou equivalente) e validar pacote oficial em CI/dev controlado.
   - Aceite: valida um DPS golden conhecido e reporta linha/coluna.
4. **Obter e hashear pacotes XSD oficiais**
   - Baixar Produção e Produção Restrita; calcular SHA-256; preencher manifesto.
   - Aceite: hash registrado, arquivo controlado, sem commitar binário sensível se necessário.
5. **Matriz campo-a-campo DPS x Anexo I**
   - Documento/tabela: campo interno, tag XML, tipo, cardinalidade, regra condicional, origem, status.
   - Aceite: todos os campos do cenário piloto classificados.
6. **Matriz IBSCBS x Anexo VI/NT 009**
   - Mapear campos exigidos para cenário contabilidade/Simples ou regime do piloto.
   - Aceite: sem serialização "achada"; cada campo com evidência ou CONFIRMAR.
7. **Wiring do XSD no fluxo de emissão**
   - Após build, antes de sign: validar XSD; falha bloqueia.
   - Aceite: teste de integração prova que XML inválido não assina/não envia.
8. **Inventário CNPJ alfanumérico**
   - `rg "replace\(\\/\\\\D\\/g" electron/main/nfse shared/nfse` e classificar.
   - Aceite: nenhum campo alfanumérico perde letras.

### P1 — Conformidade operacional

9. **Golden cases automatizados**
   - Fixtures XML/JSON por cenário; validação Zod + builder + XSD + snapshot fiscal.
10. **Versionamento no snapshot/auditoria**
   - Persistir ambiente, schemaVersion, schemaHash, engine, validatedAt, artifact ids.
11. **Validação de eventos (Anexo II)**
   - Scaffold/estratégia para PedRegEvento XML assinado.
12. **Parametrização municipal integrada**
   - Fonte, vigência, cache, bloqueio conforme D10.
13. **CI de drift**
   - Job que alerta quando manifesto está pendente/vencido ou pacote mudou.

### P2 — Robustez

14. **Normalização canônica de identificadores**
   - CPF/CNPJ/NIF com tipo explícito e preservação correta.
15. **Catálogos versionados por vigência**
   - NBS/cClassTrib/cIndOp/CST com effective dates.
16. **Suíte de compatibilidade PR vs Produção**
   - Mesmos golden cases, dois manifestos.

## 8. Critérios de aceite F1 (técnicos)

- [ ] Existe manifesto de versões por ambiente com hash/status/vigência (sem placeholders aceitos como válidos em produção).
- [ ] Existe validador XSD com contrato tipado e modo fail-closed.
- [ ] Validador real roda no CI/dev para pelo menos o cenário piloto.
- [ ] DPS do cenário piloto passa XSD do ambiente alvo.
- [ ] IBSCBS do cenário piloto tem mapeamento campo-a-campo aprovado (contador/fiscal + evidência XSD/NT).
- [ ] CNPJ alfanumérico não é corrompido em nenhum ponto do fluxo.
- [ ] Snapshot/auditoria registram versão/hash do XSD e resultado da validação.

## 9. Próximos passos imediatos

1. Confirmar dados fiscais pendentes do piloto (regime, cTribNac/NBS/cClassTrib/CST/cIndOp, endereço completo tomador). 
2. Baixar pacotes XSD/Anexos/NT oficiais de Produção Restrita e Produção; preencher hashes/URLs/vigências no manifesto.
3. Fazer PoC de validador real com o XSD oficial do DPS e um XML golden do cenário R$ 1,00.
4. Mapear campo-a-campo o builder atual contra Anexo I e Anexo VI/NT 009; abrir issues P0 por delta.
5. Só após XSD verde em PR: plugar `validateXmlAgainstXsd` no `emission-service.ts` antes da assinatura (mudança invasiva controlada, gateada por flag/teste).

## 10. Arquivos criados neste F1 (scaffolding)

- `docs/estudos/nfse/f1-gap-analysis-xsd-builder.md` (este documento)
- `electron/main/nfse/infrastructure/xsd-validator.ts` (scaffold fail-closed, injeção de validador real)
- `electron/main/nfse/domain/nfse-version-manifest.ts` (manifesto por ambiente/artefato/hash/vigência)
- `tests/unit/nfse-xsd-validator.test.ts` (testes do scaffold)
- `tests/unit/nfse-version-manifest.test.ts` (testes do manifesto)

**Aviso:** scaffold não ligado ao fluxo de produção. Não comprova conformidade oficial.
