# Orquestrador autônomo da coleta de saída

> **Status:** proposta · **Data:** 19/12/2026 · **Público:** arquitetura, segurança, QA e
> produto · **Fonte de verdade:** `electron/main/dfe/`
>
> Decisão registrada no [ADR 0023](../adr/0023-orquestrador-autonomo-coleta-saida.md).
> A fundação e o orquestrador foram implementados em 19/12/2026; o app roda em modo
> `shadow` por padrão (`AURUMBIT_ORQUESTRADOR=off|shadow|on`).

Avalia onde a coleta de XML de saída ainda depende de humano e projeta um orquestrador
durável que despacha especialistas limitados para acesso robótico, correção e prova, com a
garantia de que nenhum caso fiscal fica sem próximo passo automático.

---

## 1. Objetivo e escopo

O fluxo de saída (NF-e 55 e NFC-e 65 emitidas pela empresa) deve terminar com o XML
completo arquivado, ou com um motivo auditado que o sistema tenta resolver sozinho depois.
O dono não pede, não clica e não escolhe portal: o sistema escolhe a fonte, respeita o
limite real de cada uma e retoma o que faltar.

Fora de escopo: entrada por distribuição DF-e (já funciona), NFS-e e a importação manual de
XML/ZIP, que continua disponível como reserva humana e não faz parte do fluxo automático.

Metas mensuráveis:

| Indicador | Meta |
| --- | --- |
| Notas de saída do período com XML completo em 30 dias (denominador = oráculo) | ≥ 99% |
| Casos sem próximo passo automático por mais de 24 h | 0 |
| Empresa-dias estacionada por captcha/desafio anti-bot | ≤ 2, nunca mais de 7 dias por empresa |
| Duplicidade de documento, job ou XML ao rodar duas vezes | 0 |
| Bloqueio de IP no Portal SVRS provocado pelo próprio uso | 0 |
| Captcha resolvido automaticamente | 0 (nunca) |
| Erros não mapeados sem registro no censo | 0 |

A coorte do primeiro indicador é a nota emitida no período, medida em D+30, excluindo
canceladas e denegadas (resolvem por status). Métrica não é promessa: antes de sustentar a
meta de 99%, um teste de simulação com os limites reais (10 consultas/h por IP no SVRS,
18 consultas/h por CNPJ, uma sessão por certificado) precisa provar que ela é alcançável no
prazo e com o volume real por fonte irredutível. Se não for, a meta é ajustada com o dono
ou a fonte muda; o número não fica no documento sem lastro.

Cada indicador tem uma consulta definida sobre o banco, um snapshot diário e um alerta.
“Mapeado”, para efeito do último indicador, significa que o fingerprint do censo tem
triagem decidida: regra nova com teste, ou descarte justificado.

---

## 2. Avaliação do fluxo atual

A coleta de saída já tem peças fortes: fila durável por competência, sessão SIGA oculta,
download mTLS no Portal SVRS, ingestão com XMLDSig obrigatório, verificação de status por
`NFeConsultaProtocolo4` e orçamentos anti-656. O que impede a autonomia não é falta de
peça; é o conjunto de estados em que o sistema para.

### 2.1 Onde a coleta de saída ainda depende de humano

| Estágio | Estado atual | Evidência | O que exige do humano |
| --- | --- | --- | --- |
| Sessão SIGA | Sessão termina em `manual`/`error` (captcha, 2FA ou desafio anti-bot) e a coleta desiste | `electron/main/dfe/dfe-siga-sessao-fonte.ts:680-687`, `electron/main/sessions/manager.ts:1474-1504` | Concluir o desafio na janela revelada |
| Sessão SIGA | Timeout de autenticação (120 s) sem retomada | `dfe-siga-sessao-fonte.ts:560,660-696` | Investigar SSO, certificado ou portal |
| SSO expirado | Renova por reload, reconduz pelo certificado e limpa a partição; se nada emitir Bearer, o mês vira `erro` | `dfe-siga-sessao-fonte.ts:569-658` | Intervir na sessão ou no certificado |
| Condução | Bloqueios `captcha`, `termo`, `sessao-expirada` fazem o driver desistir | `siga-driver.ts:205-230` | Resolver no portal |
| Certificado | Sem e-CNPJ vinculado, expirado ou sem PFX: `siga-certificado-ausente`, `sem-certificado`, erro com backoff | `dfe-siga-sessao-fonte.ts:1117-1123`, `dfe-chave-recovery.ts:276-285`, `dfe-transport.ts:83-95` | Importar, renovar ou vincular certificado |
| Cofre | Bloqueado: toda lane faz skip e espera | `dfe-portal-worker.ts:79`, `dfe-chave-recovery.ts:133`, `dfe-status-runner.ts:110` | Desbloquear o cofre |
| Cadastro | UF≠CE, PJ inativa, documento inválido: empresa sai do tick em silêncio | `dfe-siga-automatica.ts:141-148` | Corrigir o cadastro |
| Âncora | Sem CNPJ-âncora: competência em `erro` com backoff | `dfe-siga-competencias-runner.ts:181-201` | Vincular certificado ou CNPJ |
| Fonte SIGA | Não calibrada: tick não roda, fail-closed | `dfe-siga-coleta.ts:29-37,154` | Calibrar o contrato da SPA |
| Teto de tentativas | `dfe_chave_jobs` para em `erro` (5) ou `nao_encontrado` (3); `dfe_portal_jobs` para em 5; portal `captcha` sem teto | `dfe-chave-recovery.ts:92-100,465-499`, `dfe-portal-download.ts:35-39,364-377` | Investigar `lastError` e reenfileirar |
| Limbo antigo | Portal CE desligado; jobs em `captcha`/`erro` só migram 5 por tick | `electron/main/index.ts:575-584`, `dfe-chave-recovery.ts:515-545` | Nenhum direto, mas o limbo só esvazia aos poucos |
| Divergência | Local × SEFAZ divergente só vira contador e `logger.warn` | `dfe-status-runner.ts:322-342` | Revisar o acervo |
| UI | Recuperação exige Retry/Cancelar por chave; importação e “Buscar novas notas” são manuais; conferência afirma “Nada a fazer agora” mesmo quando o motivo é captcha ou erro terminal | `src/components/dfe/dfe-recovery-dialog.tsx:449-481`, `dfe-conferencia-coleta-dialog.tsx:175-180` | Decidir por cada item |

### 2.2 Casos sem próximo passo

Estes estados não têm retomada automática nem prazo: são o limbo que a autonomia precisa
eliminar.

