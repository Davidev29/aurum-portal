# Plano: API reverse-engineered do SIGA (SEFAZ-CE) para coleta máxima de DF-e

> **Status:** proposta · **Data:** 27/12/2026 · **Público:** arquitetura, desenvolvimento, QA e segurança ·
> **Escopo:** módulo DF-e do AurumBit Portal (Electron + Next.js + SQLite), direção SAÍDA (NF-e 55 e NFC-e 65) e ENTRADA (NFC-e 65) via SIGA/SEFAZ-CE.  
> **Fontes de verdade:** `docs/FLUXO_COLETA_SAIDA_SIGA.md`, `knowledge/clientes-tipados-siga-svrs.md`, `knowledge/portal-siga-ce-nfe-chaves.md`, `knowledge/orquestrador-coleta-saida.md`, `knowledge/siga-calib-gaps.md`, `electron/main/dfe/siga-api-client.ts`.  
> **Regra de ouro:** prioridade máxima na coleta de chaves. Tudo o mais (status, reconciliação, UI) é subordinado à vazão de coleta e nunca consome orçamento que a coleta precise.

---

## 0. Decisão de arquitetura (recomendação)

Entre as quatro opções de acesso remoto/mediado, a recomendação para este caso é:

| Opção | Veredito |
|---|---|
| 1. Terminal/RDP para máquina central | **Não.** Portais bloqueiam acesso robotizado/remoto; licença por sessão; isolamento frágil; SIGA exige sessão browser com Keycloak + certificado A1. |
| 2. Agente local + serviço central | **Sim — base.** O agente local (Electron main) é o único lugar onde o certificado A1 e a sessão invisível do SIGA podem existir. O serviço central (quando existir) orquestra, nunca guarda segredo. |
| 3. Web/app kiosk + serviço de assinatura/consulta | **Parcial.** Bom para a UI de operação, mas não pode ser a fonte do certificado nem da sessão SIGA. |
| 4. HSM/PSC com políticas de uso | **Futuro.** Chave nunca sai do cofre; depende de provedor credenciado e custo. Caminho natural para multi-tenant, mas não substitui a sessão browser do SIGA. |

**Recomendação explícita:** manter **Opção 2 (agente local + serviço central)** como arquitetura vigente, com a API reverse do SIGA encapsulada **dentro do agente local** (processo main do Electron), exposta ao renderer e a serviços externos por uma camada estável (IPC + HTTP loopback com autenticação). O serviço central, quando introduzido, atua apenas como orquestrador/agendador e nunca recebe Bearer, cookie, PFX ou partição. A migração para Opção 4 (HSM/PSC) fica como fase futura para o cofre, sem alterar os contratos da API.

Motivo central: **não existe "abre qualquer portal" genérico e robusto ao mesmo tempo.** O SIGA exige uma sessão browser autenticada por certificado A1, com Bearer capturado em memória. Qualquer mediação remota que tente replicar isso fora do agente local quebraria o isolamento e o rate limit por IP.

---

## 1. Visão e escopo da API reverse SIGA

### 1.1 O que a API coleta (prioridade máxima)

A API é a **fronteira única** entre o app e o portal SIGA. Ela coleta, em ordem de prioridade:

1. **Chaves de acesso (44 dígitos)** por competência (mês), modelo (55/65) e direção (SAIDA/ENTRADA). É o produto principal — sem chave, não há XML.
2. **Indicadores agregados** (oráculo de conciliação: qtd/valor por mês × tipo × situação). Nunca fonte de chaves; usado para detectar lacunas.
3. **Resumos de eventos** (`/resumos/eventos`) por mês.
4. **Downloads assíncronos** da fila `/api/v1/solicitacoes`: criação, polling de status, download em base64 (XLSX/JSON/XML).
5. **Listagem por documento** (`/documentos-fiscais/{modelo}`) com paginação, quando disponível.
6. **Status da solicitação** (SOLICITADO → concluído/erro) e metadados (expiração 2 dias, nome do arquivo, CNPJ base).
7. **Diagnósticos e contagens** (chaves únicas, duplicadas, rejeitadas, canceladas, denegadas, XMLs importados).

### 1.2 Portais e fontes envolvidos

| Fonte | Papel | Status |
|---|---|---|
| SIGA SEFAZ-CE (`siga.sefaz.ce.gov.br`) | Fonte de chaves (JSON + XLSX assíncrono) | Ativo, calibrado parcialmente |
| SVRS Portal DF-e (`dfe-portal.svrs.rs.gov.br`) | XML por chave (mTLS com A1) | Ativo, limite 10/h por IP |
| Distribuição DF-e (SEFAZ) | Entrada (destinatário), NSU | Ativo |
| Portal NF-e-CE (captcha) | Desligado em produção | `enablePortalCe: false` |
| SIGET/DT-e | Removido | Fora do escopo |

