# QA / Compliance — NFS-e: Parametrização Municipal, Tax Settings Dinâmicos, Backward Compat, Auditoria e Validação

> **Documento histórico.** Registra uma proposta de QA de 5 de dezembro de 2026, não executada
> (todas as linhas da matriz estão como "Pendente"). A emissão de NFS-e foi descontinuada pelo
> [ADR 0019](../adr/0019-nfse-somente-coleta.md); o módulo hoje faz somente coleta. Consulte
> [Módulo NFS-e](../../knowledge/nfse.md) para o presente.

> Documento de proposta (sem implementação). Gerado pelo especialista de QA/Compliance.
> Escopo: testes e critérios de aceitação para parametrização municipal sem campos desnecessários + automação, tax settings dinâmicos por regime, compatibilidade retroativa (schema/handlers), auditoria e validação. Entrega: matriz de testes + checklist go/no-go.

## 0. Perguntas abertas / premissas assumidas

Antes de executar, confirmar:

1. **Portais alvo (NFS-e):** SEFIN Nacional (emissão/cancelamento/eventos/consulta), ADN Parametrização Municipal (convenio/serviços/alíquota/retenções/benefícios), CNC (validação de contribuinte), DANFSe (NT 008). Ambientes: homologação (produção restrita) e produção.
2. **Concorrência alvo:** número de operadores simultâneos por tenant (sugestão baseline: 5 operadores + 1 worker de fila), N tenants concorrentes (sugestão: 3), limite de sessões simultâneas por contribuinte conforme portal (ex.: 15 no e-CAC — não se aplica ao SEFIN; definir limite operacional próprio).
3. **Regimes suportados:** `simples_nacional`, `mei`, `lucro_presumido`, `lucro_real`, `imune_isento`. Regras de campos por regime a validar com contabilidade.
4. **NTP/relógio:** disponibilidade de fonte NTP confiável para carimbo de auditoria.

Premissas adotadas neste documento: ambiente de teste em `:memory:` (SQLite), transporte simulado em homologação por padrão, vault desbloqueado nos testes unitários, auditoria capturada por spy.

---

## 1. Análise dos testes existentes (lacunas)

### 1.1 `tests/unit/nfse-emissao-e2e.test.ts`

- Cobre emissão ponta a ponta, congelamento de versões, assinatura, gravação de job/nota e idempotência de reenvio.
- **Lacunas:**
  - `taxSettingsRepo.save` sempre envia todos os campos de prestador (CMun/UF) e regime `simples_nacional`; não varia por regime.
  - Não valida que campos de Simples (anexo/faixa/alíquota/dedução/fator R/sistematica) sejam **omitidos/ignorados** para regimes não-Simples.
  - Não exercita parametrização municipal automatizada (usa apenas CMun/UF manuais).
  - Auditoria é `() => undefined` (no-op), logo não prova registro.

### 1.2 `tests/unit/nfse-handlers.test.ts`

- Cobre status e compatibilidade de handlers auxiliares (ambiente/certificateId opcionais).
- **Lacunas:**
  - Não testa `nfse:taxSettings:save` com payload mínimo por regime (campos desnecessários).
  - Não testa rejeição de campos inválidos por regime (ex.: anexo Simples em lucro real).
  - Não testa `paramMunicipal.saveSnapshot` com automação (fonte portal vs manual) nem confirmação forte.
  - Não testa auditoria emitida (spy não verificado).

### 1.3 `tests/unit/nfse-conformidade.test.ts`

- Cobre validações documentais, numeração, enquadramento fiscal, valores, builder DPS, assinatura/gateway fail-closed, mandato/idempotência/acervo.
- **Lacunas:**
  - Não cobre resolução de alíquota efetiva (`resolveAliquotaEfetiva`) nem fonte.
  - Não cobre `resolveMandate` cruzado com parametrização/autorização registrada.
  - Não cobre backward compat de schema Zod para payloads legados.

### 1.4 `tests/unit/audit-chain.test.ts`

- Robusto para cadeia de arquivos (hash chain, triggers, adulteração).
- **Lacunas:**
  - Não prova que eventos NFS-e (tax settings, parametrização, emissão) entram na mesma trilha append-only.
  - Não prova imutabilidade para administrador da aplicação (teste usa DB direto, mas não role admin).

### 1.5 `src/components/nfse/tax-settings-panel.tsx` / `parametrizacao-municipal/page.tsx`