- `dfe_chave_jobs`: `erro` sem `next_retry_at` após 5 tentativas; `nao_encontrado` após 3;
  estados de espera longa que somem da fila após 30 tentativas
  (`repositories/dfe-chave-jobs.ts:285-326`).
- `dfe_chave_jobs`: crash-loop recuperado 5 vezes vira terminal com `nextRetryAt` nulo
  (`repositories/dfe-chave-jobs.ts:353-384`).
- `dfe_portal_jobs`: `captcha` volta a cada 6 h para sempre; job `erro` no fim do teto fica
  morto na prática.
- `dfe_siga_competencias`: `erro` retenta indefinidamente (sem teto), e crash em
  `executando` volta para `pendente` para sempre (`repositories/dfe-siga-competencias.ts:129-216`).
- `dfe_status_checks`: sem certificado retenta para sempre a cada 24 h; exceção de
  protocolo retenta sem teto; crash em `consultando` volta para `pendente` sem limite.
- Documento `COLETANDO` cujo job terminou sem XML: sem reaper que o devolva à fila ou o
  estacione com motivo.
- Empresa inelegível (UF, cadastro, certificado): motivo não aparece em lugar nenhum.

### 2.3 Vazão e disputa pelo mesmo certificado

Números implícitos nos tetos do código (não são medições de produção):

- **Lane de chaves: 1 chave por tick de 2 min** no app (`electron/main/index.ts:581`) —
  teto de ~30/h, e só quando o tick não é alongado pelas outras lanes em série.
- **Portal SVRS: 10 consultas/h por IP**, linha única global no banco
  (`repositories/dfe-portal-consumo.ts:13-18`) — é o teto real de XML fora da distribuição.
- **Dois regimes de orçamento para o mesmo CNPJ**: a janela durável de 18/h
  (`dfe_nsu_control.janela_inicio/janela_count`) é debitada pela completude por chave e pela
  lane de status, mas o laço NSU principal usa um contador em memória de 19 por serviço por
  ronda (`dfe-integrity-worker.ts:1408-1415`); só o backoff 656 é compartilhado. A lane de
  status pode pedir 20/tick (`dfe-status-runner.ts:116`) acima da própria cota de 18.
- **O sweep de integridade não pede o lease da empresa** (`dfe-company-lease.ts`): o mesmo
  A1 pode ser usado ao mesmo tempo pelo sweep NSU, pela lane de chaves, pela lane de status
  e por uma coleta SIGA. O runner de competências toma lease por empresa; o sweep o ignora.
- **Disparos manuais furam os leases**: `sigaRunNow` não valida cliente nem toma lease
  (`dfe-handlers.ts:1314-1390`); `portal.runNow` não tem single-flight
  (`dfe-handlers.ts:1433-1448`). `chaves.runNow` já tem lease e single-flight.
- **`dfe_chave_jobs` não tem lease de linha durável**: o claim é CAS por status; um crash
  deixa a chave em `consultando` por até 10 min (`dfe-chave-recovery.ts:93,146`).
- **SIGA: 6 empresas por tick de 6 h** com uma sessão por empresa
  (`electron/main/index.ts:599`): o ciclo sobre ~60 empresas pode levar ~60 h, e a sessão
  não tem teto global nem fechamento por ociosidade.

### 2.4 Gaps de resiliência e prova

O módulo já tem boa matéria-prima: classificação tipada de erro, backoff, janelas duráveis,
XMLDSig na ingestão de saída, idempotência por índice único e retomada após crash. O que
impede a garantia de autonomia:

- **Classificação usada por só duas lanes**: `dfe-sync.ts`, `dfe-sync-servico.ts` e
  `dfe-portal-download.ts` reimplementam ramos de cStat; `classificarHttp` não é usado.
- **Orçamento não é único**: a lane NSU não consulta `emBackoff` antes da consulta nem
  debita a janela de 18/h; CT-e/MDF-e não têm orçamento; o backoff 656 da lane NSU é
  `upsert` direto e pode encurtar um bloqueio maior gravado pela outra lane.
- **Breaker SVRS duplicado**: durável em `dfe_portal_consumo` e em memória no cliente.
- **Idempotência parcial**: `dfe_events.dedupe_key` não é único; o upsert de documento e o
  `stage` do inbox são select-then-write; item `received` do inbox não tem consumidor e a
  quarentena nunca é resolvida automaticamente.
- **Assinatura só na saída**: a distribuição e o serviço CT-e/MDF-e gravam XML sem
  verificar XMLDSig; eventos também não verificam.
- **Lease por empresa é memória**: não sobrevive a restart, expira sem renovação e é
  ignorado pelo sweep e pelas lanes de maior volume.
- **Crash-loop sem DLQ**: `recoverStale` devolve para `pendente` sem teto em portal e
  status; um job que derruba o processo nunca morre.
- **Reconciliação só loga**: achados NSU × persistidos não são persistidos nem corrigidos;
  a reconciliação de vínculo roda só no worker do portal.
- **Erros engolidos**: vários `catch` vazios apagam a falha sem métrica.
- **Concorrência de sessão**: `forceNew` a cada abertura e `limparArmazenamento` na
  partição inteira podem derrubar o SSO de outra sessão da mesma empresa+certificado e
  provocar uma tempestade de logins, gatilho de desafio anti-bot.
- **Sem prova**: faltam testes de inbox/quarentena, corrida de dedupe, crash-loop,
  assinatura na distribuição e conciliação XLSX × jobs × documentos; não há prova de ponta
  a ponta do SIGA real.

### 2.5 Causas-raiz

1. **Nenhum dono único do agendamento**: ledger, filas e lanes mantêm relógios, tentativas e
   terminais próprios.
2. **Nenhum invariante exaustivo sobre as filas**: o limbo é permitido por construção.
3. **Nenhuma prova de autonomia**: os testes provam peças, não o sistema sem humano.

---

## 3. Contrato de autonomia

### 3.1 Definição operacional

Um caso fiscal é a identidade `(empresa, ambiente, chave)` ou `(empresa, ambiente, modelo,
competência, direção)`. Em todo instante ele está em exatamente um de três estados:

1. **Resolvido** — XML arquivado, ou estado fiscal terminal com evidência (cancelada,
   denegada, inexistente com protocolo).
2. **Em andamento** — um especialista agiu e gravou o próximo passo com prazo.
3. **Estacionado** — motivo nomeado, próximo recheck agendado e nenhuma dependência do
   operador para os demais casos.

