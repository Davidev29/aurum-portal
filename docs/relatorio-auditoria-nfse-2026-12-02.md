# Auditoria multiagente — Módulo NFS-e (Emissão Nacional + RTC IBS/CBS)

> **Documento histórico.** Registra o estado em 2 de dezembro de 2026. A emissão de NFS-e foi
> descontinuada pelo [ADR 0019](adr/0019-nfse-somente-coleta.md); o módulo hoje faz somente
> coleta. Consulte [Módulo NFS-e](../knowledge/nfse.md) para o presente.

- **Data:** 02/12/2026
- **Alvo:** `electron/main/nfse/*`, `electron/main/db/repositories/nfse-*`, `src/lib/nfse-*`, `src/components/nfse/*`, `shared/nfse-catalogo.ts`, `shared/catalogos/*`
- **Base oficial consultada:** https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica (acesso em 02/12/2026)
- **Veredito:** **NÃO IR PARA PRODUÇÃO** — o caminho feliz de UI/catálogos está bem encaminhado, mas o **XML da DPS, a assinatura, o gateway e as validações não atendem ao padrão nacional**. Hoje o sistema **não emitiria uma NFS-e válida** se ligado no SEFIN real.

## 1. Base normativa usada (o que o governo exige hoje)

| Artefato oficial | Versão / data vigente | Onde está | O que importa para este repo |
|---|---|---|---|
| Documentação Atual (Produção) | Atualizado 25/11/2026 | `/biblioteca/documentacao-tecnica/documentacao-atual` | Guias + Manuais + XSD + Anexos I–V. É a verdade de produção. |
| Esquemas XSD | `NFSe-ESQUEMAS_XSD-v1.01` (09/02/2026) | link `esquemas-xsd-v1-01-20260209.zip` | XSD é o validador final. Nada que fuja do XSD autoriza. |
| Anexo I — SEFIN/ADN DPS/NFSe | `v1.01` (09/02/2026) | `anexo-i-sefin_adn-dps_nfse-snnfse-v1-01-20260209.xlsx` | Layout canônico da DPS/NFS-e: `serie`, `nDPS`, `dCompet`, `dhEmi`, `prestador`, `tomador`, `serv`, `valores`, `obra`, `IBSCBS`. |
| Anexo II — PEDREGEVT/EVT | `v1.01` (22/01/2026) | `anexo-ii-...-v1-01-20260122.xlsx` | Eventos: cancelamento, substituição, manifestação do adquirente. |
| Anexo A — Município IBGE / Países ISO2 | `v1.00` (10/12/2025) | `anexo-a-...-v1-00-20251210.xlsx` | `cMun` com 7 dígitos IBGE + país ISO2. Tomador/obra sem isso = rejeição. |
| Anexo B — NBS2 + Lista Serviço Nacional | `v1.01` (22/01/2026) | `anexo-b-...-v1-01-20260122.xlsx` | NBS com 9 dígitos + correlação NBS × LC116 × cTribNac. |
| Anexo C — INDOP IBSCBS | `v1.01` | `anexo-c-...-v1-01.xlsx` | Domínio do `cIndOp` (equivale ao AnexoVII). |
| Anexo III / IV / V | `v1.00` (16/12/2025) | CNC / ADN / Painel Adm Municipal | Cadastro de contribuintes, compartilhamento ADN, parametrização municipal. |
| RTC — NT SE/CGNFS-e nº 009 | `v1.02` (23/10/2026) | `/biblioteca/documentacao-tecnica/rtc` | **Reforma tributária**: grupos `IBSCBS` obrigatórios. Anexos: `AnexoVI-LeiautesRN_RTC_IBSCBS-v1-04-02`, `AnexoVII-IndOp_IBSCBS_v1-03-00`. |
| RTC — Anexo VIII correlação | `v1.02.00` (26/10/2026) | `anexo_viii-...-v01-02-00-20261026.xlsx` | Correlação Item × NBS × cClassTrib × cIndOp. **Atenção do próprio governo: trabalho inicial, SEM regra de negócio em piloto/produção.** Não codificar como regra dura; usar como sugestão. |
| RTC — NT 008 | `v1.02` (14/07/2026) | DANFSe | Layout do DANFSe mudou — `danfse-renderer.ts` precisa ser conferido contra ela. |
| RTC — NT 010 | `v1.00` | NFS-e Via + Manifestação do Adquirente | Novo evento de manifestação; o módulo hoje não tem esse evento. |
| Produção Restrita (homologação) | Guia Emissor Web `v1.4` (24/11/2026), Guia Painel `v1.4` (23/11/2026), Manual Municípios ADN `v2.1`, XSD `20261124`, Anexo I/II `v1.01` | `/biblioteca/documentacao-tecnica/producao-restrita` | Ambiente de testes = layout com IBSCBS desde 10/12/2025. É para onde o sistema deve apontar primeiro. |
| APIs oficiais | SEFIN Nacional, ADN contribuintes/municípios, CNC (3 bases), Parametrização municipal, DANFSE, Painel Municipal | `/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao` | Produção: `https://sefin.nfse.gov.br/SefinNacional/docs/index`, `https://adn.nfse.gov.br/{contribuintes,municipios,parametrizacao,danfse,cnc}/docs/index.html`. Homologação: mesmo host sob `*.producaorestrita.nfse.gov.br`. Autenticação: **mTLS com certificado ICP-Brasil + XMLDSig na DPS**. |
| Emissão por Decisão Adm/Judicial | Manual `v1.0` (26/01/2026) | Documentação Atual | Fluxo separado de emissão por decisão; o módulo não cobre. |
| Corte de transição | Piloto RTC desde 10/12/2025; produção RTC desde **05/01/2026** | NT 004 + página RTC | Em 02/12/2026, **produção já exige IBSCBS**. Testar sem IBSCBS é testar o passado. |