### 1.3 Fora do escopo

- NFS-e (chave não tem 44 dígitos).
- CT-e/MDF-e (parcial, serviços próprios).
- Resolução automática de captcha/termo/DAE.
- Importação manual de XML/ZIP (caminho separado, não via API).
- Endpoints oficiais da SEFAZ além dos já mapeados (não inventar).
- A3/token/HSM/PKCS#11 (não suportados hoje).

### 1.4 Endpoints reverse-engineered já mapeados (não inventar novos)

Todos os endpoints abaixo vêm do bundle público da SPA (`main-QYO5RRLQ.js`) e da calibração em `knowledge/siga-calib-gaps.md`. A API interna apenas **encapsula** estes; não cria rotas oficiais.

| Método | Rota | Uso |
|---|---|---|
| `GET` | `/api/v1/unidades/{cnpj-14d}/documentos-fiscais/{nf-e\|nfc-e}` | Listagem por documento (paginada) |
| `GET` | `/api/v1/unidades/{cnpj}/documentos-fiscais/{nf-e\|nfc-e}/resumos/eventos` | Resumo/indicadores por mês |
| `POST` | `/api/v1/unidades/{cnpj}/documentos-fiscais/{nf-e\|nfc-e}/download` | Solicita exportação (XLSX/JSON/XML), body `{descricao}` |
| `POST` | `/api/v1/unidades/{cnpj}/documentos-fiscais/{modelo}/download?formato-arquivo=...` | Exportação com formato (modelo = slug `nf-e`/`nfc-e`) |
| `GET` | `/api/v1/solicitacoes?sort=criacao,desc&size=200` | Fila de solicitações |
| `GET` | `/api/v1/solicitacoes/{id}/download` | Download do blob (base64) |

Parâmetros nomeados: `formato-arquivo`, `dat-referencia` (AAAA-MM), `tipo-operacao` (`SAIDA`/`ENTRADA`), `papel-operacao` (EMITENTE/DESTINATÁRIO, rótulo de UI), `resultado-processamento`, `grupo-cfop`, `size`, `page` (1-based, default 10), `sort=datEmissao,desc`.

Regras duras:
- `tipo-operacao` real = `SAIDA`/`ENTRADA` (valores `EMITENTE`/`EMISSOR` geram HTTP 400).
- CNPJ no path da API = 14 dígitos (formatado quebra a rota; a rota da SPA usa formatado).
- `dat-referencia` obrigatório na prática (a SPA sempre envia).
- Bearer nunca persistido, nunca logado, nunca enviado a serviço externo.

---

## 2. Arquitetura proposta

### 2.1 Diagrama textual do fluxo (terminal → autenticação → permissão → reserva → execução → log → devolução)

```
[Terminal/Renderer]
        │
        ▼
[API Gateway interno]  ── IPC (dfe:saidas:sigaRunNow) / HTTP loopback (Bearer de sessão local)
        │
        ▼
[Auth & Permissão]  ── módulo DF-e ativo? cofre desbloqueado? mandato da empresa? (podeAgir)
        │
        ▼
[Reserva de recurso]  ── lease de empresa (TTL 10 min) + lease de certificado (fencing token)
        │                      + orçamento SVRS/SEFAZ (débito atômico condicional)
        ▼
[Execução]  ── createSigaSessaoFonte → sessão invisível → garantirToken (Bearer)
        │            → obterMes (JSON itens / XLSX assíncrono) → parseSigaItens/parseSigaXlsx (fail-closed)
        │            → enqueue em dfe_chave_jobs (idempotente)
        ▼
[Log & Auditoria]  ── eventos estruturados + appendAuditEvent (cadeia por hash) + dfe:progress (SSE/WS)
        │
        ▼
[Devolução do resultado]  ── { ok, status, contagens, porEmpresa } → renderer + dashboard
        │
        ▼
[Liberação]  ── fonte.encerrar(companyId) + liberação de lease + (sucesso) registrarSucesso na recuperação
```

Fail-closed em qualquer etapa: se a fonte não existir, responde `não-calibrada`; se o certificado faltar, `siga-certificado-ausente`; se o Bearer não aparecer, não chama a API.

### 2.2 Componentes e camadas

