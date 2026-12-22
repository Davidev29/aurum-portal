# Diagnóstico da coleta de saída (CE) — análise multiagente

> **Status:** proposta · **Data:** 22/12/2026 · **Público:** desenvolvimento, arquitetura e QA ·
> **Fonte de verdade:** banco de dev de 22/12/2026, logs do app, código no commit `edf45e4` e
> [Fluxo de coleta de saída pelo SIGA](FLUXO_COLETA_SAIDA_SIGA.md).

Este documento registra por que a fila de coleta de saída parecia parada, o que já foi corrigido e
o que ainda falta para a coleta ser segura e efetiva. Quatro especialistas analisaram em paralelo
(portais e certificados, arquitetura de filas, QA e segurança), e cada achado foi confrontado com
o estado real do banco e dos logs do app.

---

## 1. Evidência levantada

| Fonte | Achado |
| --- | --- |
| `dfe_siga_competencias` | 100 linhas, **todas** `sem-dados`, motivo "seleção vazia para este certificado"; nenhum `next_retry_at` |
| `dfe_siga_recuperacao` | vazia: o veredito nunca passou pelo orçamento de recuperação |
| `dfe_chave_jobs` | 895 pendentes com `attempts = 0`; 172 pendentes em uma empresa com erro de limite do SVRS; 360 baixados |
| `dfe_portal_jobs` | 1.266 jobs antigos em `captcha` |
| `dfe_coleta_casos` | 3.039 casos `novo` (ledger do orquestrador em `shadow`) |
| `dfe_portal_consumo` | janela do SVRS em 7/10 no momento da análise |
| Log do app | sessões SIGA terminando em `manual`/`error`, HTTP 401 sem Bearer, "teto de ações" na seleção e, por fim, "seleção vazia" |

Os logs mostram a sequência real: a sessão do SIGA cai, reinicia, às vezes autentica, a lista de
contribuintes não é percebida (ou o alvo não é alcançado) e o resultado vira veredito de
"não contribuinte".

## 2. Por que a fila nunca andava

As causas se somam; nenhuma sozinha explica tudo.

1. **O veredito era terminal na primeira observação.** Uma heurística de DOM (lista de
   contribuintes vazia por 15 s, ou 3 cliques que não navegaram) encerrava **todas** as
   competências abertas da empresa como `sem-dados`, sem retry, sem registro em
   `dfe_siga_recuperacao` e sem evidência. `sem-dados` não é retomável, então dezembro estava
   perdido mesmo que a causa fosse uma sessão que não autenticou.
2. **O certificado da sessão não era o do CNPJ da rota.** A sessão usava "o primeiro certificado
   vinculado" (ordenado pela validade), enquanto a rota usava o CNPJ-âncora. Em empresa com
   matriz/filial ou certificado renovado de outro estabelecimento, o SIGA lista unidades que não
   são as da rota e o veredito cai sobre a empresa errada.
3. **A vazão era estrangulada.** O worker processava **1 chave por tick de 2 min** e o Portal
   SVRS impõe **10 consultas/h por IP**. Com 895 chaves pendentes, o horizonte era de dias de app
   aberto; o operador via "nada" porque nada mudava visivelmente.
4. **A migração do limbo era mais lenta que o acúmulo.** 1.266 jobs em `captcha` migravam a 5 por
   tick (~8 h) enquanto a fila crescia.
5. **Nada era visível.** O evento `dfe:progress` não tinha consumidor na interface, o painel
   "Saúde da coleta" existe mas não é usado e cobre só cursores NSU, e não havia painel das
   competências do SIGA, da fila por chave nem da janela do SVRS. O orquestrador em `shadow`
   materializava 3.039 casos e não despachava nada.
6. **Falhas transitórias viravam esperas longas.** Uma falha de rede do SVRS podia terminar em
   `sem_acesso` (48 h) ou `nao_distribuivel` (72 h), e uma conexão pendurada sem timeout prendia a
   lane inteira no `inFlight` até reiniciar o app.

## 3. O que foi corrigido nesta rodada

| Correção | Arquivo | Efeito |
| --- | --- | --- |
| Veredito de seleção vazia só é terminal na 3ª conferência independente, com tentativa durável, registro `CONTRATO` (6 h) na recuperação e evento de auditoria | `dfe-siga-competencias-runner.ts`, `repositories/dfe-siga-competencias.ts` | Falso negativo não fecha mais o mês; a empresa volta sozinha |
| Reabertura explícita de meses `sem-dados` (`dfe:saidas:reabrir`) | idem + `dfe-handlers.ts` | O operador consegue recuperar dezembro (e qualquer mês) |
| Certificado da sessão fixado ao CNPJ-âncora (`escolherCertificadoSiga`), fail-closed | `dfe-transport.ts` e 4 pontos de uso | Sessão nunca autentica por outro estabelecimento |
| `adiarEmpresa` não toca mais linhas `executando` | `repositories/dfe-siga-competencias.ts` | Fim do processamento em paralelo da mesma linha |
| Até 10 chaves por tick (a janela do SVRS é o limite real) e migração de 50 por tick | `index.ts`, `dfe-portal-worker.ts` | A quota horária é usada inteira; o limbo escoa em ~25 ticks |
| Timeout de 60 s em toda chamada ao portal SVRS | `svrs-download-xml-client.ts` | Conexão pendurada não congela a lane |
| Falha transitória do SVRS vira retry curto, nunca espera de 48/72 h | `dfe-chave-recovery.ts` | Recuperação proporcional ao erro |
| Progresso e auditoria ligados no worker automático | `dfe-siga-automatica-worker.ts`, `index.ts` | Eventos de coleta chegam ao renderer e à trilha |
| Painel "Coleta de saída" com contagens, empresas, recuperação, janela SVRS, orquestrador, progresso ao vivo e botão de reprocessar | `src/components/dfe/dfe-saida-status-dialog.tsx` | O operador prova se a fila anda ou por que não anda |
| Diagnóstico do SIGA preservado no `sem-dados` legítimo de mês fechado | `dfe-siga-competencias-runner.ts` | "Mês vazio" deixa de ser indistinguível de coleta incompleta |