Não existe quarto estado. “Sem próximo passo” é proibido pelo banco de dados e pelo
orquestrador, não apenas por convenção.

### 3.2 Invariantes

| # | Invariante | Enforcement |
| --- | --- | --- |
| I1 | Todo caso tem próximo passo agendado e ele é executado dentro do prazo (liveness), ou terminal com evidência; toda linha não-terminal das filas tem caso ativo | Constraint + materialização total + verificador de evidência |
| I2 | Ingestão exatamente uma vez por `(empresa, chave, ambiente)` | Índice único com ambiente + hash do XML + upsert atômico |
| I3 | Status fiscal nunca regride | `dfe-status-policy.ts` como fonte única |
| I4 | Orçamento nunca estoura o limite de cada dimensão | Débito atômico condicional em um único ponto |
| I5 | Nunca captcha, termo, DAE nem nota de terceiro | Guardrails do driver e da aquisição |
| I6 | Terminal só com evidência fiscal | Validação antes de gravar + trigger de banco |
| I7 | Cobertura provada por duas fontes independentes; oráculo vazio ou defasado falha fechado | Conciliação por competência + protocolo SEFAZ |
| I8 | Mesma entrada, mesma decisão, sem relógio, RNG ou ambiente na política | Política pura com fatos injetáveis |
| I9 | Nenhum erro desconhecido é descartado e todo `catch` tem dono | Censo na mesma transação + auditoria de `catch` vazios |
| I10 | Nenhum segredo ou corpo bruto em log, evidência, censo ou stack trace | Sanitizador composto por allowlist + fuzz de canário |
| I11 | Nenhum XML (nota ou evento) entra no acervo sem XMLDSig válido, posse confirmada, chave assinada igual à gravada e DV válida; a ingestão é o único caminho de escrita | `dfe-xml-security.ts` dentro de `ingerirXmlCompletoDfe` |
| I12 | Nenhum uso de certificado fora do ponto único de reserva; só certificados explicitamente vinculados ao cliente | Lease + orçamento no despachante |
| I13 | Caso `resolvido` nunca é reaberto pelo sistema; terminal é write-once; reabertura só pelo dono, auditada | Regra do ledger + trigger |
| I14 | O detalhe da evidência é estruturado por allowlist; corpo bruto de portal nunca é persistido | Tipos fechados + sanitização |
| I15 | Toda autonomia exige mandato ativo e pode ser interrompida pelo dono (kill switch) | Configuração auditada + pausa global/por cliente |
| I16 | Toda evidência é encadeada e verificável; o verificador recomputa o hash do artefato em disco e é independente dos especialistas | Cadeia de hash + módulo separado |

### 3.3 Fronteira honesta

Autonomia não significa atravessar um desafio anti-bot. O sistema nunca resolve captcha,
nunca aceita termo e nunca paga DAE. O que ele garante:

- o que já é conhecido não depende disso: o XML de uma chave já coletada sai pelo Portal
  SVRS por certificado, sem captcha;
- o que depende disso não bloqueia o resto: a empresa é estacionada com motivo e recheck, e
  as outras empresas continuam;
- nada é perdido: quando o portal voltar a cooperar, o caso retoma sozinho.

Se o SSO morrer e exigir desafio humano, o caso fica estacionado com pendência visível e
recheck diário. Uma única autenticação visível assistida é uma decisão do dono (seção 8),
nunca um passo automático escondido.

### 3.4 Autoridade do estado

| Fato | Autoridade | Natureza |
| --- | --- | --- |
| Conteúdo fiscal (chave, emitente, status) | `dfe_documents` + `dfe-status-policy.ts` | Verdade externa, não recomputável |
| Agendamento (quando e qual especialista) | Ledger `dfe_coleta_casos` | Intenção, recomputável por replay |
| Tentativas e backoff das filas | Projeção do ledger | Derivado, nunca decidido na fila |
| Histórico de ações | `dfe_coleta_eventos` | Append-only |
| Orçamento consumido | `dfe_orcamentos` | Efeito externo, não reexecutável |
| Lease | `dfe_leases` | Processo vivo |
| Triagem de erro | `dfe_erro_censo` | Decisão versionada |

Nenhuma divergência entre essas autoridades é corrigida em silêncio: o reconciliador de
boot grava um evento de correção.

---

## 4. Arquitetura alvo: orquestrador e subagentes especialistas

### 4.1 Modelo de especialista

Um especialista é um módulo com contrato fechado, não um chatbot. Cada um tem:

- **percepção** — os fatos que lê (banco, resposta do portal, arquivo);
- **política** — quando pode agir e quando declina;
- **ação** — uma única ação limitada por ativação;
- **verificação** — como prova que a ação funcionou;
- **evidência** — o que grava para o caso.

A interface comum:

```ts
interface ContextoAcao {
  agora: Date
  prazoMs: number
  sinalAborto: AbortSignal
  lease: { token: number; certificadoId: string }
}

type Desfecho =
  | { tipo: 'resolvido'; evidencia: EvidenciaId }
  | { tipo: 'progresso'; proximoEm: string }
  | { tipo: 'aguardar'; motivo: string; proximoEm: string }
  | { tipo: 'delegar'; para: EspecialistaId; motivo: string }
  | { tipo: 'estacionar'; motivo: string; recheckEm: string }
  | { tipo: 'falha'; classe: DfeErrorClasse; erro: string }

interface Especialista {
  id: EspecialistaId
  versao: string
  podeAgir(fatos: FatosDoCaso): boolean
  agir(fatos: FatosDoCaso, contexto: ContextoAcao): Promise<Desfecho>
}
```

O especialista nunca escolhe a própria prioridade nem estoura o orçamento: recebe a
autorização e devolve um desfecho tipado. A política traduz todo desfecho em transição;
`falha` sempre tem próximo passo e `delegar` tem no máximo três saltos por ativação. Toda
exceção é convertida em `falha` pelo despachante; um especialista não pode derrubar o tick.

O especialista nunca recebe PFX nem senha: a sessão abre pelo `SessionManager`, que lê do
cofre.

### 4.2 O orquestrador

O orquestrador é o dono único do agendamento, não um servidor de IA. Ele:

1. materializa casos de forma total a partir das filas, documentos e acervo;
2. carrega fatos do caso (documento, jobs, último erro, orçamento, breaker, lease);
3. decide com uma função pura `despachar(fatos) → Despacho`;
4. reserva lease e orçamento no ponto único;
5. invoca um especialista, um por vez (despachante serial no processo, claim durável
   entre reinícios);