```
┌─────────────────────────────────────────────────────────────────────┐
│  Camada de Apresentação (Renderer / Next.js)                        │
│  Central de Notas, dock "Buscar novas notas", painel de autonomia   │
└──────────────────────────────┬──────────────────────────────────────┘
                               │ IPC / HTTP loopback (contratos Zod)
┌──────────────────────────────▼──────────────────────────────────────┐
│  API Gateway interno (main)                                         │
│  - validação de payload (Zod), autorização por módulo/empresa       │
│  - rate limit de chamadas de UI (anti-spam)                         │
└──────────────────────────────┬──────────────────────────────────────┘
                               │
┌──────────────────────────────▼──────────────────────────────────────┐
│  Serviços de domínio (main)                                         │
│  ├── SigaSessaoFonte (sessão invisível + Bearer)                    │
│  ├── SigaApiClient (tipado, Zod) — fronteira única do contrato SIGA │
│  ├── DfeSigaAutomatica (planejar/processar competências)             │
│  ├── DfeChaveRecovery (fila por chave + SVRS)                       │
│  ├── Orquestrador (shadow/on, especialistas, budget, lease)          │
│  └── DfePortalConsumo / limite SVRS (orçamento durável)             │
└──────────────────────────────┬──────────────────────────────────────┘
                               │
┌──────────────────────────────▼──────────────────────────────────────┐
│  Persistência (SQLite + repositórios)                               │
│  dfe_siga_competencias, dfe_chave_jobs, dfe_portal_consumo,         │
│  dfe_siga_recuperacao, dfe_coleta_casos/eventos, dfe_leases,        │
│  dfe_orcamentos, sessions, audit (append-only, hash chain)          │
└──────────────────────────────┬──────────────────────────────────────┘
                               │
┌──────────────────────────────▼──────────────────────────────────────┐
│  Infra de sessão e certificado                                      │
│  SessionManager (partição persist:, show:false, background:true)     │
│  Cofre (AES-256-GCM + DPAPI) — A1/PFX, nunca exportado             │
│  createMtlsFetch (mTLS, pool ≤ 5 sockets)                           │
└──────────────────────────────┬──────────────────────────────────────┘
                               │
                       [Portais SEFAZ/SVRS]
```

### 2.3 Isolamento por empresa/certificado

- **Partição isolada**: `persist:<clientId>:<certificateId>`; uma sessão por empresa+certificado.
- **Certificado é a raiz** do lease (matriz/filial podem compartilhar A1); fencing token impede ação de lease expirado.
- **Ordem de lock**: certificado → partição de sessão → empresa → caso. Todas as lanes e disparos manuais passam pelo despachante.
- **Escopo de permissão**: cada sessão tem identidade (clientId), escopo (cnpjsPermitidos) e armazenamento efêmero. Sem área de transferência compartilhada, sem perfil persistente entre usuários.
- **Proveniência**: `origem` em jobs (`siga-xlsx`, `siga-xlsx-entrada`); CNPJ-âncora resolve a empresa.
- **Fail-closed de UF**: empresa sem UF=CE não coleta (nunca consulta portal errado).

### 2.4 Sessão, Bearer e token

- Sessão invisível (`show:false`, view 0×0, `backgroundThrottling:false`).
- Bearer capturado pelo main via `webRequest.onBeforeSendHeaders` (memória por partição) + hook de página v2 como fallback.
- `garantirToken`: renova proativamente a 60 s do `exp`; sem Bearer, navega para Downloads e recarrega; limpa partição até 2 vezes; falha com `siga-sessao-sem-token`.
- Token nunca persistido, nunca logado, nunca enviado a serviço externo; `mascararSegredos` remove Bearer/JWT/cookies de qualquer diagnóstico.

### 2.5 Fila, worker e orquestrador

- **Fila de competências** `dfe_siga_competencias`: 1 linha por `(company, modelo, competencia, tipo_operacao)`. Status: `pendente`, `executando`, `concluido`, `parcial`, `sem-dados`, `erro`, `cancelado`.
- **Fila de chaves** `dfe_chave_jobs`: 1 linha por `(company, chave_acesso)`, idempotente.
- **Worker SIGA**: tick 6 h, boot 60 s, até 6 empresas/tick, single-flight, timers `unref`.
- **Worker portal**: tick 2 min, lanes seriais (chave → status), até 10 chaves/tick.
- **Orquestrador**: `off`/`shadow`/`on`. Em `on`, SIGA só planeja (`somentePlanejar`), lanes antigas desligadas, despachante assume.
- **Prioridade da coleta**: a coleta de chaves (SIGA) tem prioridade 0 sobre status check e reconciliação. O orçamento por dimensão reserva cota mínima para coleta; status só usa excedente.