Os testes `dfe-*` permanecem verdes (78 arquivos, 598 testes) e os dois projetos passam no
typecheck.

## 4. O que permanece (priorizado)

### P0

- **Validar o veredito `sem-dados` com evidência positiva.** O driver ainda não distingue "lista
  realmente vazia" de "não percebi a lista": a percepção é heurística de DOM, a janela é de 15 s e
  o trace não é persistido. Próximo passo: separar as causas (`lista-vazia`, `lista-sem-alvo`,
  `clique-nao-navegou`, `api-da-lista-falhou`), exigir marcador positivo do portal e guardar
  contagens, URL e hash do HTML sanitizado no evento.
- **Ingestão de XML com verificação única.** O caminho da Distribuição/SVRS arquiva XML completo
  sem `verifyNfeXmlSignature`, que hoje só roda na importação. Centralizar no ponto único de
  ingestão (NF-e/NFC-e) fecha a brecha de XML forjado ou adulterado.
- **Prova de liveness no CI.** Não há teste multi-tick que prove que a fila converge; os testes
  provam peças, não o sistema.

### P1

- **Janela do SVRS como recurso único.** Existem dois contadores (lane antiga e orçamento do
  orquestrador) que podem debitar a mesma chamada duas vezes.
- **`captcha` eterno.** 1.266 jobs sem dono humano: falta um estado terminal explícito
  (`requer-humano`) com notificação, sem apagar histórico.
- **Histórico de tentativas sobrescrito.** `enqueue`/`release`/`recoverStale` reescrevem
  `attempts`/`last_error`; falta trilha append-only por tentativa.
- **Orquestrador `shadow` sem valor de validação.** Os casos nascem `novo` e nunca são
  atualizados pela fila; o `reabrir` existe e nunca é chamado. Em `shadow` o ledger deveria ao
  menos reconciliar fila ↔ caso.
- **Lease único no disparo manual.** `sigaRunNow` e `chaves.runNow` não compartilham o lease do
  worker automático.
- **RBAC e atribuição de operador.** A trilha não registra ator, mandato ou certificado; o
  desbloqueio do cofre é um booleano sem reautenticação.

### P2

- Fair share por empresa na fila de chaves (hoje é FIFO estrito e um job antigo em espera longa
  ocupa a cabeça).
- Jitter nos retries e reavaliação periódica de meses concluídos.
- Retenção LGPD de partições, XML e chaves em claro.
- E2E do fluxo real e soak/chaos determinístico no CI.

## 5. Vazão: expectativa honesta

O limite do SVRS é por IP: **10 consultas/h**. Com o app aberto 24 h, o teto é 240 downloads/dia.
Para ~2.100 chaves pendentes (895 + o limbo já migrado), isso é ~9 dias contínuos; com o app aberto
8 h/dia, ~4 semanas. O SIGA não contorna esse limite: ele fornece chaves, não XML. Reduzir esse
tempo exige confirmar o limite real do portal (não publicado) ou um horário dedicado de coleta,
decisão do dono.

O que muda a percepção: o painel mostra quantos estão prontos agora, quantos rodaram, a janela
usada e a próxima tentativa. A fila deixa de ser um mistério.

## 6. Como verificar

- **UI:** Central → botão **Saída** no cabeçalho → contagens, empresas, janela SVRS, recuperação,
  orquestrador e progresso ao vivo; botão **Reprocessar sem dados** reabre meses encerrados.
- **Banco:** `dfe_siga_competencias` por status; `dfe_siga_recuperacao` por fase; `dfe_chave_jobs`
  por status; `dfe_portal_consumo` para a janela.
- **Testes:** `tests/unit/dfe-siga-competencias-runner.test.ts` (veredito em 3 conferências) e
  `tests/unit/dfe-siga-competencias-jobs.test.ts` (veredito durável e reabertura).

---

- [Fluxo de coleta de saída pelo SIGA](FLUXO_COLETA_SAIDA_SIGA.md)
- [Módulo DF-e](../knowledge/modulo-dfe.md)
- [Orquestrador autônomo da coleta de saída](../knowledge/orquestrador-coleta-saida.md)
- [Portal SIGA CE e NF-e por chave](../knowledge/portal-siga-ce-nfe-chaves.md)
- [Estilo da documentação](ESTILO_DOCUMENTACAO.md)