6. persiste o desfecho e agenda o próximo passo;
7. nunca lança: qualquer erro vira desfecho.

A materialização é total e provada: `∀ linha não-terminal de fila ⇔ caso ativo`. Um reaper
percorre as filas e, para cada linha terminal sem evidência ou parada após teto, reabre ou
estaciona com motivo nomeado. Nenhuma linha fica invisível por `listDue(maxAttempts)`.

No boot e no resume, um reconciliador compara a projeção do ledger com as filas,
documentos e eventos e emite eventos de correção. Divergência nunca é só logada.

A escolha é determinística e versionada. Uma camada opcional de diagnóstico (modelo local
ou o classificador) pode sugerir hipótese em modo `off|shadow|advisory`, no mesmo padrão da
flag lexical do reconhecimento de documentos, mas nunca executa ação fora do contrato.

### 4.3 Elenco de especialistas

| Especialista | Missão | Reaproveita |
| --- | --- | --- |
| `sessao-siga` | Abrir sessão oculta, selecionar contribuinte, manter Bearer vivo, reconduzir SSO por certificado | `dfe-siga-sessao-fonte.ts`, `siga-driver.ts` |
| `coleta-competencias` | Pedir a listagem do mês/modelo/direção, validar chaves e enfileirar | `dfe-siga-competencias-runner.ts`, `dfe-siga-coleta.ts` |
| `oraculo-conciliacao` | Ler Indicadores como esperado e comparar contagem e valor; divergência reabre só a janela faltante | `dfe-siga-xlsx.ts` (layout indicadores) |
| `aquisicao-xml` | Por chave, escolher a fonte e baixar: distribuição, SVRS, protocolo, evento | `dfe-chave-recovery.ts`, `svrs-download-xml-client.ts` |
| `reparador-sessao` | 401/403, SSO morto, sessão `manual`: reautenticar, limpar partição com lease, trocar certificado correto | `dfe-siga-sessao-fonte.ts:569-658` |
| `reparador-contrato` | Layout mudou: parse em sombra, fingerprint, quarentena, proposta de adaptação | `dfe-parser.ts`, `dfe-siga-xlsx.ts`, `dfe-inbox` |
| `censo-erros` | Fingerprint normalizado de todo erro desconhecido, agrupar, exigir triagem e regressão | novo sobre `dfe-error-classification.ts` |
| `governador-orcamento` | Reserva por dimensão (CNPJ, IP, SIGA, certificado, empresa), breaker e justiça | `dfe_nsu_control`, `dfe_portal_consumo`, `dfe-company-lease.ts` |
| `guardiao-integridade` | XMLDSig, posse, DOCTYPE/ENTITY, teto de bytes, ingestão idempotente, acervo | `dfe-xml-security.ts`, `dfe-ownership.ts`, `dfe-saida-ingest.ts` |
| `reconciliador` | Chaves × documentos × XML no disco × status × oráculo; reparar vínculo e reabrir presos | `dfe-vinculo-reconciliacao.ts`, `dfe-acervo-layout.ts`, `dfe-reconciliation.ts` |
| `verificacao-status` | Por chave: consulta o status fiscal vencido e traduz o veredito em próximo passo (nunca fecha o caso) | `dfe-status-runner.ts` |
| `verificador` | Provar o caso: recomputar hash do disco, canário mTLS, replay de fixture e cobertura | novo, módulo separado da suíte de testes |

### 4.4 Fluxo

```text
SIGA (chaves)                 Portal SVRS / DF-e (XML)          SEFAZ (status)
     │                                │                              │
     ▼                                ▼                              ▼
dfe_siga_competencias          dfe_chave_jobs                 dfe_status_checks
     └──────────────┬─────────────────┴──────────────┬──────────────┘
                    ▼                                ▼
            ┌─────────────────────────────────────────────┐
            │  ORQUESTRADOR - dono único do agendamento   │
            │  fatos → política pura → despacho → prova   │
            └───────┬───────────┬───────────┬─────────────┘
                    ▼           ▼           ▼
             especialistas  governador   censo de erros
             (acesso,       de orçamento  (fingerprint,
              correção,                  triagem, regressão)
              conciliação)
                    │
                    ▼
            ingerirXmlCompletoDfe → acervo + status monotônico
                    │
                    ▼
            dfe_coleta_eventos (cadeia de hash) + projeção do caso
```

### 4.5 Máquina de estados do caso

```text
novo ─► em_coleta ─► xml_recebido ─► ingerido ─► conciliado ─► resolvido
  │         │             │              │
  │         ├─► aguardando_janela ─► em_coleta
  │         ├─► recuperado ─► em_coleta
  │         ├─► quarentena(motivo) ─► estacionado
  │         └─► estacionado(motivo, recheck) ─► em_coleta
  ├─► fundido (mesma identidade vinda de outra origem)
  ├─► sem_fonte(motivo) ─► estacionado
  └─► cancelado (sticky, decisão do dono)
              ingerido ─► divergente ─► em_coleta | estacionado
```

Regras:

- `resolvido` só com XML arquivado ou terminal fiscal com evidência, e é terminal para o
  sistema (I13).
- `cancelado` é sticky: o SIGA relista a chave e não a reabre.
- `estacionado` sempre tem `motivo`, `recheckEm` e não conta como falha do operador.
- A reentrada em `em_coleta` é automática no recheck ou quando chega evidência nova
  (certificado renovado, janela liberada, contrato atualizado, cadastro corrigido). Casos
  `sem_fonte` escutam eventos de cadastro e certificado, além do recheck.
- Eventos são aplicados de forma monotônica e idempotente por `(caso, evento_chave)`:
  nunca regride de `ingerido` para `em_coleta`; evento atrasado é registrado sem ser
  aplicado.
- `falha` e `delegar` sempre têm transição mapeada pela política; sem mapeamento, o caso vai
  a `estacionado(falha-sem-mapa)` e o censo abre entrada.

### 4.6 Leases e despacho

- **Raiz é o certificado**, não a empresa: um A1 pode servir matriz e filial. A ordem é
  `certificado → partição de sessão → empresa → caso`, sempre try-lock, nunca espera
  bloqueante segurando um lock inferior.
- O lease é durável em `dfe_leases`, com dono, token de fencing monotônico, TTL,
  heartbeat menor que TTL/3 e liberação no `finally`.
- Todo escritor valida o fencing token: se o lease foi perdido, a ação aborta antes da
  próxima chamada externa. TTL sem fencing permite dois donos.
