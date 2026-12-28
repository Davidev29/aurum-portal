---
permalink: aurumbit-portal/validacao-fluxo-saida-siga
title: validacao-fluxo-saida-siga
type: note
---

# Validação Completa do Fluxo de Saída SIGA/SEFAZ-CE

> **Status**: baseado em conhecimento documentado (23/12/2026 a 23/12/2026)
> **Fonte de verdade**: `electron/main/dfe/dfe-siga-automatica.ts`, `dfe-siga-sessao-fonte.ts`,
> `dfe-siga-coleta.ts`, `siga-api-client.ts`, `docs/FLUXO_COLETA_SAIDA_SIGA.md`,
> `knowledge/siga-calib-gaps.md`

---

## 1. Visão Geral do Fluxo

O fluxo de coleta de notas de saída (NF-e 55 e NFC-e 65 emitidas pela empresa) segue esta jornada:

```
Worker automático (6h)
    ↓
listarEmpresasElegiveisSiga (PJ ativa, UF=CE, 14 dígitos, e-CNPJ vinculado)
    ↓
planejarCompetenciasSiga (cria linha em dfe_siga_competências por empresa+modelo+mês+direção)
    ↓
processarCompetenciasSiga (companies lease, fonte Siga, executarColetaSiga)
    ↓
createSigaSessaoFonte (sessão invisível + certificado A1 + Bearer)
    ↓
obterMes (listagem JSON → fallback XLSX assíncrona)
    ↓
parseSigaItens / parseSigaXlsx (fail-closed)
    ↓
enfileiramento em dfe_chave_jobs (origem: siga-xlsx)
    ↓
worker fiscal (drena chaves → SVRS/DF-e por chave → ingestão XML)
```

---

## 2. Etapas Validadas (✅ Funcionando)

### 2.1 Elegibilidade e Rotação
- ✅ `listarEmpresasElegiveisSiga` filtra: PJ ativa, UF=CE, CNPJ 14 dígitos, e-CNPJ vinculado, CNPJ-âncora resolvido
- ✅ `maxEmpresas: 6` por tick, rotação pelo menos recente sessão SIGA
- ✅ Mandato manual respeita pausas e modo shadow/on

### 2.2 Sessão Invisível e Autenticação
- ✅ `sessions.open({serviceId: builtin-siga-sefaz-ce, certificateId, authMethod: 'certificate', background: true, forceNew: true, captureAuthorization: true, injectScripts: [SIGA_TOKEN_HOOK_SCRIPT]})`
- ✅ Bearer capturado via `webRequest.onBeforeSendHeaders` no main (nenhum log/persistência)
- ✅ Hook `SIGA_TOKEN_HOOK_SCRIPT` observa apenas `/api/v1` e `sso.sefaz.ce.gov.br/token`
- ✅ `authorizationFor(sessionId)` lido da memória no momento da chamada (imune a navegação que apaga window)
- ✅ `authorizationExpiraEm` devolve expiração do JWT
- ✅ Classe de erro: `siga-sessao-sem-token`, `siga-sessao-nao-autenticada`, `siga-sessao-timeout`

### 2.3 Listagem por Documento (JSON - caminho preferencial)
- ✅ `GET /api/v1/unidades/{cnpj-14-dig}/documentos-fiscais/{modelo}?sort=datEmissao,desc&dat-referencia=AAAA-MM&tipo-operacao=SAIDA`
- ✅ `VARIANTES_ITENS`: 100/1-based, 50/1-based, 10/1-based, 10/0-based (primeira que responde define)
- ✅ `maiorListaDeObjetos` reconhece `data`, `content`, `itens`, `items`, `results`, `documentos`
- ✅ Validações fail-closed: 44 dígitos, DV módulo-11, modelo 55/65, emitente ∈ cnpjsPermitidos,competência no período
- ✅ Em RR FRIOS: 402 chaves (94 NF-e + 308 NFC-e) coletadas via JSON itens no dev