### 2.6 Capacidade e disponibilidade

- Sessões concorrentes consomem RAM/CPU e podem exigir licenças de sessão do portal. Dimensionar por pico, não por média.
- Máquina central é servidor: UPS, backup, monitoramento (quando houver serviço central).
- Teto global de sessões no SessionManager; fechamento por ociosidade.
- Se o serviço central cair, o agente local **não** degenera para "modo livre" com certificado local: falha fechado (sem mandato = sem ação).

---

## 3. Contratos da API

### 3.1 Superfície atual (IPC) — manter como canônica

| Canal | Direção | Payload |
|---|---|---|
| `dfe:saidas:sigaRunNow` | renderer → main | `{ companyId?, modelos?: ['55'\|'65'], periodoIni?, periodoFim? }` (AAAA-MM) |
| `dfe:saidas:status` | renderer → main | `{ companyId? }` |
| `dfe:progress` | main → renderer | `{ origem, ...resumo }` (SSE/WS) |
| `dfe:orquestrador:autonomia` | renderer → main | snapshot agregado (somente leitura) |
| `dfe:orquestrador:controles` | renderer → main | pausa global/por empresa, modo por empresa |

### 3.2 API HTTP loopback proposta (para integração externa controlada)

Base: `http://127.0.0.1:<porta>/api/v1/internal/dfe` (porta efêmera, token de sessão local rotacionado a cada boot; nunca exposta em rede).

| Método | Rota | Descrição | Prioridade |
|---|---|---|---|
| `POST` | `/coleta/siga/run` | Dispara coleta (companyIds, modelos, período) | 0 (coleta) |
| `GET` | `/coleta/siga/status` | Competências, fila, janela SVRS, ledger | 1 |
| `GET` | `/coleta/siga/progress` | SSE de progresso | 1 |
| `POST` | `/coleta/siga/reabrir` | Reabre competência `sem-dados` | 1 |
| `GET` | `/certificados?companyId=` | Lista certificados vinculados (sem material) | 2 |
| `GET` | `/sessoes?visible=true` | Sessões visíveis (sem token) | 2 |
| `GET` | `/auditoria/dfe?desde=` | Eventos de auditoria (hash chain) | 2 |

### 3.3 Payloads

**Request `POST /coleta/siga/run`:**
```json
{
  "companyIds": ["uuid-empresa"],
  "modelos": ["55", "65"],
  "periodoIni": "2026-01",
  "periodoFim": "2026-12",
  "origem": "manual"
}
```

**Response 200:**
```json
{
  "ok": true,
  "status": "ok",
  "processados": 12,
  "concluidos": 8,
  "parciais": 2,
  "erros": 1,
  "semDados": 1,
  "adiadas": 0,
  "chaves": 1432,
  "enfileiradas": 1380,
  "proximaEm": "2026-12-27T03:00:00.000Z",
  "porEmpresa": [
    {
      "companyId": "uuid",
      "cnpj": "54509552000159",
      "status": "ok",
      "chaves": 402,
      "enfileiradas": 390,
      "erro": null
    }
  ]
}
```

**Status `não-calibrada` (sem fonte):**
```json
{ "ok": true, "status": "não-calibrada", "processados": 0, "porEmpresa": [] }
```

### 3.4 Códigos de erro (união `SigaCodigoErro`)

| Código | Classe | Significado |
|---|---|---|
| `siga-certificado-ausente` | CERTIFICADO | Empresa sem certificado vinculado |
| `siga-nao-contribuinte` | CONTRATO | Empresa ausente na seleção do SIGA |
| `siga-sessao-sem-token` / `siga-sessao-nao-autenticada` | SESSAO | Sem Bearer ou sem login |
| `siga-sessao-timeout` / `siga-contribuinte-nao-abriu` | SESSAO | Receita/rota não concluída |
| `siga-lista-falhou` | TRANSIENTE | Fila de downloads indisponível |
| `siga-exportacao-falhou` | TRANSIENTE | POST recusado |
| `siga-solicitacao-duplicada` | CONTRATO | 409 sem pedido correspondente |
| `siga-solicitacao-sumiu` / `siga-solicitacao-falhou` | TRANSIENTE | Pedido cancelado/erro |
| `siga-download-timeout` | TRANSIENTE | Arquivo não pronto no prazo |
| `siga-exportacao-e-itens-falharam` | TRANSIENTE | Exportação e listagem falharam |
| `siga-contrato` | CONTRATO | Resposta fora da forma (Zod) |
| `UNAVAILABLE` | — | Módulo desligado ou sem sessões (IPC) |
| `CERTIFICADO_AUSENTE` | — | Sem certificado vinculado |
| `SESSAO_BLOQUEADA` | — | Lease ocupado |