- Todas as lanes e disparos manuais passam pelo mesmo despachante: sweep NSU, SIGA
  automático e manual, `portal.runNow` e `chaves.runNow`.
- `forceNew` e `limparArmazenamento` são proibidos concorrentemente na mesma partição de
  sessão: a limpeza derruba o SSO da outra sessão. A operação é serializada e auditada.
- No boot e no resume, sessões fantasma do SIGA são colocadas em quarentena antes da
  primeira ação.

### 4.7 Trilha de evidência

`dfe_coleta_eventos` é append-only e encadeada. Campos mínimos:

```text
seq único · hash_prev · hash · timestamp_utc + ntp_offset_ms
actor_id · actor_auth_method · client_id · mandate_id · caso_id
agente_id + agente_versao · ação · recurso (portal + serviço) · desfecho
classe_erro · session_id · correlation_id
protocolo_do_portal · chave_acesso · hash_do_documento
detalhe (JSON tipado, allowlist, sanitizado) · ip_de_origem (quando houver consulta)
```

- `hash` é o SHA-256 do JSON canônico do evento **incluindo** `hash_prev`; linha editada,
  reordenada ou removida quebra a cadeia.
- Triggers `no_update`/`no_delete` (mesmo padrão de `audit_events` e `dfe_sync_logs`) e
  verificação da cadeia no boot e periodicamente.
- Âncora diária do topo da cadeia copiada para fora do banco e assinada por uma chave de
  evidência dedicada do cofre (nunca o A1 da empresa), com a chave pública exportável: é o
  que detecta a remoção da última linha.
- Limite assumido: contra um adversário com controle total do processo e do banco (A3), a
  garantia é detecção, não prevenção; o modelo de ameaças fica declarado no estudo.
- O verificador recomputa o hash do XML em disco e não confia no valor gravado pelo
  especialista.

---

## 5. Resiliência às mudanças e erros dos portais

### 5.1 Matriz de fontes por fato

Nenhum fato fiscal depende de uma única fonte. Isso é o que torna a autonomia resiliente
quando um portal muda ou cai.

| Fato | Fonte primária | Corroboração |
| --- | --- | --- |
| Chave emitida | listagem JSON do SIGA | XLSX analítico; oráculo Indicadores (contagem e valor) |
| Existência e protocolo | `consSitNFe` por chave | `nProt`/`digVal`/`dhRecbto` do `nfeProc` já arquivado |
| XML da nota | Portal SVRS por certificado | portal JSF da NF-e-CE por chave como última fonte automática (captcha estaciona); distribuição DF-e só para entrada e eventos |
| Eventos e cancelamento | distribuição de eventos | retorno do `consSitNFe`; `dfe_events` |
| Competências existentes | página de Downloads da SPA | oráculo Indicadores |

O lote XML do SIGA é decisão pendente do dono (18/dez fixou o SIGA como fonte só de
chaves): a matriz não o trata como fonte até nova decisão. A reserva humana (importação
XML/ZIP, e-mail ou contador do cliente) fica como exceção explícita e visível, nunca como
parte do caminho normal. O mês corrente é sempre parcial e reconsultado no dia seguinte.

Fonte que falhar não derruba o fato: o especialista registra a falha, tenta a próxima e o
caso volta depois.

### 5.2 Contrato de fonte versionado e promoção

Cada portal tem um contrato declarado em código e versionado: origem, caminho, parâmetros,
forma esperada da resposta e classificação de cada resposta possível. A calibração real
atualiza o contrato na mesma mudança.

O contrato valida invariantes semânticos, não só fingerprint de DOM: período, modelo,
direção, CNPJ, contagem contra `totalElements`/oráculo e valor. Uma mudança cosmética de
layout não pode estacionar um mês inteiro; uma mudança semântica silenciosa não pode ser
aceita.

Quando a resposta não bate com o contrato, há duas classes:

- **semântica válida** (rótulo, ordem ou coluna auxiliar mudou, mas DV, emitente, modelo,
  período, direção, contagem e valor conferem): aceita com aviso e fingerprint, sem
  estacionar;
- **inválida ou ambígua** (dado não bate, chave ilegível, heurística de shape escolhendo a
  lista errada): quarentena e caso estacionado.

O ciclo para a segunda classe:

1. o `reparador-contrato` entra em modo sombra: parse tolerante, sem efeito fiscal;
2. a resposta vai para a quarentena com hash e fingerprint de layout, sanitizada antes;
3. o caso vira `estacionado(contrato-divergente)` com recheck;
4. a diferença é agrupada no censo e vira fixture sintética sanitizada;
5. uma regra nova é proposta com teste de regressão e evidência da calibração;
6. a promoção para efeito fiscal exige aprovação humana (separação de deveres), versão
   fixada no evento de auditoria e concordância do oráculo.

A promoção automática em runtime existe apenas para a classe de **descoberta** (chaves e
competências): o parse em sombra pode ser promovido se passar por todas as validações e
concordar com o oráculo. Qualquer efeito fiscal (status, terminal, ingestão) segue o passo
6. A triagem do censo e a promoção de contrato são decisões humanas; o orquestrador
propõe, nunca aprova.

A exportação do SIGA nunca grava status terminal sobre documento existente. A quarentena
tem resolvedor com prazo e alerta; não é depósito eterno.

Nada é “consertado” por heurística que possa gravar chave ou status errado. O parser
fail-closed e a validação de assinatura/posse na ingestão continuam sendo a última barreira.
A reparação automática segue a mesma regra do
[ADR 0022](../adr/0022-reconciliacao-baixa-auto-remediacao.md): só o que é aditivo e seguro
é corrigido; o que exige julgamento vira caso estacionado com motivo, nunca chute.

### 5.3 Censo de erros: nenhum erro não mapeado

Todo desfecho desconhecido gera uma linha em `dfe_erro_censo` com:

- fingerprint determinístico **normalizado antes do hash** (ids, timestamps, query string,
  CNPJ, chave e token são removidos): lane, endpoint, HTTP, cStat, hash do corpo
  sanitizado e fingerprint de DOM quando houver;
- primeira e última ocorrência, contagem por empresa e por janela;
- classe provisória, exemplo sanitizado e status de triagem
  (`novo → triado → regra-criada → descartado`).

Regras do censo:

- erro desconhecido nunca vira terminal: fica com backoff conservador;
- o mesmo fingerprint não gera ruído: agrupa;
- tentativas de erro desconhecido têm teto: ao atingi-lo o caso vira
  `estacionado(censo-aberto)` com alerta, nunca silêncio;
