# DF-e pós-correção — critérios de aceite e protocolo de prova (antes/depois)

> **Documento histórico.** Registra critérios e protocolo propostos em 8 de dezembro de 2026;
> nenhuma consulta à SEFAZ foi executada nesta fase. Consulte
> [Módulo DF-e](../../../knowledge/modulo-dfe.md) para o presente.

Frente C4 (EVIDÊNCIA REAL). Escopo desta frente: estender
`scripts/verify-dfe-flow.ts` (sem mudar a CLI nem os campos legados) e definir
o que conta como prova suficiente em ambiente real. Nenhuma consulta à SEFAZ
foi executada nesta fase — o script foi validado só em sintaxe/transform
(ver §7). A recomendação atual está em §6.

Correções das frentes A/B que esta evidência precisa provar:

- direção persistida/lida pela proveniência real da coleta (`consultaCnpj`
  gravado em `dfe_documents` na coleta; nunca o CNPJ principal da empresa
  quando a consulta difere dele);
- loop de coleta que drena enquanto `ultNSU < maxNSU` (não por contagem de
  documentos do lote), com cursor por `(cnpj, ambiente)`;
- `dfe_sync_logs` (append-only) com `ambiente`, `cnpj_consulta`,
  `qtd_entradas`, `qtd_saidas`, `origem` (v36) além da contabilidade do inbox
  (`recebidos`, `docs_novos`, `docs_upgrade`, `duplicados`, `quarentena`);
- quarentena por `reasonCode` (ex.: `attribution_mismatch`) com cursor
  avançando — documento de terceiro total não trava a fila nem é arquivado
  na empresa consultada.

## 1. Protocolo de prova antes/depois (empresa mista real)

Escolher **uma empresa sabidamente emissora e receptora** no período (o
escritório confirma movimentação dos dois lados). Sem isso, “saída zerada”
não é distinguível de “empresa que não emitiu”.

### 1.1 Antes (baseline — registrar, não apagar nada)

1. Definir a janela **P** (datas de emissão, ex.: mês corrente completo) e o
   método de contagem no portal; registrar método, data/hora e responsável.
2. Contar no portal, para a janela P:
   - **N** = notas **emitidas** pela empresa (autorizadas; canceladas à parte);
   - **M** = notas **recebidas** pela empresa (destinatário/tomador).
   Guardar print/relatório mascarado (sem chave completa, sem XML) fora do
   código-fonte, junto desta evidência.
3. Registrar as contagens **atuais do sistema** na mesma janela P (filtros da
   Central: entradas/saídas). Se a coleta anterior ao conserto já rodou, é
   esperado divergir (sintoma original: saída subcontada/zerada). **Não**
   editar/apagar o banco real para “limpar” a prova.
4. Backup do banco real antes de qualquer coleta nova (procedimento
   operacional do escritório; backup nunca vai para o git).

### 1.2 Depois (coleta + script)

5. Executar o fluxo real de `scripts/verify-dfe-flow.ts` (comandos no
   `README.md` §4, ambiente `producao`, PFX temporário). Atenção:
   - o script usa um **banco temporário novo** (NSU do zero): ele baixa a
     distribuição retida pela SEFAZ para o CNPJ consultado — escolher
     empresa com volume administrável e respeitar `656` (consumo indevido):
     **não insistir**; aguardar o backoff (60 min) e retomar depois;
   - a coleta interna já drena por `ultNSU < maxNSU`; a segunda passada do
     script é reprocessamento **local** do mesmo lote (idempotência), não
     é uma segunda chamada à SEFAZ.
6. Conferir o JSON escrito (`empresas[0]`, §2): `cursor.pendente == 0`,
   `checagens.*.confere == true`, `ultimoLogColeta.colunasV36Presentes`.
7. Conferir o sistema real na janela P (o JSON do script é o acumulado da
   distribuição no banco temporário; a comparação portal × sistema deve ser
   feita na **mesma janela P** sobre a Central/filtros):
   - `SAIDA + AMBAS == N` (excluídas as canceladas, conferidas à parte);
   - `ENTRADA + AMBAS == M` (resumo aguardando ciência conta como recebida:
     a distribuição a entregou);
   - distintos no sistema `== N + M − AMBAS`.