Códigos HTTP internos: `200` ok, `400` payload inválido, `401` token de sessão local inválido, `409` operação em andamento (lease ocupado), `429` rate limit de UI, `503` módulo desligado/cofre bloqueado.

### 3.5 Idempotência

- `planejarCompetenciasSiga` é idempotente: `ensure` não reabre linha existente.
- `enqueue` de chave: chave ativa = duplicata; em espera/erro reabre só com `reabrir: true`; `baixado` permanece.
- `claim` da competência é compare-and-set (`executando`); outra lane não reivindica.
- Re-disparo da mesma coleta dentro do lease retorna `409` com o estado atual, sem duplicar trabalho.

### 3.6 Paginação

- **SIGA (interno do client)**: variantes `100/1-based`, `50/1-based`, `10/1-based`, `10/0-based`, na ordem; para nas respostas 401/429/503. Teto `maxPaginasItens = 50`.
- **API interna**: cursor baseado em `competencia`/`companyId` + `limit` (default 50, max 200). Resposta inclui `nextCursor` e `hasMore`.

### 3.7 Período

- Formato `AAAA-MM`. `periodoIni ≤ periodoFim`. Teto `MAX_MESES_PLANO = 240`. Nunca competência futura. Mês corrente nunca fecha como `concluido` (sempre `parcial`, reconsulta no dia seguinte).

---

## 4. Concorrência, lease, rate limit e orçamento

### 4.1 Lease de empresa e certificado

| Recurso | TTL | Renovação | Fencing |
|---|---|---|---|
| Empresa (`withCompanyLease`) | 10 min | Após cada mês processado | Sim (token) |
| Certificado (raiz) | Durável | Heartbeat | Sim (token) |
| Partição de sessão | Por sessão | — | Serializado por partição |

- Dois usuários usando o mesmo certificado ao mesmo tempo derrubariam a sessão um do outro: o lease serializa. Tentativa concorrente recebe `409 SESSAO_BLOQUEADA` ou "empresa ocupada por outra coleta".
- `recoverStale`: linhas `executando` com lock vencido voltam a `pendente` e consomem tentativa.

### 4.2 Rate limits

| Dimensão | Limite | Observação |
|---|---|---|
| SVRS por IP | 10/h (conservador; real ~1/h após bloqueio) | Durável em `dfe_portal_consumo`, sobrevive a reinício; circuit breaker no processo; escalonamento de bloqueio 1→2→4→6 h. |
| SEFAZ `consSitNFe` por CNPJ | 18/h | Compartilhado com a coleta; backoff 656. |
| SIGA (sessão) | Sem limite publicado; throttling por sessão invisível | 401/429/503 param as variantes de paginação. |
| UI → API interna | 10 req/min por origem | Anti-spam; coleta não é bloqueada por isso (fila). |

### 4.3 Orçamento e priorização (coleta máxima)

- Orçamento por dimensão separada (SEFAZ por CNPJ, SVRS por IP, sessão SIGA, certificado, empresa) — um contador por dimensão, não um governador que conflaciona.
- Débito atômico condicional antes de cada chamada externa.
- **Reserva de cota para coleta**: a coleta de chaves (SIGA) tem prioridade 0 e reserva mínima de orçamento; status check e reconciliação só usam excedente.
- Fair share por empresa: nenhuma empresa monopoliza a janela SVRS.
- Aging: jobs antigos sobem de prioridade.
- Quando o portal está bloqueado (`portalBloqueadoAte`), a lane de chaves pausa (retorna sem claim) e `dueWhere` não coloca job bloqueado com lock futuro no topo.
- Semáforo global por IP (`proximaConsultaSvrsPermitida`): intervalo 61–70 min (jitter determinístico por IP), dominado pelo bloqueio durável quando maior.

### 4.4 Concorrência entre máquinas (futuro)

Se houver mais de um agente, o lease de certificado deve ser **distribuído** (Postgres/Redis) com fencing token. Hoje é em processo/SQLite (instância única). Documentar como limitação.

---

## 5. Resiliência

### 5.1 Retry e backoff

| Escopo | Backoff |
|---|---|
| Competência SIGA | 5 min, 15 min, 1 h, 6 h |
| Job de chave (tentativa) | 1 h, 4 h, 12 h, 24 h, 72 h |
| SVRS bloqueio | 1 h → 2 h → 4 h → 6 h (teto) |
| SEFAZ 656 | 1 h (nunca encurta bloqueio existente) |
| Sessão (recuperação) | L1 5 min → L2 15 min → L3 1 h/6 h → L4 6 h |

