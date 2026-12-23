# Diagnóstico da execução noturna de 22–23/12/2026 (coleta de saída)

> **Documento histórico.** Registra o estado observado na execução noturna de 22/12/2026
> (21h54) a 23/12/2026 (05h54), horário local, com o banco de dev copiado às 05h50 e o
> código no commit `b24343d`. Não descreve necessariamente o comportamento atual; consulte
> [Fluxo de coleta de saída pelo SIGA](FLUXO_COLETA_SAIDA_SIGA.md).

A fila de saída não anda por dois bloqueios independentes: o SIGA não gera nenhuma chave nova
e o download por chave no Portal SVRS só conclui cerca de um XML por hora antes de recriar o
bloqueio de IP por mais uma hora.

---

## 1. Evidência da noite

| Fonte | Achado |
| --- | --- |
| Log e auditoria | 10 sessões SIGA, todas com `boot_timeout` em 180 s, reinício, `auth_detected` e veredito de seleção vazia |
| `dfe.siga_competencias` | 10 lotes de 5 empresas: `chaves: 0`, `enfileiradas: 0`, `erros: 5` em cada lote |
| `dfe_siga_competencias` | 30 linhas `erro` (10 empresas × 3 competências), 71 `pendente`, 0 `concluido` |
| `dfe_siga_recuperacao` | 10 empresas em `estacionado`/`CONTRATO`, ciclos 0, `ultimo_sucesso_em` nulo |
| `dfe_chave_jobs` | 859 `pendente` com `attempts = 0`, 32 `bloqueado` e 10 `baixado` em 23/12 |
| `dfe_orcamentos` (SVRS) | janela do IP `192.168.100.29` com contagem 2/10 e bloqueio até 06h50 local |
| `dfe_portal_jobs` | 1.267 `pendente` de origem `siga-xlsx`, espelho legado sem drenagem |
| `dfe_coleta_casos` | 903 `novo` (891 `limbo` e 12 sem motivo), 99 `estacionado`, 2.066 `conciliado` |
| `dfe_documents` | 891 `COLETANDO` (797 modelo 65 e 94 modelo 55), todos de 18/12 |
| `dfe_quarantine` | 60 abertos: 31 `assinatura_invalida` e 29 `modelo_fora_servico` |

Os certificados das 10 empresas estão válidos e vinculados ao CNPJ exato de cada uma; a
falha do SIGA não é de certificado.

## 2. Causa 1 — o SIGA não gera chaves

A receita `recipe-siga-sefaz-ce` gravada no banco está com `status: verified`, revisão de seed
2 e o script antigo (1.548 caracteres, sem `dispensarAviso` e sem tratamento da SPA). O
código atual já tem o script novo (`shared/builtins.ts:1487-1547`, commit `0063ce4`), mas
`seedRevision` continua `2` (`shared/builtins.ts:1554`).

`shouldHealBuiltinRecipe` (`electron/main/db/seed.ts:24-32`) só cura receita `verified` quando
a revisão gravada é menor que a do seed. Como as duas revisões são 2, a receita antiga nunca é
substituída no boot.

O efeito é a sequência registrada 10 vezes na noite:

1. a sessão abre e a receita antiga não termina o pós-login;
2. o teto duro de boot marca `manual` em 180 s (`electron/main/sessions/manager.ts:90,1799`);
3. `esperarAutenticada` vê `manual` e chama `limparArmazenamento`
   (`electron/main/dfe/dfe-siga-sessao-fonte.ts:935-947`), que limpa a partição e recarrega;
4. o reload refaz o SSO, o watcher de pós-login registra `auth_detected` 8–13 s depois;
5. `garantirContribuinte` chama `conduzirSiga` (`electron/main/dfe/siga-driver.ts:241-291`);
6. `SIGA_PERCEBER_SCRIPT` não reconhece nenhum contribuinte por 15 s e o driver devolve
   `semContribuinte`; a empresa cai em `erro` com "seleção vazia para este certificado"
   (conferência 1/3, retry em 6 h).

Exemplo de relógio (UTC): abertura em 00:56:00.977Z, `boot_timeout` em 00:59:01.102Z,
`sessao_reinicio` em 00:59:02.595Z, `auth_detected` em 00:59:13.858Z, veredito em
00:59:43.546Z e fechamento em 00:59:43.662Z.