8. Quarentena: listar os itens abertos por `reasonCode`. Classificar item a
   item (pela chave mascarada + portal): **próprio** (algum polo == CNPJ
   consultado) × **terceiro total**. Terceiro total com
   `attribution_mismatch` é o comportamento correto — não é defeito.
9. `INDETERMINADA`: esperado **0** para documentos da coleta nova. Cada
   ocorrência precisa de justificativa individual (ex.: legado pré-`consultaCnpj`
   sem polo identificável), com a chave mascarada anotada.
10. Preencher a matriz do §5, assinar e aplicar §6 (GO / GO COM RESSALVAS /
    NO-GO). Se qualquer bloqueante de §6 ocorrer: parar, não “forçar” nova
    coleta em cima de `656`, e abrir defeito com o JSON mascarado anexo.

## 2. O que o script emite agora (`empresas[0]`, além dos campos legados)

Campos legados (`fluxo`, `nsu`, `persistencia`, `storage`, `amostra`)
continuam iguais — com uma correção de compatibilidade: as leituras do
cursor passam a informar o `ambiente` do script (cursor por ambiente; sem
isso a homologação lia o cursor de produção). As coletas passam
`origem: 'verify-dfe-flow'`, que aparece em `ultimoLogColeta.origem`.

| Campo novo | Derivação (fonte real) |
|---|---|
| `cursor.{ultNsu,maxNsu,pendente,drenado,cursorAhead}` | `nsuRepo.get(db, companyId, cnpj, ambiente)` logo após a 1ª coleta; `pendente = max(0, maxNsu − ultNsu)` em BigInt; `cursorAhead = ultNsu > maxNsu`. `pendente > 0` também gera alerta no console (`ALERTA pendente>0 …`) e `checagens.alertaPendente`. |
| `ultimoLogColeta.*` | Última linha de `dfe_sync_logs` da empresa/ambiente/`cnpj_consulta` (`ORDER BY created_at DESC, rowid DESC`). Não há repo de leitura de log (só `create`), então é SQL direto via `sqlite.prepare` (padrão já usado p/ `clients` no script) com `PRAGMA table_info`: coluna v36 ausente (banco pré-v36) vira `null` — o script não quebra nem inventa 0. `erro` é resumido (200 chars, CNPJ/CPF mascarado). |
| `documentosPorDirecao{ENTRADA,SAIDA,AMBAS,INDETERMINADA,total}` | Contagem sobre `docRepo.listByCompanyAndModelo` (listagem enriquecida que o script já usava): o campo `direcao` vem de `resolveDfeDirecao` com a proveniência `consultaCnpj` — nenhuma regra reimplementada. Fallback pré-v36 (SQL direto sobre colunas de polo + regra documentada em `shared/dfe-direcao.ts`, sem autXML/raiz-8) só se a listagem enriquecida falhar; a fonte usada vai em `documentosPorDirecaoFonte`. |
| `documentosPorModelo`, `documentosPorStatus`, `documentosPorModeloStatus` | Dimensões dos documentos locais enriquecidos (modelo derivado da chave no enriquecimento). Ex.: `documentosPorModeloStatus: {"55/RESUMO": 3, "55/COMPLETO": 2}`. |
| `porSchema` | `"nao-persistido"`: `dfe_documents` **não persiste** o schema XSD do `docZip`. `schema_name` existe só em `dfe_inbox_items`/`dfe_quarantine`, e o inbox não guarda a chave de acesso — sem join confiável por documento local. Declarado explicitamente em vez de derivado. |
| `quarentenaAbertaTotal`, `quarentenaAbertaPorReasonCode[]`, `quarentenaLeitura` | Itens `open` de `dfe_quarantine` via repo real `inboxRepo.listQuarantined` (limite 5000; `possivelTruncamento` sinaliza o teto), agrupados por `reasonCode`. Fallback SQL `GROUP BY reason_code` se o repo falhar (banco antigo). |
| `amostrasMascaradas.{entrada,saida}` | Primeiro documento `ENTRADA` (reserva: `AMBAS`) e primeiro `SAIDA` (reserva: `AMBAS`) após a 1ª coleta. Chave mascarada (`maskChave` existente); emitente/destinatário com nome por iniciais e documento mascarado (2 primeiros + 2 últimos dígitos). Nunca XML/PFX/senha. |
| `checagens.*` | Equações do §3, instantâneo após a 1ª coleta (antes do reset de idempotência; a 2ª passada continua nos campos legados). |