### 2.4 Parsing (fail-closed)
- ✅ `parseSigaItens` (JSON): validações de tamanho DV modelo mês emitente
- ✅ `parseSigaXlsx` (XLSX): dois layouts
  - `indicadores`: apenas agregados (never fonte de chaves)
  - `analitico`: coluna de chave, situação, valor, linha → chaves únicas com número, série, situação, valor em centavos, linha de origem
- ✅ Layout real RR FRIOS: NF-e colunas A-H (CNPJ destino, razão, UF, número nota, data emissão, indicadores, valor, chave), NFC-e colunas A-G (chave, CNPJ destino, número documento, data emissão, base ICMS, valor ICMS, valor)
- ✅ Números ≥15 dígitos recusados como `chave-numerica` (precisão float)
- ✅ Situação: precedeência `cancelada > autorizada > desconhecida > denegada`; conflito gera `situacao-conflitante`

### 2.5 Enfileiramento (dfe_chave_jobs)
- ✅ `chaveJobsRepo.enqueue({companyId, cnpj, chaves, origem: 'siga-xlsx' | 'siga-xlsx-entrada'})`
- ✅ Idempotente: chave ativa = duplicata, em erro/aguardando = reabre com `reabrir: true`, chave `baixado` permanece
- ✅ Unicidade: `(company_id, chave_acesso)` é único
- ✅ Proveniência: direção fica em `origem` (SAIDA/ENTRADA)

### 2.6 Recuperação de XML (SVRS/DF-e por chave)
- ✅ Fila `dfe_chave_jobs` drenada por `runChaveRecoveryTick` (worker a cada 2 min)
- ✅ Limite: 5 jobs/tick, teto 50, lanes em série (certificado A1 compartilhado)
- ✅ Transportes preferenciais:
  - DF-e por chave (consChNFe) com backoff 656 por CNPJ, lote interrompido se janela aberta
  - Portal SVRS mTLS + certificado A1 (CNPJ posições 7-20 diferente do emitente e da empresa)
- ✅ Status finais e retomada:
  - `baixado` → terminal
  - `evento` → terminal (absorvido em dfe_events)
  - `aguardando_ciencia` → 24 h
  - `sem_acesso` → 48 h (nota própria 641)
  - `nao_distribuível` → 72 h
  - `bloqueado` → janela compartilhada ou 1 h, escala 1h→2h→4h→6h
  - `erro` → até 3 tentativas, depois `nao_encontrado`
- ✅ SVRS resultados: `captcha` → `requer_humano` (apenas retomada manual Central), `nao-encontrado` → `erro`, `sem-acesso` → `sem_acesso`, `erro` → backoff curto, `bloqueado` → `bloqueadoAte`

---

## 3. Etapas com Gaps e Decisões (⚠️ / 📝)

### 3.1 Aquisição de Dados no SIGA

#### 3.1.1 Listagem JSON (já validado em dev)
- ✅ RR FRIOS: 402 chaves coletadas (94 NF-e + 308 NFC-e)
- ✅ Pré-requisitos: CNPJ em dígitos no path, Bearer capturado, `tipo-operacao=SAIDA`, path `/documentos-fiscais/{modelo}` (1-based)