A percepção é heurística e não casa com o DOM real da SPA:

- `SIGA_PERCEBER_SCRIPT` (`siga-driver.ts:262-266`) lê apenas links, botões, linhas de
  tabela, itens de lista e `.p-menuitem-link` visíveis, com texto com menos de 160 caracteres
  e CNPJ;
- a seleção é uma tabela PrimeNG (`p-table` em `ed-table-lazy-load`) com o clique na linha
  tratado por `(click)` no `tr`; o texto concatenado das colunas de um `tr` costuma passar de
  160 caracteres;
- `scriptAcaoSiga('selecionar-contribuinte')` (`siga-driver.ts:363-377`) só clica em
  `a/button` ou filho clicável; sem ele, cai em `location.assign('/ui/contribuinte/...')` e
  perde o estado em memória do contribuinte selecionado;
- o veredito não tem evidência positiva (contagem, URL, amostra do DOM ou resposta de
  `/api/v1/unidades-resumo-malha`), então "lista vazia" e "lista não percebida" são
  indistinguíveis.

Além disso, a primeira leva de 5 empresas ficou com `next_retry_at` em 03h56 local (UTC
06:56), quando o lote das outras 5 já tinha começado às 03h55; o próximo tick só foi agendado
para 09h56 local (UTC 12:56), atrasando a tentativa seguinte.

## 3. Causa 2 — o loop de IP do SVRS

O Portal SVRS bloqueia por IP ("IP não autorizado devido múltiplas consultas"). O bloqueio
local deveria escalar de 1 h até 6 h, mas `registrarBloqueioPortal`
(`electron/main/dfe/repositories/dfe-portal-consumo.ts:270-294`) usa:

```ts
const base = Number.isFinite(existente) && existente > nowMs ? existente : nowMs
const untilMs = Math.min(base + duracaoMs, nowMs + TETO_BLOQUEIO_MS)
```

Quando o portal recusa uma consulta, o bloqueio anterior já expirou (`existente <= nowMs`) e
`base` vira `nowMs`; o novo bloqueio é sempre `nowMs + 1 h`, nunca 2 h, 4 h ou 6 h. A chamada
(`electron/main/dfe/dfe-svrs-consumo.ts:46-49`) passa sempre `duracaoMs = 60 * 60_000`.

O ciclo observado de hora em hora é:

1. o bloqueio expira e o primeiro job da fila consulta o SVRS com sucesso (1 XML arquivado);
2. o segundo job consulta o mesmo IP na mesma janela e é recusado;
3. o job vira `bloqueado` com retry em 1 h e `stopBatch: true` interrompe o lote
   (`electron/main/dfe/dfe-chave-recovery.ts:426-435`);
4. nos ticks seguintes, os jobs do topo são adiados para a próxima hora até o bloqueio cair.

Resultado: 10 XMLs baixados entre 21h35 de 22/12 e 05h50 de 23/12 (cerca de 1 por hora) com
a cota local em 2/10; a janela de 10 consultas/h não é aproveitada e o IP acumula recusas.

A fila é FIFO por `created_at` (`electron/main/dfe/repositories/dfe-chave-jobs.ts:377-391`).
O topo pertence à empresa `6ab97320` (32 `bloqueado` + 124 `pendente`, de 18–19/12). Por isso
os 859 `pendente` (124 dessa empresa, 394 de `ac09392c`, 337 de `e650bd31` e 4 de `cecb234a`)
seguem com `attempts = 0`: os jobs das outras empresas nunca chegam à cabeça.

## 4. Causa 3 — espelhos e estados legados

- `dfe_portal_jobs` mantém 1.267 linhas `pendente` (`siga-xlsx`) mesmo com a fila por chave já
  materializada; o backfill só migra o limbo antigo e não reconcilia o espelho.
- `dfe_coleta_casos` (orquestrador em `shadow`) tem 903 casos `novo`, 891 deles `limbo` e 12
  sem motivo; o reconciliador não fecha esses casos.
- `dfe_documents` tem 891 documentos `COLETANDO` desde 18/12 sem XML.
- `dfe_quarantine` tem 60 itens abertos que exigem retomada ou correção da origem.
- `dfe_saida_coverage` tem 85 `pendente` e 16 `erro` sem drenagem.

Esses estados não impedem o caminho novo, mas escondem o tamanho real do passivo e mantêm a
sensação de fila interminável.