Fontes diretas verificadas nesta auditoria: páginas `documentacao-tecnica`, `documentacao-atual`, `producao-restrita`, `apis-prod-restrita-e-producao` e `rtc` do portal gov.br (conteúdo capturado em 02/12/2026).

## 2. Como o módulo está implementado hoje (mapa real)

```
UI (src/components/nfse/*)
  profile-form-dialog.tsx  → cria perfil + versão (cTribNac, cTribMun, NBS, cIndOp, CST, cClassTrib, obra)
  tax-settings-panel.tsx   → regime + ISS + Simples (anexo/faixa/alíquota/dedução/fatorR)
  tomador-form-dialog.tsx / tomador-combobox.tsx → cadastro de tomador
  nbs/cst/cclasstrib/cindop/ctribnac-combobox.tsx → sugestão sobre shared/nfse-catalogo.ts
  operation-sections.tsx, fiscal-preview-dialog.tsx, reemitir-client.tsx, ...

Front-lib (src/lib/nfse-api.ts + nfse-forms.ts + nfse-queries.ts)
  → wrappers finos sobre IPC (sem regra de negócio). Schemas zod mínimos:
    nfseEmissaoSchema = { clientId, tomadorId, profileId, competencia MM/AAAA, valorServicos, descricao }

Main (electron/main/nfse/*)
  handlers.ts               → registra IPC; MUITOS canais com z.any() (sem validação no limite!)
  application/emission-service.ts → emitir() / preview() / reemitir()
  domain/validation-policy.ts, numbering-policy.ts, competencia-policy.ts, substitution-policy.ts
  infrastructure/sefin-adapter.ts → STUB mock (retorna MOCK-chave, HTTP 201 fake)
  infrastructure/vault-signer.ts  → STUB (retorna XML sem assinar)
  infrastructure/canonical-file-store.ts + danfse-renderer.ts
  application/queue-runner.ts + db/repositories/nfse-jobs.ts (fila com lease)

Persistência (electron/main/db/repositories/nfse-*)
  notes, jobs, leases, sequences, service-profiles(+versions), tax-settings,
  tomadores, authorizations, collected-notes, export-batches

Catálogos (shared/catalogos/* + shared/nfse-catalogo.ts)
  338 cTribNac · LC116 · NBS árvore 2414 + 892 subitens 9 dígitos
  · 18 CST · 73 cClassTrib (recorte IndNFSE=true) · 39 cIndOp (23 com servico=true)
```

Fluxo real de `emitir()` hoje (`emission-service.ts:72`):

1. checa `nfseModuleEnabled` + cofre + `client.nfseEmissionEnabled`;
2. valida competência, resolve versão do perfil por competência;
3. valida série/nDPS, aloca número, monta `dpsId` por fatiamento de string;
4. monta XML em `buildDpsXml()` (**placeholder com 8 tags**);
5. "assina" (stub), "envia" (mock 201), grava nota + job **depois** do envio, grava XML/PDF canônico (fail-soft), audita.

## 3. Auditoria principal: dados solicitados pela API de integração

### 3.1 O que a integração oficial exige vs o que o sistema pede