- UI permite edição livre de CMun/UF e todos os campos fiscais, sem condicionar por regime nem indicar fonte da alíquota.
- **Lacuna de UX:** campos desnecessários não são ocultados; automação de parametrização não é acionada automaticamente ao informar CMun+competência.

---

## 2. Critérios de aceitação

### A. Parametrização municipal sem campos desnecessários + automação

**CA-PM-1** Ao informar `prestadorCMun` + `competencia`, o sistema consulta automaticamente a API de parametrização (cache 24h) e persiste snapshot com `source='portal'`, `status='ok'|'simulado'`, `fonte`, `fetchedAt`.

**CA-PM-2** A UI exibe apenas campos essenciais do snapshot: `cMun`, `uf`, `municipio`, `servicos[]`, `aliquotaSugerida`, `fonte`, `fetchedAt`, `convenioAderente`. Campos de entrada manual (`uf`, `municipio`, `notes`) são opcionais e marcados como "manual/override".

**CA-PM-3** A alíquota efetiva é resolvida com precedência: `parametrização.aliquotaSugerida` → `perfil.pAliq` → `taxSettings.issAliquota (exceção)` → `null` (bloqueio de emissão). A fonte é exibida na UI e persistida no snapshot da nota.

**CA-PM-4** Cache hit dentro de TTL (24h) não chama o portal; cache miss/expiração chama. Invalidação manual (`invalidateParametrizacaoCache`) limpa entrada.

**CA-PM-5** Falha do portal não aborta consulta se houver snapshot válido em cache; retorna `convenioAderente=null`, `servicos=[]`, `aliquotaSugerida=null` e `fonte` indicando indisponibilidade. Em produção, falha de transporte real é fail-closed para emissão (não para consulta).

**CA-PM-6** Snapshot manual exige `reason` + `confirmation='CIENTE'` e gera evento de auditoria `nfse.param_municipal_snapshot_saved` com ator, cliente, recurso, ação, horário NTP, resultado.

**CA-PM-7** Automação: ao selecionar serviço (`cServ`) no emissor, a alíquota sugerida é buscada automaticamente; se não houver, bloqueia emissão com mensagem clara (não erro opaco).

### B. Tax settings dinâmicos por regime

**CA-TS-1** O schema `taxSettingsSchema` aceita payload mínimo por regime:
- `simples_nacional`/`mei`: permite campos Simples (anexo/faixa/alíquota/dedução/fator R/sistematica) + IBS/CBS.
- `lucro_presumido`/`lucro_real`: campos Simples são ignorados (null) e não persistidos; permite PIS/COFINS/CSLL/IRRF/INSS/ISS.
- `imune_isento`: apenas ISS (alíquota 0 ou isento) e dados do prestador; demais tributos null.

**CA-TS-2** A UI (`tax-settings-panel`) oculta campos não aplicáveis ao regime selecionado (sem campos desnecessários) e limpa valores ao trocar de regime.

**CA-TS-3** `save()` é idempotente por `clientId` e atualiza apenas campos enviados (patch semântico), preservando os demais.

**CA-TS-4** Validação de faixa: alíquota ISS 2–5% (LC 116) quando aplicável; exceções municipais via parametrização podem sobrescrever com fonte registrada.

**CA-TS-5** Diagnóstico (`nfse:diagnostico:get`) considera prestador completo por regime (ex.: Simples exige anexo/faixa quando regime simples).

### C. Backward compat (schema/handlers)

**CA-BC-1** Handlers auxiliares (`cancelar`, `registrarEvento`, `consultarDps`, `verificarStatus`, `reemitir`) aceitam payloads legados sem `ambiente`/`certificateId` (default homologação) e payloads novos com esses campos.

**CA-BC-2** `emitirSchema` aceita `certificateId` opcional (resolvido na sessão) e rejeita idempotencyKey não-UUID.

**CA-BC-3** Tax settings: banco sem colunas v25 (cenário de migração) não quebra `save()`/`getByClient()` — fallback para núcleo (já implementado; manter teste).

**CA-BC-4** Payloads com campos desconhecidos são rejeitados (strict) ou ignorados com log (decisão: Zod default strip + warning). Documentar.

**CA-BC-5** Versão de leiaute (`NFSE_VERSIONS`) é congelada por nota; reemissão não altera versão original.

### D. Auditoria e validação

**CA-AU-1** Todo evento crítico (tax settings save, parametrização consulta/snapshot, emissão, cancelamento, reemissão, diagnóstico test connection, homologação evidence) gera registro com: `actor`, `clientId`, `resource`, `action`, `horário NTP`, `resultado`, `protocolo do portal` (quando houver), `correlationId`.