### 5.2 Recuperação de sessão (L0–L4)

- L0 pré-voo: verificar Bearer antes de chamar API.
- L1 renovar: renovar token proativamente.
- L2 reiniciar partição: `limparArmazenamento` (serializado por partição, orçamento 2/h em background).
- L3 reciclar: reabrir sessão nova com backoff.
- L4 estacionar: empresa parada, requer intervenção ou tempo.

Sessão `manual`/`error` de worker é recuperável automaticamente (até 2 recuperações duras); depois, falha com `siga-sessao-sem-token` (retentável), nunca 401 garantido.

### 5.3 Captcha, termo e DAE

- **Nunca** resolvidos automaticamente (invariante I4). Captcha estaciona o job como `requer_humano` (`cstat: captcha-svrs`), interrompe o lote e só retoma por ação explícita na Central ("Resolver no portal" ou importação manual de XML).
- Termo/DAE: política conservadora do driver (só diálogos seguros; nunca aceita termo).
- Captcha novo durante resolução manual: segue na mesma sessão.

### 5.4 Bloqueio de IP (SVRS)

- Janela durável `dfe_portal_consumo` (sobrevive a reinício).
- Circuit breaker no processo.
- Escalonamento 1→2→4→6 h.
- Lane pausa enquanto bloqueado; job `bloqueado` usa o bloqueio real como `next_retry_at`.
- `emBackoff` lido **antes** da chamada (retentar dentro da janela zeraria a contagem).

### 5.5 Circuit breaker por dimensão

- Por dimensão (SEFAZ, SVRS, sessão, certificado, empresa): abre após N falhas consecutivas, meio-aberto após janela, fecha em sucesso.
- Um 429/503/timeout não derruba o worker: marca a dimensão e reagenda.

### 5.6 Fail-closed (não negociável)

- Sem fonte derivada das sessões → `não-calibrada`, sem chaves.
- Sem certificado → `siga-certificado-ausente`.
- Sem Bearer comprovado → não chama a API (`siga-sessao-sem-token`).
- Status desconhecido da solicitação SIGA → `desconhecida`, aguarda até timeout (nunca baixa arquivo possivelmente incompleto).
- Situação do XLSX não grava status terminal sobre documento existente.
- Se o serviço central cair → agente local não entra em "modo livre"; sem mandato = sem ação.

---

## 6. Observabilidade

### 6.1 Logs e métricas

- Eventos estruturados: `dfe.siga_automatica.tick`, `.empresa`, `.nao_contribuinte`, `.failed`, `dfe.siga_competencias.lote`, `.recuperacao`, `.falhou`, `dfe.siga.renovacao_sso`, `.sem_token`.
- Logs trazem `companyId`, contagens, mensagens mascaradas; **nunca** Bearer, cookie, URL com `session_code` ou chave completa.
- Diagnóstico de token expõe apenas contadores e expiração.
- Métricas: chaves/min, taxa de sucesso por empresa, MTTR por classe (p50/p90, janela 30 dias), orçamento por dimensão reconciliado, censo aberto por fingerprint, motivos de estacionamento.

### 6.2 Auditoria

- `appendAuditEvent` com encadeamento por hash (append-only, triggers no banco).
- Eventos: `dfe.siga_competencias` (resumo do lote), `dfe.siga_coleta_manual` (status, modelos, período, contagens), `dfe.siga_veredito_sem_contribuinte`, eventos do orquestrador (`dfe_coleta_eventos`).
- Auditoria nunca bloqueia o worker (falha capturada no ponto de chamada).

### 6.3 Dashboard em tempo real

- Canal `dfe:progress` (SSE/WS) com estado do **próprio serviço que executa a ação** (não inferência).
- Painel de autonomia (somente leitura): K3 limbo, K4 duplicidade, K6 MTTR, K7 orçamento, K8 429/403, censo por fingerprint.
- Mostrar máquina, usuário e recurso em uso em tempo real é viável, mas o estado deve vir do serviço executor.

---

## 7. Roadmap em fases