Exemplo mascarado (valores fictícios):

```json
{
  "empresas": [{
    "cnpjMascarado": "20****24",
    "ambiente": "producao",
    "cursor": { "ultNsu": "000000000000120", "maxNsu": "000000000000120", "pendente": 0, "drenado": true, "cursorAhead": false },
    "ultimoLogColeta": {
      "disponivel": true, "cStat": "137", "origem": "verify-dfe-flow",
      "quando": "2026-12-08T12:00:00.000Z", "recebidos": 120,
      "docsNovos": 118, "docsUpgrade": 0, "duplicados": 0, "qtdEventos": 2,
      "qtdQuarentena": 0, "qtdEntradas": 60, "qtdSaidas": 40,
      "colunasV36Presentes": true, "erro": null
    },
    "documentosPorDirecao": { "ENTRADA": 58, "SAIDA": 38, "AMBAS": 2, "INDETERMINADA": 0, "total": 100 },
    "documentosPorModelo": { "55": 100 },
    "documentosPorStatus": { "COMPLETO": 97, "RESUMO": 3 },
    "porSchema": "nao-persistido",
    "quarentenaAbertaTotal": 0,
    "quarentenaAbertaPorReasonCode": [],
    "checagens": {
      "alertaPendente": null,
      "somaPorDirecaoDistinta": 100,
      "recebidosUltimoLog": 120,
      "diferencaRecebidosMenosSomaDirecoes": 20,
      "identidadeRecebidos": { "confere": true },
      "reconciliacaoRecebidosVsLocais": { "confere": true, "diferencaEsperadaExplicavel": 2 },
      "direcaoUltimoLogVsLocais": { "confereEntradas": true, "confereSaidas": true },
      "saidaLocalZerada": false
    }
  }]
}
```

## 3. Equações de checagem (todas impressas em `checagens`)

Sejam `E/S/A/I` as contagens **distintas** locais por direção
(`ENTRADA`-só, `SAIDA`-só, `AMBAS`, `INDETERMINADA`) após a 1ª coleta.
Atenção: `AMBAS` é **1** documento distinto, mas conta nos dois filtros
(e nos dois totais do log).

1. **Soma local**: `E + S + A + I == total de documentos locais`
   (`somaDirecoesConfereTotalLocal`).
2. **Identidade do log**: `recebidos == docsNovos + docsUpgrade + qtdEventos + duplicados + qtdQuarentena`
   (`identidadeRecebidos.confere`; `null` se alguma parcela não existir —
   banco pré-v36 — nunca `false` inventado).
3. **Reconciliação recebidos × locais** (banco do script nasce vazio, logo
   locais == aplicados nesta coleta):
   `recebidos − (E+S+A+I) == docsUpgrade + qtdEventos + duplicados + qtdQuarentena`
   (`reconciliacaoRecebidosVsLocais.confere`). Em base real pré-existente,
   vale o **delta** da rodada (`docsNovos`), não o total acumulado.
4. **Direção do log × direção local**:
   `qtdEntradas(log) == E + A` e `qtdSaidas(log) == S + A`
   (`direcaoUltimoLogVsLocais.confere*`; o log inclui `AMBAS` nos dois
   totais, conforme `dfe-sync`).
5. **Pendente**: `pendente > 0` é destacado (`alertaPendente` + alerta no
   console) — coleta não drenada **não** é sucesso silencioso.
6. **Cursor à frente**: `cursorAhead = ultNsu > maxNsu` (anomalia; ver §6).