A API de integração oficial é **SEFIN Nacional (DPS assinada via mTLS) + ADN + CNC + Parametrização**. O sistema hoje **não chama nenhuma delas de verdade** — `SefinNacionalAdapter` é mock.

Tabela campo-a-campo (DPS — Anexo I v1.01 + Anexo VI RTC v1.04.02):

| Grupo oficial (Anexo I / RTC) | Exigido pelo governo | O que o sistema solicita na `EmitirInput` / envia no XML | Diagnóstico |
|---|---|---|---|
| `serie` | 5 dígitos, 00001–49999 | `serie?` default `00001`, validada | OK (política correta). |
| `nDPS` | 1–999999999999999, sequencial por série/ambiente | alocado via `sequences`, validado | OK na forma; **falta segregar por CNPJ + ambiente + série** e travar concorrência. |
| `dCompet` / `competencia` | `AAAA-MM-DD` (dia 01), competência = período do fato gerador | front `MM/AAAA`, main `AAAA-MM`, XML `competencia-01` | **Divergente e frágil.** Padronizar `AAAA-MM` fim-a-fim, derivar `dCompet` no builder, validar `dCompet <= dhEmi` e janela de retroatividade do município. |
| `dhEmi` | datetime com timezone, <= agora + tolerância | string livre, sem validação de timezone/futuro | **Alto.** Aceita data futura/passada absurda. |
| `prestador` | CNPJ/CPF + IM + xNome + endereço + `cMun` IBGE + regime + optante SN/MEI | só `clientId` (nome interno) no XML | **CRÍTICO.** Não há CNPJ, IM, endereço, `cMun`, regime no XML. O SEFIN rejeitaria na primeira tag. |
| `tomador` | tipo (PF/PJ/exterior/não identificado) + doc com DV + xNome + endereço completo (`cMun` 7 dígitos ou país ISO2 + NIF) + fone + email | só `tomador.document` colado como texto | **CRÍTICO.** Sem tipo, sem endereço, sem `cMun`/CEP/país, sem regra exterior, sem "não identificado". |
| `serv.cTribNac` | 6 dígitos sem ponto, válido no Anexo B | coletado no perfil, **mas ignorado no builder** | **CRÍTICO.** Dado coletado e descartado — o XML sai sem tributação. |
| `serv.cTribMun` | código municipal quando o município exige | coletado, ignorado no builder | **Crítico** (mesmo motivo). |
| `serv.NBS` | 9 dígitos, Anexo B v1.01 | coletado, ignorado no builder | **Crítico** (mesmo motivo). |
| `serv.xDesc/discriminação` | texto livre, limite do Anexo I | `discriminacao?` sem limite oficial conferido | Médio. Aplicar limite do Anexo I (e não 600 genérico). |
| `valores` | `vServ`, deduções, descontos, `vBC`, `pAliq` (2–5% LC116), `vISS`, `ISS retido`, exigibilidade, `munIncidencia`, local prestação | só `valorServicos` (number) | **CRÍTICO.** Sem base de cálculo, sem alíquota efetiva, sem retenção, sem exigibilidade. Impossível apurar ISS. |
| `obra` (quando cTribNac 07.x) | CNO + inscrição imobiliária + endereço da obra | coletado no perfil, ignorado no builder | **Alto.** Front coleta, main descarta. |
| `IBSCBS` (RTC) | `CST` 3 + `cClassTrib` 6 + `cIndOp` 6 + bases/alíquotas/valores, reduções, diferimento | coletado no perfil, ignorado no builder | **CRÍTICO / impeditivo em produção desde 05/01/2026.** |
| Assinatura | XMLDSig enveloped com certificado ICP-Brasil do prestador/procurador | `vault-signer.ts` retorna XML intacto | **CRÍTICO.** SEFIN retorna 403/422 sem assinatura. |
| Transporte | mTLS + DPS + `Id` + chave de acesso Release 3 (série + 4 alfanuméricos isolados em política — ADR 0012) | `fetch` inexiste; `createGateway()` sem `baseUrl` de prod/homolog, sem cert, sem timeout/retry | **CRÍTICO.** Nada aqui fala com o governo. |
| Eventos | cancelamento / substituição / manifestação (Anexo II), carta correção **não existe** em NFS-e | `cancelar()` mock; `reemitir()` só mexe no banco local; `catalogos()` retorna motivos hardcoded `['erro_emissao','servico_nao_prestado']` | **Alto.** Substituição local sem evento = divergência portal × base. |
| Parametrização municipal | `GET /parametrizacao/municipio/{cMun}` + Painel Municipal (alíquota, benefício, exigibilidade) | nunca consultado; alíquota digitada livre | **Alto.** Risco de alíquota errada por município. |
| CNC / ADN | consulta contribuinte, consulta NFS-e por chave, ADN compartilhamento | `verificarStatus()` mock; coletas só por import manual de arquivo | **Alto.** Sem conciliação portal × base. |
| DANFSe | NT 008 v1.02 | `danfse-renderer.ts` existe mas sem referência à NT 008 | Médio. Conferir layout antes de distribuir PDF. |
| Decisão Adm/Judicial | Manual v1.0 26/01/2026 | não implementado | Médio (escopo futuro, sinalizar na UI). |