| Fase | Entregável | Critério de aceite |
|---|---|---|
| **F0 — Contratos** (parcial) | Cliente tipado `siga-api-client.ts` + Zod; códigos `SigaCodigoErro`; modelo↔slug exaustivo | Typecheck verde; 0 cast confiado; contrato documentado |
| **F1 — API interna estável** | HTTP loopback + contratos Zod; docs de endpoints; validação de payload | Chamada externa controlada funciona; 401/409/429 corretos; sem segredo em log |
| **F2 — Orquestrador on** | Budget por dimensão, lease com fencing, especialistas ligados; lanes antigas desligadas em `on` | Soak multi-tick verde; 100% resolvido em cenário saudável; limbo medido a cada tick |
| **F3 — Concorrência multi-empresa/certificado** | Lease distribuído (se multi-máquina), fair share, aging | Duas empresas simultâneas não derrubam sessão; orçamento respeitado |
| **F4 — HSM/PSC (futuro)** | Cofre migrado para HSM/PSC; contratos inalterados | Chave nunca sai do cofre; auditoria prova |
| **F5 — Calibração ao vivo** | Probe autenticado; layout XLSX real; gatilho de captcha | 1 chave 55 + 1 chave 65 com XMLDSig válido; GO com ressalvas |

Critérios transversais: suíte de testes verde; `npm run verify` verde; nenhuma regressão de fail-closed; segredos fora de todo sink.

---

## 8. Riscos e mitigações

| Risco | Impacto | Mitigação |
|---|---|---|
| Bloqueio de IP SVRS (~1/h real) | Vazão baixa (dias/semanas para milhares) | Priorização da coleta; pausa durável; escalonamento; exportação do emissor/SIGA para próprias; SVRS só no resíduo |
| Sessão SIGA `manual` (desafio humano) | Empresa parada | Autorrecuperação L0–L4; estacionar sem pedir ao usuário; re-login oculto |
| Receita SIGA antiga não curada | 0 chaves (verificado em prod) | `seedRevision` incrementado; cura no boot; monitorar veredito |
| Captcha no portal SVRS | Job estacionado | `requer_humano` + retomada explícita; resolução dentro do app via sessão visível única |
| Concorrência no mesmo certificado | Sessão derrubada | Lease com fencing; fail-closed; 409 |
| Status desconhecido do SIGA | Arquivo incompleto baixado | `desconhecida` fail-closed; aguarda timeout |
| Indicadores tratados como fonte de chaves | Falsos positivos de cobertura | Regra: Indicadores nunca é fonte de chaves |
| Serviço central cair → modo livre | Vazamento de certificado | Fail-closed; sem mandato = sem ação |
| Rate limit de UI spammando coleta | Sobrecarga | Rate limit de UI; coleta via fila, não síncrona |
| Persistência de Bearer/cookie | Vazamento de segredo | Memória por partição; `mascararSegredos`; nunca em banco/log |

---

## 9. O que NÃO fazer (limites)

1. **Não** usar Terminal/RDP genérico como fonte de certificado ou sessão SIGA.
2. **Não** compartilhar segredos (Bearer, cookie, PFX, partição) entre usuários/máquinas/serviços.
3. **Não** permitir área de transferência compartilhada ou perfil persistente entre usuários.
4. **Não** degenerar para "modo livre" com certificado local se o serviço central cair (fail-closed).
5. **Não** auto-resolver captcha, termo ou DAE.
6. **Não** inventar endpoints oficiais da SEFAZ; usar apenas os reverse-engineered mapeados.
7. **Não** persistir Bearer/JWT/cookie em banco, log ou arquivo.
8. **Não** confiar em status desconhecido da solicitação SIGA (fail-closed).
9. **Não** tratar a planilha de Indicadores como fonte de chaves.
10. **Não** promover `resNFe` a documento completo (nunca).
11. **Não** exceder o rate limit do SVRS; não "testar" o desbloqueio.
12. **Não** desligar o fail-closed em nenhuma etapa (sem fonte, sem certificado, sem Bearer).
13. **Não** executar coleta síncrona bloqueando a UI; sempre via fila/worker.
14. **Não** compartilhar o mesmo A1 entre empresas sem lease (matriz/filial só com lease de certificado).

---

## 10. Informações a confirmar (perguntas)

Para fechar a capacidade e o desenho final, confirmar:

1. **Quantos usuários simultâneos** operarão a coleta (1 operador vs. equipe)?
2. **Quais portais além do SIGA/SEFAZ-CE** precisam ser cobertos (outras UFs, portal nacional)?
3. **Tipo de certificado**: apenas A1/PFX (hoje) ou A3/HSM/PSC no futuro?
4. **É permitido integrar por API externa** (serviço central) ou a coleta deve permanecer 100% local?
5. **SLA de coleta**: quantas notas/dia é "aceitável" dado o limite SVRS (~240/dia/IP)?
6. **Multi-máquina**: haverá mais de um agente compartilhando certificado/IP?
7. **Retenção LGPD**: por quanto tempo manter XLSX bruto, partição e logs?