## 4. Checklist derivado dos testes automatizados (QA-03/05/07/10)

Fonte: `tests/unit/dfe-saida-coleta.test.ts` — **5/5 verdes nas frentes
A/B** (não reexecutado nesta frente; reexecutar no CI antes do GO e anotar
a run). Cada caso automatizado tem uma prova real correspondente:

| ID | Cenário automatizado (esperado) | Prova real correspondente |
|---|---|---|
| QA-03 | Lote misto entrada+saída+`AMBAS`+cancelamento classifica 1-a-1 (3 entradas / 4 saídas contando a `AMBAS` nos dois filtros, 6 distintos, 0 `INDETERMINADA`; evento 110111 marca `CANCELADO`) | `documentosPorDirecao` + `documentosPorModeloStatus` + `amostrasMascaradas` da empresa mista (§1) |
| QA-05 | `syncAll`: empresa só-emissora sai com `SAIDA=2`; só-receptora com `ENTRADA=2`; empresa sem movimento responde `137` sem erro | O script prova **uma** empresa por execução; rodar §1 na mista e, se houver, numa só-emissora conhecida. O `137` drenado: `ultimoLogColeta.cStat` 137 com `pendente=0` |
| QA-07a | Loop multi-lote 50/50/20 (`ult<max` nos 2 primeiros) drena 120 docs em 1 invocação (60 entrada/60 saída) | `cursor.pendente==0` após empresa com >50 pendentes + identidade do log (§3.2) |
| QA-07a (critério `ult<max`) | Lotes menores que 50 com `ult<max` também continuam drenando (8/8/4) | Idem — pendente zerado qualquer que seja o tamanho do lote; um pendente residual = bloqueante (§6, B3) |
| QA-10 | `procNFe` de terceiro total → quarentena `attribution_mismatch`, nada arquivado, cursor avança | `quarentenaAbertaPorReasonCode` contendo só `attribution_mismatch` de terceiros (§1 passo 8); cursor drenado prova que a fila não travou |

## 5. Matriz de execução real (preencher na rodada §1)

| ID | Cenário | Pré-condição | Passos | Resultado esperado | Resultado obtido | Severidade | Evidência |
|---|---|---|---|---|---|---|---|
| EVID-01 | Drenagem completa | Empresa mista, janela P definida | §1 passos 5–6 | `pendente==0`, `cursorAhead==false`, sem `alertaPendente` | _(preencher)_ | Bloqueante se falhar | JSON `empresas[0].cursor/checagens` |
| EVID-02 | Identidade do log v36 | Coleta real executada | §1 passo 6 | `identidadeRecebidos.confere==true`; reconciliação (§3.3) `true` | _(preencher)_ | Bloqueante se falhar | `ultimoLogColeta`, `checagens` |
| EVID-03 | Emitidas portal × sistema | N contado no portal (janela P) | §1 passo 7 | `SAIDA+AMBAS == N` (canceladas à parte) | _(preencher)_ | Bloqueante se `SAIDA+AMBAS==0 && N>0` | Print portal + contagens locais |
| EVID-04 | Recebidas portal × sistema | M contado no portal (janela P) | §1 passo 7 | `ENTRADA+AMBAS == M` | _(preencher)_ | Bloqueante se divergir | Print portal + contagens locais |
| EVID-05 | Quarentena de próprias | Itens abertos listados (§1 passo 8) | Classificar próprio × terceiro | 0 próprias pendentes; terceiros só com `attribution_mismatch` | _(preencher)_ | Bloqueante se própria pendente | `quarentenaAbertaPorReasonCode` + classificação |
| EVID-06 | Indeterminadas | Coleta nova drenada | §1 passo 9 | `INDETERMINADA==0` ou lista justificada item a item | _(preencher)_ | Bloqueante se injustificada na coleta nova | `documentosPorDirecao` |
| EVID-07 | Direção log × local | Log v36 presente | §1 passo 6 | `confereEntradas && confereSaidas == true` | _(preencher)_ | Bloqueante se divergir | `checagens.direcaoUltimoLogVsLocais` |
| EVID-08 | Idempotência (legado) | Mesma rodada do script | Reprocessar mesmo lote (local) | `duplicatas==0` e total inalterado na 2ª passada | _(preencher)_ | Bloqueante se duplicar | Campos legados `persistencia`/`fluxo` |