**CA-AU-2** Eventos são append-only: UPDATE/DELETE em `audit_events`/`audit_chain` falha inclusive para admin da aplicação (trigger RAISE ABORT). Verificação de cadeia detecta adulteração.

**CA-AU-3** `correlationId` permite reconstruir sessão completa (emissão → portal → nota).

**CA-AU-4** Auditoria é fail-closed: falha ao registrar aborta a operação (não best-effort) para eventos críticos. Para best-effort (ex.: persistência de snapshot portal), falha é logada mas não bloqueia consulta.

**CA-AU-5** Assinatura exige mandato/autorização registrada; ausência = defeito bloqueante (já coberto; manter).

**CA-AU-6** Minimização LGPD: dashboard não expõe XML cru nem dados sensíveis (CPF/CNPJ mascarado, endereços resumidos); retenção e acesso controlados.

---

## 3. Matriz de casos de teste

Legenda de severidade: **B** = bloqueante (go/no-go), **A** = alto, **M** = médio, **Bx** = baixo.

| ID | Cenário | Pré-condição | Passos | Resultado esperado | Resultado obtido | Severidade | Evidência |
|---|---|---|---|---|---|---|---|
| QA-PM-01 | Consulta parametrização automática ao informar CMun+competência | vault desbloqueado, transporte simulado | chamar `paramMunicipal.consultar` com cMun/competência | retorna `convenioAderente`, `servicos`, `aliquotaSugerida`, `fonte`, `simulated=true`; persiste snapshot `source='portal'` | Pendente | B | log + DB |
| QA-PM-02 | Cache hit 24h não chama portal | cache populado <24h | chamar consultar duas vezes mesmo cMun/comp | segunda chamada não invoca fetch (spy 0 chamadas) | Pendente | A | spy |
| QA-PM-03 | Cache miss após TTL chama portal | cache expirado | mock Date.now +TTL, chamar | fetch chamado 1x | Pendente | A | spy |
| QA-PM-04 | Falha portal com cache válido retorna cache | snapshot válido em cache, portal 500 | simular erro fetch | retorna dados cacheados, `fonte` indica indisponibilidade, sem throw | Pendente | A | log |
| QA-PM-05 | Falha portal sem cache retorna vazio + fonte | sem cache | simular erro fetch | `servicos=[]`, `aliquotaSugerida=null`, `fonte` contém "indisponível" | Pendente | M | log |
| QA-PM-06 | Snapshot manual exige reason+confirmação | client existente | chamar `saveSnapshot` sem reason | throw `VALIDATION` | Pendente | B | teste |
| QA-PM-07 | Snapshot manual com reason+confirmação persiste e audita | idem | chamar com reason + CIENTE | persiste + evento `nfse.param_municipal_snapshot_saved` | Pendente | B | DB + audit spy |
| QA-PM-08 | Alíquota efetiva precedência portal | parametrização.aliquotaSugerida=4.5, perfil=5, tax=3 | `resolveAliquotaEfetiva` | aliquota=4.5, fonte contém portal | Pendente | A | teste |
| QA-PM-09 | Alíquota efetiva fallback perfil | sem portal, perfil=5 | idem | aliquota=5, fonte='perfil (exceção manual)' | Pendente | A | teste |
| QA-PM-10 | Alíquota efetiva fallback tax settings | sem portal/perfil, tax=3 | idem | aliquota=3, fonte='configurações fiscais (exceção)' | Pendente | A | teste |
| QA-PM-11 | Alíquota não resolvida bloqueia emissão | nenhum dos três | emitir | throw com mensagem clara (não opaco) | Pendente | B | teste |
| QA-PM-12 | UI não exibe campos desnecessários do snapshot | render parametrização page | inspecionar DOM | apenas campos essenciais + manual override marcado | Pendente | M | snapshot UI |
| QA-PM-13 | Automação: selecionar cServ busca alíquota | emissor aberto | selecionar serviço | alíquota sugerida preenchida automaticamente | Pendente | M | e2e visual |
| QA-PM-14 | Convenio não aderente bloqueia emissão em produção | convenioAderente=false | emitir em produção | bloqueio com mensagem | Pendente | B | teste |
| QA-TS-01 | Tax settings mínimo por regime Simples | client PJ | save com regime simples + campos simples | persiste todos campos simples | Pendente | A | DB |
| QA-TS-02 | Tax settings ignora campos Simples em lucro real | regime lucro_real | save com anexo/faixa simples preenchidos | campos simples ficam null, demais persistem | Pendente | B | DB |
| QA-TS-03 | Troca de regime limpa campos não aplicáveis | salvar simples depois lucro | save lucro real | anexo/faixa/aliquota simples = null | Pendente | A | DB |
| QA-TS-04 | Patch semântico preserva campos não enviados | registro existente | save apenas prestadorCMun | demais campos inalterados | Pendente | A | DB |
| QA-TS-05 | Alíquota ISS fora de 2-5% rejeitada (sem exceção) | regime lucro | save issAliquota='10' | throw VALIDATION | Pendente | A | teste |
| QA-TS-06 | Diagnóstico considera prestador por regime | tax settings simples sem anexo | diagnostico.get | blocker `PRESTADOR_INCOMPLETE` ou `FISCAL_INCOMPLETE` | Pendente | M | teste |
| QA-TS-07 | UI oculta campos não aplicáveis ao regime | render tax-settings-panel | trocar regime | campos ocultos/limpos | Pendente | M | snapshot UI |
| QA-TS-08 | Tax settings save audita regime | idem | save | evento `nfse.tax_settings_saved` com regime | Pendente | B | audit spy |
| QA-BC-01 | cancelar aceita payload legado (sem ambiente/cert) | handler registrado | parse payload mínimo | não throw | Pendente | A | teste |
| QA-BC-02 | cancelar aceita payload novo | idem | parse com ambiente+certificateId | não throw | Pendente | A | teste |
| QA-BC-03 | registrarEvento compat | idem | parse ambos | não throw | Pendente | A | teste |
| QA-BC-04 | consultarDps compat | idem | parse ambos | não throw | Pendente | A | teste |
| QA-BC-05 | verificarStatus compat | idem | parse ambos | não throw | Pendente | A | teste |
| QA-BC-06 | reemitir compat | idem | parse ambos | não throw | Pendente | A | teste |
| QA-BC-07 | emitirSchema certificateId opcional | idem | parse sem certificateId | success | Pendente | A | teste |
| QA-BC-08 | emitirSchema rejeita idempotencyKey não-UUID | idem | parse 'emit:DPS1' | failure | Pendente | B | teste |
| QA-BC-09 | DB sem colunas v25 não quebra save/get | schema antigo | save + getByClient | retorna núcleo sem throw | Pendente | B | teste |
| QA-BC-10 | Payload com campos desconhecidos | taxSettingsSchema | parse com campo extra | strip + (warning) ou reject documentado | Pendente | M | teste |
| QA-BC-11 | Versão de leiaute congelada na nota | nota criada | reemitir | versão original inalterada | Pendente | A | DB |
| QA-AU-01 | Tax settings save gera auditoria completa | audit spy | save | spy chamado com type/entity/entityId/metadata (clientId, regime) + horário | Pendente | B | spy |
| QA-AU-02 | Parametrização consulta gera auditoria | audit spy | consultar | spy chamado com simulated/fonte | Pendente | B | spy |
| QA-AU-03 | Auditoria fail-closed: falha aborta operação | audit lança | save tax settings | operação lança | Pendente | B | teste |
| QA-AU-04 | Imutabilidade: UPDATE audit_events falha | DB com evento | UPDATE direto | throw RAISE ABORT | Pendente | B | teste |
| QA-AU-05 | Imutabilidade: DELETE audit_events falha | DB com evento | DELETE direto | throw RAISE ABORT | Pendente | B | teste |
| QA-AU-06 | Hash chain detecta adulteração (NFS-e context) | 2 eventos | alterar metadata | verifyChain.ok=false | Pendente | B | teste |
| QA-AU-07 | correlationId reconstrói sessão | emissão e2e | buscar eventos por correlationId | todos eventos da sessão | Pendente | A | DB |
| QA-AU-08 | Mandato ausente bloqueia assinatura/emissão | sem autorização | emitir | throw MANDATO | Pendente | B | teste |
| QA-AU-09 | Dashboard não expõe XML cru | nota com XML | dashboard | snapshotJson apenas leiauteVersion | Pendente | B | teste |
| QA-AU-10 | Dados sensíveis mascarados no dashboard | cliente com CPF/CNPJ | dashboard | documento mascarado | Pendente | A | teste |
| QA-AU-11 | Export de evidência de auditoria | chain válida | exportar | arquivo com hash chain + verificação ok | Pendente | M | arquivo |
| QA-CC-01 | Concorrência: dois operadores mesmo client tax settings | 2 sessões | save simultâneo | último vence com updatedAt; sem corrupção; auditoria 2 eventos | Pendente | M | teste |
| QA-CC-02 | Concorrência: parametrização cache compartilhado | 2 chamadas simultâneas | consultar simultâneo | uma consulta portal, cache compartilhado, sem duplicata | Pendente | M | teste |
| QA-CC-03 | Concorrência: emissão idempotente sob carga | 2 chamadas mesma key | emitir simultâneo | mesmo dpsId, mesmo número sequência | Pendente | B | teste |
| QA-CC-04 | Isolamento de sessão: usuário A não vê B | 2 tenants | query client B com session A | 403/NOT_FOUND | Pendente | B | teste |