- nenhum caso pode ser fechado com status `desconhecido` sem linha no censo;
- a triagem exige uma decisão: regra nova com teste, ou descarte justificado, e reabre os
  casos que produziram aquele fingerprint;
- o painel mostra o censo aberto; a meta é zero fingerprints sem triagem.

### 5.4 Sessão, SSO e certificado

- **Uma sessão por partição**: `forceNew` e `limparArmazenamento` não rodam concorrentemente
  na mesma partição; o caminho manual e o automático passam pelo mesmo lease.
- **Teto global de sessões SIGA** (1 por padrão, configurável), com fila e fechamento por
  ociosidade: o `sessionLimit` conta sessões ocultas.
- **Renovação do Bearer**: proativa quando o `exp` é conhecido; com `exp` desconhecido,
  renovação por 401 classificado, com teto de tentativas.
- **SSO expirado**: reload → recondução por certificado → limpeza da partição → login do
  zero. Cada etapa é um desfecho do `reparador-sessao`, não um `catch` silencioso.
- **Boot timer honesto**: timeout de boot distingue desafio real de demora do pós-login;
  nunca marca `manual` falso.
- **Ciclo de vida do certificado**: validade e status antes de abrir; thumbprint na
  evidência; expirado vira `estacionado(certificado-expirado)` com alerta 30 dias antes;
  renovação reentra o caso automaticamente; a sessão antiga nunca é reusada.
- **A3 não exportável**: a sessão Electron pode autenticar pela loja do Windows, mas o mTLS
  no Node exige PFX. Sem material exportável, o caso estaciona com motivo nomeado.
- **Matriz/filial**: o contribuinte selecionado precisa ser polo real da empresa e a
  relação certificado↔CNPJ coletado entra na evidência. Filial não listada no SIGA é
  fail-closed com motivo.
- **Partições persistentes**: TTL e expurgo ao encerrar o caso, inclusive órfãs após troca
  de certificado (LGPD).
- **Captcha real**: empresa estacionada com motivo, pendência visível na UI e recheck
  escalonado com teto de frequência (diário). As demais empresas e as chaves já conhecidas
  continuam.
- **Cofre bloqueado**: precondição do ambiente; as lanes estacionam sem consumir tentativa
  e retomam quando destravar. Com o cofre fechado por 24 h, nada é perdido nem marcado como
  falha.
- **Pinning de transporte**: o fetch mTLS fixa host e porta, não segue redirect para host
  fora da allowlist e valida o `action` do formulário SVRS contra a origem. O certificado
  nunca é apresentado a um host arbitrário.
- **Sanitização na borda**: quarentena, censo e evidência recebem só conteúdo sanitizado
  por allowlist, com canário de segredo.

### 5.5 Orçamentos, breakers e justiça

O `governador-orcamento` é o ponto único de reserva. Cada ação declara
`{dimensao, chave, n}` e o débito é atômico e condicional
(`UPDATE ... WHERE contagem + n <= limite`), nunca leitura-modificação-escrita.

| Dimensão | Chave | Limite inicial | Fonte de verdade |
| --- | --- | --- | --- |
| Consulta SEFAZ | CNPJ | 18/h | Janela durável |
| Download SVRS | IP público | 10/h | Breaker durável |
| Sessão SIGA | contribuinte | 1 | Fila de sessões |
| Uso de certificado | certificateId | 1 | Lease |
| Ativação por empresa | companyId | 1 | Lease |

- Os dois regimes atuais para o mesmo CNPJ (janela durável e contador em memória) passam a
  um contador só.
- Justiça: reserva mínima por lane, reserva elástica (lane sem trabalho devolve ao pool),
  aging (nenhum caso passa de X h sem ativação) e fair share por empresa na cota do IP
  (deficit round robin). Reserva mínima sozinha não evita starvation.
- Breaker por dimensão: `fechado → aberto(backoff) → meio-aberto(uma sonda)`.
- O IP é otimista por natureza (CGNAT): em IP desconhecido nunca se assume cota cheia.
- O 656 nunca é terminal; o backoff nunca encurta.

### 5.6 Hospedagem contínua

O fluxo assume um processo vivo, que o Windows não garante:

- **Suspensão e resume**: `powerMonitor`; ao suspender, parar despachos; ao retomar, fechar
  sessões antigas, resetar leases em memória, revalidar breakers e checar skew de relógio.
- **Relógio**: TTL em tempo monotônico; agendamento em tempo de parede com guarda de skew
  (NTP/DST não podem antecipar nem atrasar retries por horas).
- **IP dinâmico**: breaker por IP com fallback global; após troca de rede, nunca assumir
  cota cheia.
- **Processo único**: `requestSingleInstanceLock`, auto-start, watchdog e proteção de
  crash-loop.
- **Sessão interativa**: a janela oculta do SIGA exige sessão de desktop interativa; rodar
  como serviço headless (sessão 0) quebra a autenticação. A decisão de host está na seção 8.
- **Cofre bloqueado**: estaciona sem consumir tentativa (já descrito).

### 5.7 Segredos, dados e retenção

- Sanitizador **composto** na borda de persistência, com allowlist de campos: Bearer,
  cookies, `X-XSRF-TOKEN`, senhas, PFX/base64, caminhos de partição e corpo bruto nunca são
  gravados. Os dois sanitizadores existentes cobrem partes diferentes; nenhum sozinho basta.
- A imutabilidade da evidência é uma armadilha para segredo: a prevenção é obrigatória
  antes de ativar a autonomia, com canário em todos os sinks.
- Retenção por classe (validar com jurídico):

| Classe | Retenção proposta | Expurgo |
| --- | --- | --- |
| XML fiscal + documentos | Obrigação legal fiscal (mínimo 5 anos, até 10 com legal hold) | Só ao fim da obrigação; pedido do titular restringe acesso, não deleta por lei |
| Trilha `dfe_coleta_eventos` | A mesma da nota evidenciada | Tombstone + crypto-shredding da chave por cliente, sem quebrar a cadeia |
| `dfe_erro_censo` | 1–2 anos após triagem | Apaga o corpo, mantém fingerprint e contagens |
| Quarentena / XLSX bruto | 30–90 dias (XLSX: só o hash) | TTL automático |
| Partições e cookies de sessão | Até encerrar o caso | Sempre |
| Logs de aplicação | 30–90 dias | Rotação |

O expurgo gera evento próprio na cadeia; nunca é `DELETE` silencioso. CPF e dados pessoais
em XML são mascarados na UI e na exportação.

---

## 6. Garantias e como são provadas