## 6. Critérios GO / GO COM RESSALVAS / NO-GO

### Bloqueantes — qualquer um reprova (NO-GO)

- **B1 — Saída zerada com portal > 0**: `SAIDA + AMBAS == 0` no sistema e
  `N > 0` no portal (o bug original). Sinal no JSON:
  `checagens.saidaLocalZerada == true`.
- **B2 — Quarentena de documento próprio pendente**: item aberto cujo
  documento é atribuível à consulta (emitente/destinatário/tomador/autXML
  == CNPJ consultado) sem resolução/replay — com `reasonCode` plausível ou
  sem motivo nenhum (sem motivo é o caso mais grave). Terceiro total com
  `attribution_mismatch` **não** é bloqueante.
- **B3 — Pendente silencioso**: `cursor.pendente > 0` ao fim da prova sem
  alerta/retomada — ou pendente com erro/backoff não registrado. Pendente
  transitório com `alertaPendente` + retomada agendada é ressalva, não
  bloqueante.
- **B4 — Reconciliação quebrada**: `cursorAhead == true` (`ultNsu > maxNsu`),
  ou qualquer equação do §3 falsa (`identidadeRecebidos`,
  `reconciliacaoRecebidosVsLocais`, `direcaoUltimoLogVsLocais`,
  `somaDirecoesConfereTotalLocal`), ou lacuna de NSU entre o cursor e os
  documentos locais sem explicação no log.
- **B5 — Trilha incompleta**: coleta real sem linha correspondente em
  `dfe_sync_logs` (em banco pós-v36, `ultimoLogColeta.disponivel == false`
  ou `colunasV36Presentes == false` sem justificativa de migração), ou
  `INDETERMINADA > 0` da coleta nova sem justificativa individual.

### GO COM RESSALVAS (não bloqueante; plano de ação registrado)

- Quarentena aberta só de terceiros (`attribution_mismatch`) — comportamento
  correto; acompanhar volume.
- `INDETERMINADA` **legada** (pré-`consultaCnpj`) justificada item a item;
  coleta nova com 0.
- `porSchema: "nao-persistido"` — limitação de evidência conhecida
  (persistir `schema_name` em `dfe_documents` fica como melhoria futura);
  não afeta direção/drenagem provadas.
- Cobertura parcial de portais/modelos: prova real feita em NF-e (55);
  CT-e/MDF-e `(sync-servico)` sem prova real ainda.
- Lentidão de fila/PDF, mensagens pouco claras, teto de 5000 itens na
  leitura de quarentena sinalizado (`possivelTruncamento`).

### GO

Todas as linhas EVID-01…08 verdes, nenhuma bloqueante B1–B5, e portal ×
sistema batendo na janela P nos dois lados (emitidas **e** recebidas).

### Recomendação desta frente (estado atual)

**NO-GO para produção real neste momento** — não por defeito encontrado,
mas por ausência de prova real: nesta fase o script foi validado apenas em
sintaxe/transform (§7) e a rodada do §1 ainda não executou contra a SEFAZ.
Basta executar o protocolo do §1 (empresa mista, drenar até `ult==max`,
portal N/M × sistema, quarentena de próprias = 0, `INDETERMINADA` = 0 ou
justificada) e preencher o §5 para trocar a recomendação por GO ou GO COM
RESSALVAS conforme §6. Uso em homologação/simulado não está bloqueado.

## 7. Validação feita nesta fase (sem executar contra a SEFAZ)

- Sintaxe/transform do script (comando e resultado no relatório da frente).
- `git diff --stat` restrito a `scripts/verify-dfe-flow.ts` e
  `docs/evidencias/dfe/` (nenhum arquivo de produção/teste alterado).
- O script **não** foi executado — nem simulado — nesta fase, por instrução
  expressa da frente (ele consulta serviços reais no modo normal).