---

## 4. Checklist de saída go/no-go

### Bloqueantes (qualquer falha = NO-GO)

- [ ] QA-PM-01, QA-PM-06, QA-PM-07, QA-PM-11, QA-PM-14 (parametrização automática, snapshot auditado, bloqueio de alíquota não resolvida, convenio não aderente)
- [ ] QA-TS-02, QA-TS-08 (campos Simples não persistem em regimes não-Simples; auditoria de tax settings)
- [ ] QA-BC-08, QA-BC-09 (idempotencyKey UUID; DB sem colunas v25)
- [ ] QA-AU-01..06, QA-AU-08, QA-AU-09 (auditoria completa, imutabilidade, mandato, minimização)
- [ ] QA-CC-03, QA-CC-04 (idempotência sob carga, isolamento de sessão)

### Não bloqueantes (plano de ação)

- [ ] QA-PM-02..05, QA-PM-12..13 (cache, UI, automação visual)
- [ ] QA-TS-01, QA-TS-03..07 (dinâmica por regime, validação, diagnóstico, UI)
- [ ] QA-BC-01..07, QA-BC-10..11 (compatibilidade, strictness, versão)
- [ ] QA-AU-07, QA-AU-10..11 (correlação, mascaramento, export)
- [ ] QA-CC-01..02 (concorrência de tax settings/cache)