### 3.2 Provas no código (amostra mínima)

- `emission-service.ts:45-70` — `buildDpsXml()` monta `<prestador>${clientId}</prestador>`, `<tomador>${doc}</tomador>`, `<servico>`, `<valores>` genéricos. Nenhum grupo oficial (`cTribNac`, NBS, CST, cClassTrib, cIndOp, endereço, `cMun`, ISS, obra, IBSCBS) aparece.
- `emission-service.ts:95-98` — `serie ?? '00001'`, `ambiente ?? 'producao'`, `leiaute ?? '1.0'`. O vigente é **`1.01`**, e `ambiente`/`leiaute`/`ntVersion`/`catalogVersion`/`xsdHash` deveriam vir do job/nota (ADR 0012 §3) e não de default.
- `emission-service.ts:101-107` — tomador: só `validateCpfCnpj()` (tamanho 11/14, sem DV) e copia o documento.
- `emission-service.ts:142` — `createGateway()` sem URL, sem certificado, sem ambiente.
- `sefin-adapter.ts:17-34` — mock `MOCK-chave`, `PROT-Date.now()`, sem HTTP.
- `vault-signer.ts:9-14` — stub documentado ("apenas marca como assinado").
- `handlers.ts:119,144,152,182,186,190,194,259` — `z.any()` em tomadores/profiles/emitir/preview/reemitir/export/taxSettings. O limite IPC aceita qualquer forma; a regra real fica espalhada no front.
- `validation-policy.ts:3-8` — CPF/CNPJ só por comprimento. Dígito verificador, CNPJ alfanumérico (Ato Conjunto 7/2026 citado no ADR 0012) e NIF exterior não tratados.
- `nfse-forms.ts:40-48` — `nfseEmissaoSchema` não tem `dhEmi`, `serie`, `ambiente`, `tomadorDoc`, `valores`, `ISS`, `obra`, `IBSCBS`. É um atalho de UI, não o contrato da DPS.
- `handlers.ts:346-353` — `catalogos()` retorna listas vazias + 2 motivos hardcoded. A UI de reemissão/substituição consome isso como se fosse domínio oficial.

## 4. Parametrização: o que melhorar (resposta direta)

**Estado atual (bom ponto de partida, insuficiente para produção):**

- ✅ Perfis versionados por competência (`service-profiles.ts:184-202`) — conceito certo para virada de ano/NT.
- ✅ Catálogos locais curados (338 cTribNac, 892 NBS, 18 CST, 73 cClassTrib, 39 cIndOp) com combobox + validação cruzada CST×cClassTrib (`profile-form-dialog.tsx:126-129`).
- ✅ Regime/ISS/Simples separados do perfil (`tax-settings-panel.tsx`, `nfse-tax-settings.ts`).
- ✅ ADRs 0011–0017 com decisões corretas (main-only, gateway versionado, fila com lease, tenant/perfil versionado, numeração, canônico, fail-closed).

**O que falta para ficar conforme o governo (ordenado por impacto):**