### 6.1 Invariante → mecanismo → prova

| Invariante | Mecanismo | Prova |
| --- | --- | --- |
| I1 próximo passo, liveness e materialização | Constraint + reaper + verificador | Propriedade com modelo independente: todo estado agendado executa no prazo; `∀ fila não-terminal ⇔ caso ativo`; query de limbo a cada tick do soak |
| I2 exatamente uma vez | Índice único com ambiente + hash + upsert atômico | Duas conexões em corrida ingerindo o mesmo XML; crash entre arquivo e banco; XML divergente da mesma chave |
| I3 status monotônico | Política única + guarda no banco | Matriz exaustiva contra ordem parcial independente; teste de arquitetura “nenhum escritor fora da política”; sequências aleatórias de eventos |
| I4 orçamento por dimensão | Débito atômico condicional | N processos concorrentes na mesma janela; crash entre débito e request; vazamento de reserva; borda de janela com rajada 2× |
| I5 nunca contornar | Guardrails | Página desconhecida fail-closed; captcha, termo, DAE e terceiro; asserção de ausência de chamada de resolução |
| I6 e I13 terminal com evidência, write-once | Validação + trigger | Matriz por tipo de terminal; terminal forjado por escrita direta; reabertura indevida recusada |
| I7 cobertura | Duas fontes independentes | Oráculo vazio ou defasado falha explícito (nunca 100%); fixture real conhecida; mapeamento para o KPI |
| I8 determinismo | Política pura com fatos injetáveis | Scan de `Date.now`, `Math.random`, locale e ordem de `Map`; replay com clock falso e RNG semeado |
| I9 censo | Censo na mesma transação | Toda exceção vira `falha` + censo; falha ao gravar censo não perde o erro; auditoria estática de `catch` vazios |
| I10 e I14 segredos | Sanitização composta + allowlist | Canário em todos os sinks: log, evidência, censo, stack trace, URL, headers e XML |
| I11 assinatura e posse | Único caminho de escrita | Assinatura adulterada não ingere (nota e evento); autoassinado recusado; chave DV inválida; emitente alheio não arquiva |
| I12 certificado | Ponto único de reserva | Lease exclusivo concorrente; orquestrador não escolhe certificado não vinculado; spoofing de `companyId` recusado |
| I15 mandato e kill switch | Configuração auditada | Autonomia bloqueia com mandato inativo e pausa responde na hora |
| I16 evidência verificável | Cadeia de hash + verificador independente | `UPDATE`/`DELETE`/reordenação detectados; remoção da última linha detectada pela âncora externa; hash forjado rejeitado pelo verificador |

### 6.2 Suíte de prova

1. **Unitária** por especialista: contrato, política, limite e fail-closed.
2. **De propriedade** com modelo independente (nunca a própria função como oráculo) para a
   máquina de estados, a prioridade e a justiça entre 60 empresas.
3. **De replay determinístico**: clock falso, RNG semeado e corpus real sanitizado; o mesmo
   replay produz o mesmo ledger de eventos.
4. **De crash injection** por checkpoints rotulados em processo filho com kill real: arquivo
   antes da linha, linha antes do arquivo, lease antes do trabalho, orçamento antes do
   request, evento antes da transição, status antes do evento. Após reiniciar: zero
   duplicidade, zero limbo e orçamento consistente.
5. **De concorrência multi-processo**: lease certificado → partição → empresa → caso
   (exclusão, TTL, renovação, liberação após crash e deadlock por ordem invertida),
   starvation de orçamento entre lanes e empresas, e duas empresas com o mesmo A1.
6. **De caos**: 429, 656, captcha estacionado, SSO expirado, layout mutado por remoção de
   campo, certificado errado/expirado/em dois donos, janela esgotada, duas lanes
   simultâneas, HTTP 200 com página de login, XML truncado, DOCTYPE/ENTITY, corpo gigante,
   reset no meio do download, página de manutenção, 403 em cadeia de redirect, XLSX
   corrompido, oráculo defasado ou vazio, XML de outra empresa assinado, timeout parcial,
   skew de relógio, `SQLITE_BUSY`, disco cheio, cofre bloqueado no meio do tick,
   certificado expirando durante a execução, suspensão e resume do Windows e troca de IP.
7. **De escala e capacidade**: 3 mil chaves num mês, múltiplas empresas, com asserção de
   prazo, justiça e simulação dos limites reais provando (ou reprovando) a meta de 99%.
8. **De oráculo**: dupla fonte independente; oráculo vazio falha; divergência só fecha com
   explicação e teste.
9. **De auditoria e segredos**: `UPDATE`/`DELETE` falham mesmo para admin; âncora diária
   detecta remoção; `correlation_id` reconstrói a sessão; fuzz de canário em todos os sinks.
10. **Canário real e corpus gravado**: consulta de protocolo real (somente leitura) por
    empresa a cada dia prova o mTLS vivo; quando houver chave, um download real prova a
    fonte. O corpus sanitizado é versionado e o canário roda fora do PR com política
    explícita de skip/falha.
11. **Soak de autonomia**: 72 h sem nenhuma entrada humana, com cronograma de falhas
    injetadas; ao fim, taxa de resolução mínima, distribuição de motivos de park, nenhuma
    nota em limbo e nenhuma duplicidade.
12. **Mutation testing** na política, na máquina de estados, no censo e nos guardrails
    (limiar ≥ 80%, sobreviventes revisados).

Testes de segurança nomeados que a suíte exige: `assinatura_adulterada_nao_ingere`,
`evento_sem_xmlsig_nao_aplica_status`, `certificado_autoassinado_recusado`,
`emitente_de_outra_empresa_nao_arquiva`, `chave_dv_invalido_recusada`,
`terminal_monotonico_nao_reabre`, `lease_certificado_exclusivo`,
`lease_stale_sem_fencing_nao_escreve`, `companyid_spoofing_ipc_recusado`,
`canal_novo_exige_cofre_e_cliente_ativo`, `segredo_nunca_persistido`,
`hash_chain_adulteracao_detectada`, `expurgo_lgpd_com_tombstone_e_auditoria`,
`parser_sombra_sem_efeito_fiscal`, `verificador_recomputa_hash_do_disco`.

### 6.3 Anti-greenwashing

Um caso só é fechado quando o `verificador` comprova: documento no banco, XML no disco,
hash recomputado igual ao baixado, chave igual, emitente da empresa, status fiscal coerente
e evento aplicado. Sem isso ele não é `resolvido`; no máximo, `estacionado`.