### Evidências mínimas exigidas para GO

1. Relatório de execução da matriz (resultado obtido + evidência por ID).
2. `verifyChain` ok=true em base com eventos NFS-e reais (não só files).
3. Captura de Swagger/OpenAPI parametrização por ambiente com SHA-256.
4. Teste de carga (concorrência) com métricas (p95, taxa de erro, duplicatas).
5. Revisão de segurança (RBAC/SoD) assinada.

---

## 5. Recomendação

**NO-GO** para habilitação de emissão em produção no estado atual, pelos seguintes motivos bloqueantes:

1. Parametrização municipal ainda não é totalmente automatizada nem validada contra o portal (snapshot manual predominante; alíquota efetiva não é usada de ponta a ponta na emissão).
2. Tax settings não é dinâmico por regime (campos Simples podem ser persistidos em regimes não-Simples; sem validação de faixa por regime).
3. Auditoria NFS-e não está provada na trilha append-only/hash chain (eventos via `audit()` podem ser no-op em testes; não há verificação de cadeia para eventos NFS-e).
4. Backward compat coberta apenas parcialmente (handlers auxiliares); falta cobertura de DB legado e strictness.
5. Isolamento de sessão e concorrência sob carga não possuem testes automatizados.

**GO COM RESSALVAS** é aceitável apenas para ambiente de homologação (produção restrita) com transporte simulado, desde que:
- Os casos bloqueantes QA-PM-01/06/07/11, QA-TS-02/08, QA-BC-08/09, QA-AU-01..06/08/09, QA-CC-03/04 sejam implementados e passando.
- Escopo de uso restrito a piloto controlado (1 tenant, 1 operador).

**GO** (produção) somente após todos os bloqueantes verdes + evidências mínimas + homologação real (emissão R$1 em produção restrita com protocolo/chave) assinada.

---

## 6. Próximos passos sugeridos (sem implementação)

1. Criar suíte `tests/unit/nfse-parametrizacao.test.ts` (contrato golden) conforme README de captura.
2. Adicionar testes de regime em `tests/unit/nfse-tax-settings.test.ts` (a criar).
3. Estender `nfse-handlers.test.ts` com spies de auditoria e backward compat de tax settings.
4. Estender `audit-chain.test.ts` com cenários NFS-e (eventos críticos).
5. Adicionar testes e2e visual (Playwright) para parametrização municipal e tax settings panel.

> Nota: este documento é uma proposta de QA/compliance. Nenhum código de produção ou teste foi alterado.