1. **Congelar versões em cada emissão.** ADR 0012 §3 exige `leiauteVersion + ntVersion + catalogVersion + xsdPackageHash` no job e snapshot da nota. Hoje só `leiauteVersion: '1.0'` é gravado (`emission-service.ts:168`). Implementar: tabela `nfse_versions` (leiaute `1.01`, NT `009 v1.02`, AnexoVI `v1.04.02`, AnexoVII `v1.03.00`, XSD `v1.01-20260209` + sha256 do zip); o `emitir()` carrega a vigente por `dCompet` e congela no snapshot.
2. **Trocar alíquota digitada por alíquota resolvida.** Hoje `issAliquota` é texto livre. O correto: `tax-settings` guarda *exceção*, e a alíquota efetiva vem de `parametrização municipal (cMun) → perfil → exceção`. Validar 2–5% (LC 116) + benefícios do Painel Municipal. Sem isso, cada município vira um erro potencial.
3. **Completar o cadastro do prestador (tenant).** Falta no tenant: CNPJ raiz/filial, IM, `cMun` IBGE (Anexo A), endereço completo, regime (SN/MEI/lucro/imune), optante, certificado padrão, ambiente (homolog/prod) por CNPJ, série padrão. Sem `cMun` não há parametrização nem incidência correta.
4. **Completar o tomador.** Modelo atual (`nfse-forms.ts:8-25`) não tem tipo (PF/PJ/exterior/não identificado), nem `cMun`/UF/país ISO2/NIF, nem validação CEP×UF×`cMun`. Adicionar: `tipoTomador`, `nifExterior + paisISO2`, `cMun 7 dígitos` (Anexo A), CEP 8 dígitos, fone, email com validação real. Regra: exterior exige NIF/país e dispensa CPF/CNPJ; "não identificado" só quando o Anexo I permite.
5. **Ativar a correlação oficial como sugestão, não como trava.** O Anexo VIII diz explicitamente que **não há regra de negócio** nele. Implementar como *warning* ("NBS × cClassTrib incomum, confirmar?") e não como erro bloqueante — caso contrário o sistema vai barrar emissões que o portal aceitaria.
6. **Versionar catálogos com vigência.** `shared/catalogos/README.md` diz "estáticos versionados", mas nenhum JSON carrega `versao/vigencia/fonte/hash`. Adicionar `nfse-municipios.json` (Anexo A) e `nfse-paises.json` (ISO2) — hoje inexistentes — e um `catalog-manifest.json` com `{ arquivo, versao, vigenciaInicio, fonte, sha256 }`. Um job de checagem mensal compara com o portal e abre alerta de desatualização (não download silencioso).
7. **Separar homologação de produção por CNPJ.** `ambiente` não pode ser campo livre do operador a cada nota. Deve vir do tenant/certificado (`homologacao` → `*.producaorestrita.nfse.gov.br`, `producao` → `sefin.nfse.gov.br`), com banner e trava (a `fse-emitter-shell.tsx:137-140` hoje mostra "Produção" fixo — enganoso).

## 5. Achados consolidados (multiagente) — severidade + correção

### CRÍTICO (impedem go-live; corrigir antes de qualquer piloto com SEFIN real)

| # | Achado | Evidência | Como corrigir |
|---|---|---|---|
| C1 | XML da DPS é placeholder, não o Anexo I/RTC | `emission-service.ts:45-70` | Reescrever `buildDpsXml()` a partir do XSD v1.01 + Anexo VI v1.04.02. Grupos mínimos: `infDPS(Id, serie, nDPS, dCompet, dhEmi)`, `prest`, `toma`, `serv(cTribNac, cTribMun, NBS, xDesc)`, `valores(vServ, vDesc, vBC, pAliq, vISS, indRet)`, `obra?`, `IBSCBS(CST, cClassTrib, cIndOp, bases/valores)`. Validar contra XSD local antes de assinar; rejeitar emissão se XSD falhar (fail-closed, ADR 0017). |
| C2 | Sem assinatura XMLDSig | `vault-signer.ts:9-14` | Implementar `signDpsXml()` com `xml-crypto` (enveloped, C14N, SHA-256 + RSA-SHA256) usando chave do cofre; gravar `thumbprint + algoritmo + data` no snapshot. Sem certificado válido, bloquear com mensagem acionável (não mock). |
| C3 | Sem mTLS / sem HTTP real | `sefin-adapter.ts:17-36`, `emission-service.ts:142` | Implementar `SefinNacionalAdapter` com `undici` + `pfx` do cofre, `baseUrl` por ambiente, timeout 15s, retry com backoff só em idempotente (consulta), idempotency-key no header, log de `status + protocolo + chave` sem PII. Separar `SefinMunicipalAdapter` por cliente (ADR 0012). |
| C4 | Validação de documento só por tamanho | `validation-policy.ts:3-8` | Validador com DV (CPF 2 dígitos, CNPJ 2 dígitos), rejeitar sequências (`000...`, `111...`), suportar CNPJ alfanumérico (Release 3 / Ato Conjunto 7/2026) atrás de flag, NIF exterior por país. Testar com massas oficiais. |
| C5 | IPC aceita `any` | `handlers.ts:119,144,169,182,186,259` | Trocar cada `anySchema` por `zod` espelhando o contrato DPS (reutilizar schema do domínio). O handler deve ser a última barreira, não o front. |
| C6 | Job criado depois do envio; idempotência fraca | `emission-service.ts:142-171` | Criar job **antes** (`Pendente`, `idempotencyKey = uuidv7`), `acquire lease`, enviar, depois `complete/fail`. `dpsId` deve seguir a regra de chave do Release 3 (política isolada, ADR 0012 §6), não `clientId.slice(0,8)`. Retry deve reutilizar o mesmo `dpsId`+`Id`, nunca alocar novo número. |
| C7 | `reemitir()` não emite evento | `emission-service.ts:243-267` | Substituição = evento SEFIN (Anexo II) + nova DPS vinculada (`chaveSubstituida`). Implementar `registrarEvento()` no gateway, validar prazo/motivo do Anexo II, e só então atualizar `substituida`. Remover motivos hardcoded (`handlers.ts:351`). |