#### 3.1.2 Exportação XLSX assíncrona (fallback)
- ⚠️ **Gaps documentados**:
  - `siga-api-bundle-confirmado`: Contratos extraídos do bundle SPA (`main-QYO5RRLQ.js`): `go="formato-arquivo"`, `Kt="dat-referencia"`, `Ya="tipo-operacao"`, `hw="grupo-cfop"`
  - `dat-referencia` é obrigatório na prática (SPA sempre envia o período)
  - `tipo-operacao` da API usa `SAIDA`/`ENTRADA` (`oa="SAIDA"`, `Kp="ENTRADA"` no bundle); `EMITENTE` e `EMISSOR` geram HTTP 400
  - A rota da SPA de downloads é `/ui/contribuinte/<cnpj 14 dígitos crus>/downloads-assincronos` (Angular `contribuinte/:cnpj`, segmento único; CNPJ formatado cai no curinga "Página não encontrada!")
  - Corpo do POST: `{ descricao }` — `AurumBit - coleta automática de {entrada|saida} {NF-e|NFC-e} {periodo}`
  - 409 = pedido idêntico já existe (execução anterior), fonte reutiliza solicitação da fila por até 60 s
  - Se formato pedido for XML e recusa não for 401 nem 409, fonte repete em XLSX (coletor detecta tipo por bytes)
  - **Falta**: confirmação ao vivo do formato aceito (XML vs XLSX detection by bytes)

### 3.2 Detecção de Formato do Arquivo
- ✅ `classificarArquivoSiga(bytes: Buffer): 'xml' | 'xlsx' | 'outro'`
  - XML: começa com `<`
  - XLSX: byte[0] = 0x50 ∧ byte[1] = 0x4B (ZIP), tem `[Content_Types].xml` ou entradas `xl/`
  - Lote fiscal: ZIP de XMLs fora de `xl/`
  - Vazio → `outro`
- ⚠️ **Gap**: "Falta a confirmação ao vivo do formato aceito" — a detecção por bytes existe no código, mas não foi validada em produção contra o backend real

### 3.3 Classificação de Falhas por Classe
- ✅ `classificarFalhaSiga` em `dfe-siga-sessao-fonte.ts` é determinística
- ✅ Classes: `SESSAO`, `CERTIFICADO`, `CAPTCHA`, `THROTTLE`, `CONTRATO`, `TRANSIENTE`, `DESCONHECIDO`
- ✅ Apenas `SESSAO` e `CERTIFICADO` avançam cascata L1-L4:
  - L1: `renovando` (5 min)
  - L2: `reiniciando` (15 min)
  - L3: `reciclando` (1 h, 6 h)
  - L4: `estacionado` (6 h)
- ✅ Outras classes têm prazos próprios: `CAPTCHA` 24 h, `CONTRATO` 6 h, `THROTTLE` 1 h, `TRANSIENTE` 5 min, `DESCONHECIDO` 15 min
- ✅ `podeTentar` libera empresa quando não há linha ou quando `proxima_em` venceu
- ✅ `registrarFalha` faz upsert do estado; `registrarSucesso` zera classe e ciclos, abre nova época

### 3.4 Recuperação de Sessão
- ✅ Fontes `manual`/`error` são recuperadas sozinhas: `limparArmazenamento`, refaz login por certificado, exige Bearer
- ✅ Até 2 recuperações na mesma sessão; depois reabre sessão nova
- ✅ Worker oculto tem teto duro de boot: 180 s (em vez de 60 s), não suspenso por `requiresHumanAction`
- ✅ Sem Bearer após reinício → falha `siga-sessao-sem-token` (retentável), nunca 401 garantido
- ✅ Captcha/2FA real continua sem ser resolvido: empresa é reagendada sozinha

### 3.5 Seleção de Contribuintes
- ✅ `SigaNaoContribuinteError` (`siga-nao-contribuinte`, nunca retentável): encerra TODAS as competências da empresa como `sem-dados` (terminal)
- ✅ Na busca manual: empresa é pulada com veredito informativo (`semContribuinte`), sem contar erro
- ✅ Vereditos com prova positiva: `[lista-vazia; 0 itens]`, `[lista-sem-alvo; 1 itens]`, `[lista-vazia; página /ui/selecao-contribuinte/contribuinte]`
- ✅ Percepção tokeniza números da linha (`\d[\d./-]*\d`) antes de comparar CNPJ alvo
- ✅ Seleção clica no `<td>` do CNPJ (handler Angular `onItemLineClick`), nunca segue o `href` externo do Pai D’Égua (portal DTE/Astra); só href same-origin do SIGA em `/ui/...` é seguido
- ✅ Página curinga "Página não encontrada!" (`app-unauthorized`) detectada por `naoEncontrada` → `desistir` com `pagina-nao-encontrada`, sem falso `pronto`; `ultimoEstado` sanitizado (sem query/hash) em toda falha