## 5. Melhorias propostas

### P0 — destravar a coleta

1. **Curar a receita do SIGA.** Subir `seedRevision` de `sigaSefazCeRecipe()` para 3; no boot,
   `seedBuiltins` troca o script antigo pelo atual e rebaixa a receita para `draft`. Validar
   que o boot não estoura 180 s e que não há mais `sessao_reinicio`.
2. **Corrigir a percepção e a seleção do SIGA.** Ler linhas da tabela PrimeNG por `tr`/`td`
   (sem o limite de 160 no texto da linha, ou lendo célula a célula), clicar na linha ou usar
   um marcador positivo da API `/api/v1/unidades-resumo-malha`; nunca concluir "não
   contribuinte" sem prova. Separar as causas no veredito (`lista-vazia`, `lista-sem-alvo`,
   `clique-nao-navegou`, `api-falhou`) e persistir contagem, URL e amostra sanitizada.
3. **Corrigir o escalonamento do SVRS.** Guardar o último bloqueio/recusa mesmo depois de
   expirado (ou um contador de recusas) para que a próxima recusa dobre a duração até 6 h;
   pausar a lane de chaves enquanto o breaker estiver ativo e não gastar consulta em job
   recém-reaberto. Enquanto não houver correção, pausar a lane ou operar com 1 consulta por
   hora evita novos ciclos de recusa.

### P1 — drenar e reconciliar

1. Aplicar fair share por empresa na fila de chaves (ou ordenar por empresa elegível),
   liberando as 735 chaves das empresas fora da cabeça da fila.
2. Drenar o espelho `dfe_portal_jobs` (1.267) e reconciliar `dfe_coleta_casos` (891 limbo + 12
   sem motivo), `dfe_documents` `COLETANDO` (891), `dfe_saida_coverage` (101) e
   `dfe_quarantine` (60) com motivo e dono.
3. Investigar por que a primeira leva de 5 empresas ficou vencida às 03h56 sem entrar no
   tick das 03h55 e corrigir o cálculo de `proximaEm` para considerar linhas já vencidas.

### P2 — vazão e observabilidade

1. Definir com o dono a política de vazão do SVRS por IP (10/h local × limite real observado)
   e o teto diário; o cenário atual entrega ~1 XML/h.
2. Adicionar testes de regressão: cura da receita por `seedRevision`; percepção com fixture
   HTML da tabela PrimeNG; escalonamento do bloqueio SVRS; fair share da fila.
3. Exibir no painel de saída o tempo médio por chave, o motivo do último bloqueio e a posição
   da empresa na fila.

## 6. Correções aplicadas (23/dez/2026)

- SIGA: a receita `sigaSefaz-ce` subiu para `seedRevision: 3` (cura no boot a receita `verified` com revisão 2); a percepção lê linhas `tr` (concatenação de `td`/`th`) e a ação clica na linha; o veredito "não é contribuinte" separa `lista-vazia` / `lista-sem-alvo` / `clique-nao-navegou` com evidência positiva (contagem, URL, amostra sanitizada).
- SVRS: migração v72 adiciona `ultimo_bloqueio_ate` e `recusas` em `dfe_orcamentos`; `registrarBloqueioPortal` escala 1h → 2h → 4h → 6h (teto) nas recusas consecutivas; o job `bloqueado` usa o bloqueio real como `next_retry_at`; `dueWhere` não coloca job `bloqueado` com lock futuro no topo da fila; a lane de chaves pausa enquanto o portal está bloqueado.
- Filas: `listDue`/`proximaRetomada` consideram linhas vencidas; drain legado (`backfillPortalJobsToChaves`, `backfillDocumentosResumoToChaves`, `reaperDocumentosColetandoSemJob`) roda no worker.

---

- [Diagnóstico da coleta de saída de 22/12/2026](DIAGNOSTICO_COLETA_SAIDA_2026-12-22.md)
- [Fluxo de coleta de saída pelo SIGA](FLUXO_COLETA_SAIDA_SIGA.md)
- [Portal SIGA CE e NF-e por chave](../../knowledge/portal-siga-ce-nfe-chaves.md)
- [Calibração da fonte SIGA (gaps mapeados)](../../knowledge/siga-calib-gaps.md)
- [Orquestrador autônomo da coleta de saída](../../knowledge/orquestrador-coleta-saida.md)