A suíte nunca aceita “passou porque não falhou”: cada prova assere o efeito externo
(documento, arquivo, transição do ledger), não a ausência de crash. O orquestrador entra na
cobertura medida do projeto. Um soak que termina com tudo estacionado não passa: ele exige
taxa de resolução mínima e distribuição de motivos legível. Testes de propriedade nunca
usam a própria política como oráculo. O caos assere a transição correta do ledger, não só
“não crashou”.

---

## 7. Plano de implementação

### 7.1 Fases

| Fase | Entrega | Esforço | Critério de saída |
| --- | --- | --- | --- |
| F0 Fundação | Ledger esqueleto com materialização total e reaper; censo de erros; governador de orçamento por dimensão; lease durável por certificado com fencing; trilha encadeada; proveniência nos jobs; instrumentação dos KPIs; harness de crash injection | 2 semanas | Zero limbo nas filas do dev; matriz de crash verde; KPIs publicados com consulta e snapshot |
| F1 Orquestrador | Política de despacho; especialistas de sessão, coleta, aquisição e orçamento; reconciliação de boot; autorização dos canais | 2 semanas | Uma empresa real coleta e baixa sozinha duas vezes sem duplicar; crash no meio retoma; log comprova zero intervenções |
| F2 Correção | Reparador de sessão e de contrato; censo com triagem; conciliação de oráculo em dupla fonte; resolvedor de quarentena | 2 semanas | Layout mutado vira caso estacionado e retoma sem humano na descoberta, ou na versão liberada para efeito fiscal; divergência de oráculo explicada com teste |
| F3 Escala e caos | Chaos suite completa; 3 mil chaves; simulação de capacidade; soak 72 h; painel de autonomia | 1–2 semanas | Soak com taxa de resolução, sem limbo, sem duplicidade e KPIs medidos |
| F4 Operação | 30 dias de operação contínua, avaliação diária, runbook e relatório | 30 dias | Todos os KPIs da seção 1 mantidos, com dados diários e incidentes registrados |

### 7.2 Mapa de arquivos

Novas peças (propostas):

- `electron/main/dfe/orquestrador/` — `politica.ts` (função pura), `despachante.ts`,
  `caso-ledger.ts`, `registro-especialistas.ts`, `materializacao.ts`, `reconciliacao-boot.ts`;
- `electron/main/dfe/orquestrador/especialistas/` — um arquivo por especialista do elenco;
- `electron/main/dfe/censo-erros.ts` e `repositories/dfe-erro-censo.ts`;
- `electron/main/dfe/repositories/dfe-coleta-casos.ts`, `dfe-coleta-eventos.ts`,
  `dfe-orcamentos.ts`, `dfe-leases.ts`;
- migração nova para `dfe_coleta_casos`, `dfe_coleta_eventos`, `dfe_erro_censo`,
  `dfe_orcamentos` e `dfe_leases`.

Peças reaproveitadas: todas as filas e clientes atuais listados na seção 4.3. O orquestrador
é uma camada sobre elas, não uma reescrita: a fila por chave continua sendo o transporte do
XML, a competência o transporte das chaves e o status a verdade fiscal. As filas passam a
ser registros de tentativa subordinados ao ledger.

### 7.3 Canais IPC

Todo canal novo (painel de autonomia, censo, casos) exige no handler:

1. módulo ativo e cofre destravado;
2. cliente existente e não arquivado para escrita;
3. certificado vinculado quando a ação toca portal ou certificado;
4. schema Zod estrito, sem caminho livre;
5. leitura apenas para painel e censo; a triagem é ação humana auditada;
6. auditoria com autor, `correlationId` e resultado;
7. nenhum `companyId`/`certificateId` do renderer é aceito sem revalidação.

F0 corrige o caso atual: `sigaRunNow` não valida cliente nem respeita lease.

### 7.4 Critérios de aceite

- Nenhum caminho de código grava estado não-terminal sem `next_retry_at` ou motivo nomeado.
- Nenhum erro desconhecido é descartado; o censo tem teste de obrigatoriedade.
- O mesmo certificado nunca é usado por duas lanes ao mesmo tempo.
- Cada dimensão de orçamento tem um contador único e compartilhado.
- Cobertura por competência é comparada a duas fontes antes de declarar sucesso.
- A trilha de evidência é encadeada, verificada e não guarda segredo.
- Soak de 72 h sem entrada humana termina com taxa de resolução, sem limbo e sem
  duplicidade.

---

## 8. Decisões do dono

1. Captcha real estaciona a empresa com recheck automático, ou o dono quer uma autenticação
   visível assistida quando o SSO morrer (mantendo o caminho normal invisível)?
2. Host de 24 h: máquina dedicada? Sessão interativa com auto-start (necessária à janela
   oculta do SIGA) ou investir num coletor headless separado no futuro?
3. O limite conservador do SVRS permanece em 10/h até haver evidência de que o portal
   tolera mais?
4. Promoção de contrato para efeito fiscal continua com aprovação humana, ou o dono aceita
   promoção automática validada em sombra?
5. Persistir o XLSX bruto como evidência ou manter só o hash?
6. Janela de coleta: mês corrente mais os dois anteriores, ou backfill completo?
7. Retenção e expurgo (LGPD) de XML, evidências, censo e partições — decisão jurídica.
8. Certificado A3 não exportável: aceitar o estacionamento com motivo, ou limitar o produto
   a A1?
9. Certificado compartilhado entre matriz, filial e contador: quantas sessões e como
   serializar?
10. A reserva humana por e-mail/contador pode ser tratada como canal oficial de obtenção
    do XML?

---

## 9. Referências

- [Módulo DF-e](../../knowledge/modulo-dfe.md)
- [Calibração da fonte SIGA](../../knowledge/siga-calib-gaps.md)
- [Portal SIGA CE e NF-e por chave](../../knowledge/portal-siga-ce-nfe-chaves.md)
- [ADR 0023 — Orquestrador autônomo da coleta de saída](../adr/0023-orquestrador-autonomo-coleta-saida.md)
- [ADR 0022 — Reconciliação automática da baixa com autorremediação](../adr/0022-reconciliacao-baixa-auto-remediacao.md)
- [Fluxo de estudo agêntico da coleta de saída](FLUXO_ESTUDO_COLETA_SAIDA_AGENTICO.md)
- [Mapa de falhas da coleta fiscal](MAPA_FALHAS_COLETA_FISCAL.md)
- [Fluxo SIGA de saída multiempresa](FLUXO_SIGA_SAIDA_MULTIEMPRESA.md)