### ALTO (rejeição ou divergência provável em produção)

| # | Achado | Correção |
|---|---|---|
| A1 | `leiaute '1.0'` hardcoded; sem `ntVersion/catalogVersion/xsdHash` | `emission-service.ts:98,168`. Carregar da tabela de versões; congelar no snapshot; validador troca XSD por competência. |
| A2 | Competência em 3 formatos (`MM/AAAA` front, `AAAA-MM` main, `AAAA-MM-01` XML) | Padronizar `AAAA-MM` + `dCompet = AAAA-MM-01`; validar `dCompet <= dhEmi`, competência dentro da vigência do perfil e da janela do município. |
| A3 | `dhEmi` sem timezone/validação | Exigir ISO-8601 com offset, `dhEmi <= agora+5min`, nunca anterior a `dCompet`. |
| A4 | Tomador sem `cMun`/CEP/país; obra descartada | Estender modelo + validar CEP 8 dígitos × UF × `cMun` (Anexo A); obra obrigatória quando cTribNac `07.x`. |
| A5 | Alíquota livre, sem Painel Municipal | Consultar `GET /parametrizacao/municipio/{cMun}` (cache 24h), resolver alíquota efetiva, validar 2–5%, exibir fonte ("Painel 23/11/2026" vs "exceção manual"). |
| A6 | `preview()` não assina nem valida XSD | `emission-service.ts:218-241`. Preview deve rodar o mesmo builder + XSD e mostrar XML canônico + divergências, sem persistir número. |
| A7 | Dashboard soma `snapshot.valor` inexistente | `handlers.ts:235-237`. Somar `vServ` do snapshot canônico; sem campo, mostrar `—` em vez de 0. |
| A8 | Certificado sem reserva/concorrência | Implementar reserva de certificado por emissão (fila + lease), mTLS por CNPJ, erro claro "certificado em uso / expirado em X dias" (integrar com `certificate-renewal.ts`). |

### MÉDIO (qualidade, LGPD, operação)

| # | Achado | Correção |
|---|---|---|
| M1 | Sem `nfse-municipios.json` / `nfse-paises.json` (Anexo A) | Criar a partir do Anexo A v1.00; combobox de município por `cMun` 7 dígitos; país ISO2 só para exterior. |
| M2 | Catálogos sem versão/vigência/hash | `catalog-manifest.json` + teste que falha se hash mudar sem bump de versão; rotina mensal de conferência com o portal. |
| M3 | Anexo VIII tratado como se fosse regra | Implementar como *aviso* de correlação, com link para a planilha oficial e canal `municipios.nfs-e@rfb.gov.br`. |
| M4 | `file_store_failed` fail-soft deixa nota sem XML | ADR 0017 é fail-closed: se o canônico não gravar, marcar nota `falha_armazenamento`, bloquear DANFSe e alertar — nunca "autorizada sem prova". |
| M5 | Chave `IMPORT-hash` em coletas não é chave real | `handlers.ts:325`. Importar XML parseando a chave real; sem chave, classificar `rascunho_importado`, não `coletada`. |
| M6 | Shell mostra "Produção" fixo | `fse-emitter-shell.tsx:137-140`. Badge deve refletir `tenant.ambiente` + `sefinBaseUrl` (homologação em âmbar, produção em verde, mock — se ainda existir — em vermelho "SIMULADO"). |
| M7 | DANFSe sem referência à NT 008 | Conferir `danfse-renderer.ts` contra NT 008 v1.02 (QR, chave, IBSCBS destacados); teste visual por regime. |
| M8 | Sem cobertura de MEI/imune/exportação/substituição/cancelamento fora do prazo | Ampliar `tests/unit/nfse-*`: DV, NBS 9 dígitos, CST×cClassTrib, `07.x` exige obra, exterior exige NIF, `dCompet<=dhEmi`, idempotência (reenvio = mesmo `dpsId`), XSD golden files por regime. |