---

## 11. Referências

- `docs/FLUXO_COLETA_SAIDA_SIGA.md` — fluxo completo de coleta de saída.
- `knowledge/clientes-tipados-siga-svrs.md` — clientes tipados SIGA/SVRS.
- `knowledge/portal-siga-ce-nfe-chaves.md` — portal SIGA CE e NF-e por chave.
- `knowledge/orquestrador-coleta-saida.md` — orquestrador autônomo.
- `knowledge/siga-calib-gaps.md` — calibração da fonte SIGA.
- `knowledge/siga-bearer-ciclo.md`, `siga-fonte-token.md` — ciclo do Bearer.
- `electron/main/dfe/siga-api-client.ts` — cliente tipado.
- `shared/builtins.ts` — builtin `builtin-siga-sefaz-ce`.
- ADR 0023 — orquestrador autônomo da coleta de saída.

---

## 12. Entregáveis dos especialistas (consolidação do fluxo agêntico)

Este plano foi arquitetado em fluxo agêntico (orquestrador + subagentes especialistas). Os
capítulos abaixo são autoritativos para seus respectivos domínios e não duplicam o conteúdo
deste documento — apenas o complementam.

| Especialista | Artefato | Domínio autoritativo |
|---|---|---|
| Arquitetura (terminal controlado) | `docs/PLANO_API_REVERSE_SIGA_DFE_2026-12-27.md` (este) | Arquitetura, contratos, concorrência, resiliência, roadmap |
| Certificados e portais governamentais | `docs/estudos/PLANO_API_REVERSE_SIGA_CERTIFICADOS_PORTAIS.md` | A1/PFX, cofre, mTLS, sessão SIGA/Keycloak, isolamento por cliente+certificado, riscos de procuração, critérios de aceite, perguntas jurídicas |
| Segurança e auditoria | `docs/estudos/SEGURANCA_AUDITORIA_SIGA_REVERSE_API.md` | Threat model (STRIDE), 22 controles priorizados (16 P0), proteção de credenciais, rate limiting/anti-abuso, integridade, LGPD/retenção, campos de auditoria gap, go/no-go de segurança |
| QA e compliance | `docs/qa/QA-COMPLIANCE-API-REVERSE-SIGA.md` | 5 camadas de teste, 40 cenários críticos (QA-REV-001..040), critérios de saída piloto/produção, matriz de rastreabilidade 15 requisitos, gaps de não-teste |
| UX (terminal controlado) | `design/ux/coleta-saida-siga-operador.md` | Fluxos do operador, comunicação de representação, invisibilidade de sessões, kiosk, dashboard de uso, critérios de aceite UX |

Pontos-chave consolidados dos especialistas:

- **Certificados/portais:** apenas A1/PFX exportável (A3/HSM fora de escopo); Bearer capturado
  da SPA (nunca de scripts próprios); limite de 15 sessões simultâneas por contribuinte (RFB)
  exige reserva/fila, não concorrência livre; procuração no SIGA a confirmar com jurídico/AC.
- **Segurança:** 16 controles P0 bloqueantes para piloto (allowlist mTLS, teto de download, parser
  XLSX fail-closed, situação não terminal, lease por certificado durável, auditoria append-only com
  autoria, proveniência nos jobs, rate limit único por IP + breaker). Gaps explícitos:
  `actor_auth_method`, `protocolo_do_portal`, `origin_ip`.
- **QA:** NO-GO para produção hoje; GO COM RESSALVAS para piloto após QA-REV-001..040 verdes,
  calibração de 1 chave 55 + 1 chave 65 com XMLDSig válido e soak 72 h em shadow.
- **UX:** sessões de automação nunca aparecem na UI; dashboard de uso mostra apenas máquina,
  usuário, recurso, estado, tempo e fila (nunca dados fiscais, chaves, valores ou CNPJ de terceiro);
  retenção 24 h detalhado / 90 dias agregado.

Notas duráveis no grafo de conhecimento:
`knowledge/plano-api-reverse-siga-dfe.md`,
`knowledge/siga-api-reverse-certificados-portais.md`,
`knowledge/seguranca-auditoria-siga-reverse-api.md`,
`knowledge/qa-compliance-api-reverse-siga.md`,
`knowledge/ux-coleta-saida-siga-operador.md`.

---

*Este plano é uma proposta viva. Atualizar quando a calibração ao vivo (F5) for concluída, quando o serviço central for introduzido, ou quando qualquer artefato especialista for revisado.*