---

## 4. Lacunas Críticas Pendentes de Calibração (🔴)

### 4.1 Endpoints API / SPA Contratos (Não validado ao vivo)
| Item | Documentado | Status |
|------|-------------|--------|
| `GET /api/v1/unidades/{cnpj}/documentos-fiscais/{modelo}` | ✅ Do bundle SPA | Não validado ao vivo |
| `POST /api/v1/unidades/{cnpj}/documentos-fiscais/{modelo}/download?formato-arquivo=XLSX&tipo-operacao=SAIDA&dat-referencia=AAAA-MM` | ✅ Do bundle SPA | Não validado ao vivo |
| Parâmetro `tipo-operacao`: `SAIDA`/`ENTRADA` (não `EMITENTE`/`EMISSOR`) | ✅ Confirmado no bundle | ✅ Validado (ERRO ao usar `EMITENTE`) |
| `dat-referencia` obrigatório | ✅ Confirmado | ✅ Usado no código |
| Body `{ descricao }` | ✅ Do bundle SPA | Não validado ao vivo |

### 4.2 Layout XLSX Analítico
| Item | Documentado | Status |
|------|-------------|--------|
| Layout `analitico`: colunas com nome contendo "chave", situação, valor | ✅ Amostras RR FRIOS | ✅ Parsing funciona (100% aceito, 0 rejeitadas) |
| Colunas NF-e: A-H (CNPJ destino, razão, UF, número, data, indicadores, valor, chave) | ✅ Amostra Dez/2026 | ✅ Validação parcial |
| Colunas NFC-e: A-G (chave, CNPJ destino, número documento, data, base ICMS, valor ICMS, valor) | ✅ Amostra Dez/2026 | ✅ Validação parcial |
| **Não há coluna de situação** na visão Emissor → parser marca `desconhecida` (autorizadas implícitas) | ✅ Documentado | ✅ Confirmado |
| Arquivos pequenos: NF-e 8.116 bytes (sheet 46 KB), NFC-e 14.315 bytes (sheet 108 KB) | ✅ Documentado | ✅ Tamanhos conhecidos |

### 4.3 Sessão Background Invisível
| Item | Documentado | Status |
|------|-------------|--------|
| `BrowserWindow` com `show:false`, `background:true`, view 0×0, `backgroundThrottling:false` | ✅ Em `sessions/manager.ts` | Viável teóricamente |
| O broker Keycloak exige interação JS/navegador → login via HTTP puro não fecha | ✅ Gap `[gap-login]` | **Bloqueador** - HTTP sem JS falha |
| Como abrir sessão "background invisível" para injetar `SigaXlsxFonte` | ⚠️ Falta mapear | **Pendente** |

### 4.4 Portal CE com Captcha
| Item | Documentado | Status |
|------|-------------|--------|
| `enablePortalCe: false` em produção | ✅ Confirmado | Desligado |
| Jobs antigos `dfe_portal_jobs` migrados para `dfe_chave_jobs` (5/tick) | ✅ Em andamento | Migração lenta |
| Captcha → `requer_humano` (apenas retomada manual Central) | ✅ Documentado | Não automático |

### 4.5 Fatura/Backoff SVRS
| Item | Documentado | Status |
|------|-------------|--------|
| Limite 10 consultas/hora por IP (`LIMITE_CONSULTAS_POR_HORA`) | ✅ Em `dfe_nsu_control` | Compartilhado |
| Backoff: 1 h → 2 h → 4 h → 6 h (teto) nas recusas consecutivas | ✅ Migração v72 | Escala ativa |
| Breaker em processo (`svrs-download-xml-client.ts`) escala igual | ✅ Documentado | Implementado |
| ~1 XML/h sob carga normal (34 empresas em sequência) | ✅ Diagnosticado noite 22/12 | Limite real |