## 6. Plano de correção (ord suggestedo, incremental e testável)

**P0 — Tornar a emissão real (1–2 sprints, sem isso nada mais importa):**
1. Modelar `EmitirInput` completo (prestador resolvido do tenant + tomador tipado + serv + valores + obra? + IBSCBS) com `zod` compartilhado main/front; remover `anySchema` dos canais de emissão.
2. Reescrever `buildDpsXml()` + validação XSD local (dependência `libxmljs2` ou `xmllint` + XSD v1.01 do repo, com `xsdPackageHash`).
3. Implementar `signDpsXml()` (XMLDSig) + `SefinNacionalAdapter` mTLS apontando primeiro para **produção restrita**.
4. Inverter job→envio (cria job + lease antes), idempotency UUID, retry sem renumerar.
5. Validadores DV + `dCompet/dhEmi` + `cMun`/CEP/país + obra `07.x` + alíquota 2–5%.

**P1 — Parametrização conforme o governo:**
6. Tabela de versões (leiaute/NT/Anexos/XSD) + congelamento no snapshot (ADR 0012).
7. `nfse-municipios.json` + `nfse-paises.json` (Anexo A) + `catalog-manifest.json`; UI de perfil passa a exigir NBS 9 dígitos e `cMun` onde aplicável.
8. Cliente de parametrização municipal (cache + fallback manual auditado); alíquota efetiva com fonte exibida.
9. Eventos reais (cancelamento/substituição/manifestação — Anexo II) + remoção dos mocks (`MOCK-`, motivos hardcoded, badge "Produção" fixo).

**P2 — Endurecimento:**
10. CNC/ADN consulta por chave + conciliação diária (worker `status-worker.ts` já existe — ligar de verdade).
11. DANFSe NT 008, decisão Adm/Judicial (sinalizar "não suportado" até implementar), Anexo VIII como warning.
12. Suite de conformidade: golden XML por regime (SN, MEI, lucro, imune, exterior, obra, substituição) validados contra o XSD + testes de fila (duplo clique, crash no meio, lease expirado).

## 7. Critérios de saída (go/no-go para piloto restrito)

- [ ] DPS gerada valida 100% contra `NFSe-ESQUEMAS_XSD-v1.01` em todos os regimes de teste.
- [ ] Emissão fim-a-fim em **produção restrita** com certificado real (mTLS + XMLDSig), com `protocolo + chave` retornados pelo SEFIN (zero `MOCK-`).
- [ ] Reenvio do mesmo job não duplica número nem nota (idempotência comprovada em teste de crash).
- [ ] Cancelamento/substituição refletem no portal (evento Anexo II confirmado por consulta à chave).
- [ ] Alíquota exibida cita a fonte (Painel municipal + data) e respeita 2–5%.
- [ ] Nenhum `z.any()` nos canais fiscais; nenhum default `leiaute '1.0'` / `serie '00001'` silencioso.
- [ ] Catálogos com manifesto de versão; rotina de conferência mensal documentada.

## 8. Notas de escopo (para não prometer demais)

- **Anexo VIII (correlação NBS×cClassTrib×cIndOp):** o próprio governo diz que não há regra baseada nele em piloto/produção. Não transformar em trava.
- **CNPJ alfanumérico (Release 3 / Ato Conjunto 7/2026, citado no ADR 0012):** tratar atrás de flag até o SEFIN exigir em produção; validador deve aceitar os dois formatos.
- **NFS-e Via (NT 006/010):** escopo separado (concessionárias de vias); não misturar com o emissor nacional.

---

### Arquivos-chave citados

- `electron/main/nfse/application/emission-service.ts` (builder, fluxo, job, reemissão)
- `electron/main/nfse/infrastructure/sefin-adapter.ts` (mock) · `vault-signer.ts` (stub)
- `electron/main/nfse/handlers.ts` (IPC `anySchema`, `catalogos()`, dashboard)
- `electron/main/nfse/domain/validation-policy.ts` · `numbering-policy.ts`
- `electron/main/db/repositories/nfse-{tax-settings,service-profiles,notes,jobs,sequences,tomadores}.ts`
- `src/lib/nfse-forms.ts` · `src/lib/nfse-api.ts`
- `src/components/nfse/profile-form-dialog.tsx` · `tax-settings-panel.tsx` · `fse-emitter-shell.tsx`
- `shared/nfse-catalogo.ts` · `shared/catalogos/*` + `README.md`
- `docs/adr/0011..0017` (base arquitetural — manter e cumprir, sobretudo 0012 e 0017)
- `tests/unit/nfse-ibs-cbs-catalogo.test.ts` (única cobertura fiscal hoje)

## 9. Adendo multiagente (precisões que reforçam o veredito)

Apuração cruzada dos 4 agentes (mapeamento + SEFIN + segurança + QA). Nenhum deles liberou o go-live.

- **Incompatibilidade de contrato front×main (bloqueante):** `nfseEmissaoSchema.competencia` exige `MM/AAAA` (`src/lib/nfse-forms.ts:44`), mas `validateCompetencia` exige `AAAA-MM` (`competencia-policy.ts`). Draft válido no front sempre falha no main. Corrigir: unificar `AAAA-MM` fim-a-fim e converter `type="month"` já nesse formato.
- **Bug em `isCclassTribOfCst`:** usa `code.startsWith(cst)` em vez de comparar `option.cst` (`shared/nfse-catalogo.ts:293-298`). Mascara erro de catálogo. Corrigir para comparação de campo + teste com massa queforce divergência prefixo×pai.
- **`status-worker` com `seq: 1` fixo:** segunda mudança de situação do mesmo `noteId` estoura `UNIQUE(noteId,tipo,seq)` (`nfse-notes.ts:195-223`). Corrigir: `seq = max(seq)+1` por `(noteId,tipo)` e nunca inventar tipo `'status'` — usar códigos do Anexo II (`101101` cancelamento etc.).
- **`dashboard.totalMes` sempre 0:** lê `snapshotJson.valor`, campo que `emitir()` nunca grava (`handlers.ts:235-237` vs `emission-service.ts:159`). Corrigir: somar `vServ` do snapshot canônico ou do XML validado.
- **Autorização/procuração decorativa:** `nfse_authorizations` e `nfse_certificate_leases` existem no schema mas `emitir()` nunca consulta (`emission-service.ts:72-107`). Corrigir: `resolveMandate(db, clientId, certificateId, dhEmi)` exigindo `validFrom<=dhEmi<=validTo + evidenceHash + lease válido`; `certificateId` passa a obrigatório; falha = `FORBIDDEN/MANDATO_VENCIDO` (fail-closed ADR 0017).
- **SoD violada na habilitação:** `clientsEnabled` chama `setNfseEmissionEnabled(..., null)` como `approvedBy` (`handlers.ts:90-112`). Corrigir: exigir `approvedBy != enabledBy`, dois atores, auditoria de ambos.
- **Trilha fora da hash-chain:** eventos `nfse.*` usam `appendAuditEvent` legado (sem `previous_hash/event_hash`), `verifyChain()` os ignora e `audit()` é best-effort com `try/catch` (`handlers.ts:57-69`). Viola ADR 0017 itens 2–3. Corrigir: migrar para `appendFileAuditEvent` com `actor_id, mandate_id, session/correlation_id, protocolo, hash doc, thumbprint, id_dps, idempotency_key, chave_acesso_hash` e `verifyChain()` bloqueante no boot.
- **Acervo com upsert silencioso:** `addDocument()` faz update quando `(noteId,kind)` existe (`nfse-notes.ts:253-270`); `snapshotJson.xml` duplica XML em claro no SQLite; coleta `IMPORT-<hash>` não é chave real. Corrigir: `INSERT OR FAIL` para `kind='xml'`, `verifyNoteIntegrity(noteId)` comparando `sha256(arquivo)==sha256(banco)`, snapshot sem XML cru, import validando chave de 44 dígitos ou marcando `rascunho_nao_fiscal`.
- **A3/PIN rejeitado no MVP** (`sessions/selection.ts:140-147`) + cofre só A1: documentar matriz A1 (só com cofre cifrado + RBAC + rotação) vs A3 token na estação vs HSM/PSC credenciado ITI (recomendado para escritório multi-CNPJ). Confirmar com jurídico/AC antes de centralizar A1 de terceiros.
- **Cobertura real hoje:** só `tests/unit/nfse-ibs-cbs-catalogo.test.ts` (helpers de catálogo). Faltam suítes de emissão, numeração/lease/idempotência, substituição, cancelamento, competência, mandato, auditoria-chain e file-store.