---

## 5. Checklist de Calibração Necessária

Para considerar o módulo "calibrado", os seguintes pontos precisam ser validados:

- [ ] **Login via HTTP com certificado A1** — Rodar `siga-xlsx-probe.ts` com PFX RR FRIOS e confirmar `loginViaHttp: OK`
- [ ] **Endpoints `/api/v1` reais** — Confirmar quais caminhos respondem 2xx e quais exigem parâmetros específicos
- [ ] **Layout XLSX analítico** — Validar colunas de situação, formato de valor (R$ centavos?), aliases de coluna
- [ ] **Detecção XML vs XLSX por bytes** — Testar com arquivos reais do SIGA e confirmar classificação `classificarArquivoSiga`
- [ ] **Parâmetro `tipo-operacao`** — Confirmar que `SAIDA` é o valor correto (não `EMITENTE`/`EMISSOR`)
- [ ] **Formato do body POST** — Validar que `{ descricao }` funciona corretamente
- [ ] **Variante de paginação** — Confirmar se 100/1-based, 50/1-based ou 10/0-based é a mais estável
- [ ] **Behavior under 503/409** — Testar carga com múltiplas empresas e confirmação de retry/409 reuse

---

## 6. Próximos Passos Recomendados

### Curto Prazo (já com conhecimento disponível)
1. Revisar `siga-calib-gaps.md` gaps confirmados vs ainda abertos
2. Validar `parseSigaXlsx` layout analítico com amostras reais (já há amostras RR FRIOS documentadas)
3. Confirmar classe de falhas e cascata L1-L4 em produção
4. Revisar fluxo de recuperação de sessão `manual`/`error` sem ação do usuário

### Médio Prazo (após calibração ao vivo)
1. Rodar `siga-xlsx-probe.ts` com certificado RR FRIOS (senha necessária)
2. Mapear endpoints 2xx reais vs documentados do bundle
3. Validar detecção de tipo de arquivo pelos bytes em condição real
4. Testar carga com 34 empresas simulando produção

### Longo Prazo
1. Resolver gap `gap-login`: login via HTTP puro não fecha — precisar de JS/browser no in-app
2. Validar portal SVRS captcha flow (ainda desligado, mas migração de jobs em andamento)
3. Implementar orçamento por dimensão para SVRS (já proposto em ADR 0023)
4. Corrigir seedRevision da receita SIGA (já subiu de 2 para 3)

---

## Conclusão

O módulo de saídas das notas fiscais está **arquitetonicamente sólido** com:
- Fila durável `dfe_siga_competencias` com classificação por classe
- Sessão isolada por certificado com recuperação automática
- Parsing fail-closed com validações rigorosas
- Enfileiramento idempotente em `dfe_chave_jobs`
- Recuperação de XML via SVRS/DF-e por chave com backoff escalonado
- Observabilidade completa com eventos estruturados e trilha de auditoria

**No entanto, a calibração ao vivo ainda é uma lacuna crítica**. Os endpoints `/api/v1`, o layout do XLSX analítico, a detecção de formato e o comportamento sob carga não foram validados com uma execução autenticada ao vivo. O probe `siga-xlsx-probe.ts` com certificado RR FRIOS seria o ponto de partida, mas a senha do certificado está "mantida fora do repositório" e o login via HTTP puro falha porque o broker Keycloak exige interação JavaScript no navegador.

O que já funciona em dev: coleta de chaves via JSON `itens` (RR FRIOS: 402 chaves enfileiradas). O que ainda precisa de validação ao vivo: exportação XLSX assíncrona, detecção de formato, e comportamento da sessão background invisível sob carga real.