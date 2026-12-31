# Fluxo agêntico de obrigações

> **Status:** vivo · **Data:** 31/12/2026 · **Público:** desenvolvedores e operação ·
> **Fonte de verdade:** `electron/main/`, `src/lib/`, `shared/`

O módulo de obrigações percorre seis etapas encadeadas — cadastro, reconhecimento,
extração, protocolo, baixa e cobrança pelo calendário — com decisão explícita do
operador em cada ponto ambíguo.

---

## 1. Mapa de ponta a ponta

| Etapa | Entrada | Agente / módulo | Saída persistida |
| --- | --- | --- | --- |
| Cadastro | Departamento, obrigação, grupo, vínculo | `electron/main/db/repositories/obligations.ts` | `departments`, `obligations`, `client_obligations`, `obligation_groups` |
| Ingestão | PDF/JPEG do guia ou watcher | `conference-dropzone.tsx`, `watcher.ts` | `staging`, `document_jobs` |
| Reconhecimento | Moldes ativos + staging | `src/lib/document-recognition.ts` | `layout-matched`, `no-layout`, `ambiguous-layout` |
| Extração e provas | Âncoras do molde | `automation.ts`, `anchor-suggestions.ts` | `document_jobs.preview`, `evidence_json` |
| Protocolo | Decisão `register`/`replace`/`complement`/`keep` | `documents/protocol.ts`, `files/handlers.ts` | `document_files`, `protocol_records`, `protocol_trace_sequence` |
| Baixa e cobrança | `dueDate` da competência + 1 | `files/container.ts`, `obligations-scheduler.ts` | `obligation_deliveries`, `notifications` |

A regra estruturante é a separação entre **competência** (mês de referência do
documento) e **entrega** (mês seguinte, onde ocorre o vencimento e a baixa),
fixada no [ADR 0021](adr/0021-competencia-referencia-mes-entrega.md).

---

## 2. Cadastro de departamentos, obrigações e vínculos

1. **Departamento:** `createDepartment`, `updateDepartment`, `setDepartmentActive` e
   `deleteDepartment` em `electron/main/db/repositories/obligations.ts`. A exclusão
   é bloqueada quando existem obrigações vinculadas; a inativação remove o
   departamento do calendário, dos avisos e dos seletores de novas obrigações.
2. **Obrigação:** `createObligation` e `updateObligation` validam a regra com
   `obligationRuleIssues` (`shared/obligation-rules.ts`): recorrência
   (`mensal`, `bimestral`, `trimestral`, `semestral`, `anual`, `eventual`),
   `dia_fixo` (1–31) ou `dia_util` (1–15), `mesReferencia` (1–12) e
   `antecedenciaNotificacaoDias` (0–90). `normalizedRuleColumns` zera os campos
   incompatíveis antes de gravar. A sigla é única por departamento.
3. **Grupos e vínculos:** `applyGroup` e `pasteLinks` criam ou reativam
   `client_obligations` com `dataInicio` e `dataFim: null`. `updateLink` persiste
   também `sendToClient` (aviso ao cliente no protocolo). A reativação por
   `setClientObligationLink` nunca mantém `dataFim` anterior ao novo início.
4. **Guias de pagamento:** não são entidade de cadastro. São documentos
   reconhecidos por `document_templates` com âncoras de identidade, CNPJ,
   competência, `value` (`valor_guia`) e `protocol` quando o molde usa o papel de
   código de barras (`codigo_barras`). O valor e a linha digitável informados
   manualmente ficam em `document_files.manual_data_json` (`manualData`); o
   molde com âncora de barras não exige protocolo oficial
   (`shared/document-anchors.ts`).

---

## 3. Reconhecimento de documentos

`recognizeDocument` (`src/lib/document-recognition.ts`) executa quatro etapas puras
com a extração injetada:

1. **Planejar:** `templateStructure` aceita moldes ativos com 1–3 âncoras de
   identidade e no máximo uma âncora de CNPJ, competência e razão social.
   CNPJ ou competência ausentes não descartam o molde.
2. **Sondar:** moldes com `layoutSignature` idêntica extraem uma vez. As
   âncoras viajam em lotes de até 160 com `fieldName` sintético `p{g}_{i}` e
   são remapeadas ao nome real. Falha transitiva do lote cai para extração por
   grupo e depois âncora a âncora; `ENCRYPTED_PDF`, `INVALID_PDF` e
   `FILE_TOO_LARGE` falham rápido sem repetir spawns.
3. **Avaliar:** `evaluateTemplate` lê identidade, CNPJ (`extractUniqueCnpj`),
   razão social (`clientLegalNameMatches`), competência
   (`parseCompetenceWizard`) e obrigação ativa. A ordenação prioriza
   `evaluationLevel` (grau de resolução do destino) antes da pontuação bruta,
   para que um molde completo vença um parcial de confiança maior.
4. **Decidir:** `no-templates`, `no-layout`, `ambiguous-layout` ou
   `layout-matched`. `sameTarget` só suprime ambiguidade quando obrigação,
   cliente e CNPJ foram **resolvidos** e são iguais. A ambiguidade só considera
   candidatos do mesmo nível máximo.

O selo da fila vem de `conferenceQueueBadge` (`src/lib/conference-queue.ts`):
"Não parametrizado" fala somente de molde; "Cliente não identificado",
"Obrigação não identificada" e "Competência não identificada" indicam lacunas
após o layout reconhecido. Sugestões lexicais (`recognition:rankTemplates`) são
informativas e nunca alteram a decisão.

---

## 4. Extração de dados e certificado de evidência

`prepareArchive` (`electron/main/documents/automation.ts`) é a porta de
confiança do Main:

- Calcula `sha256`, extrai âncoras com `applyAnchorStrategy`
  (`anchor-suggestions.ts`) e resolve a competência por prioridade
  `override > protocol > text > ocr`, nunca por mtime ou nome de arquivo.
  A estratégia `regex` devolve somente os trechos casados, não o bloco inteiro.
- Valida a assinatura do layout (`validateLayout`), CNPJ do cliente ativo e
  razão social. Molde sem âncora de CNPJ marca `cnpj-client: n/a` sem exigir
  correspondência de CNPJ.
- Monta o certificado `RecognitionEvidence` (`shared/recognition-evidence.ts`)
  com nível ordinal N0–N4, provas `pass|fail|unknown|n/a` e denominador
  variável (`applicable`). `n/a` não barra progressão de nível; `status: 'auto'`
  só é atribuído com todas as provas aplicáveis em `pass` **e** identidade
  validada.
- `classifyAttention` cruza o certificado com os guardrails e define
  `attentionReason` e `autoProtocolEligible`. A correção humana da competência
  em `commitArchive` invalida a evidência antiga e força conferência.

---

## 5. Protocolo manual e automático

### 5.1 Guardrails

`evaluateAutoProtocolGuardrails` (`electron/main/documents/protocol.ts`) exige,
em ordem estável: opt-in de auto-protocolo do par, mandato ativo, ausência de
conflito, protocolo oficial válido quando o molde possui âncora de protocolo
(`isOfficialProtocol`: 6–40 caracteres alfanuméricos com ao menos 4 dígitos), e
evidência verificada ou confiança mínima de 90 quando não há evidência.

- **Automático (`direct`):** `jobs.commit` com `mode: 'direct'` e
  `obligations:protocol` com `enforceGuardrails: true` gravam
  `reviewStatus: 'direct'` e `actorType: 'system'`.
- **Manual (`review`):** qualquer lacuna ou conflito leva à Conferência. O
  operador informa protocolo/competência ou escolhe `replace`, `complement` ou
  `keep`. O envio só ocorre no clique explícito em Protocolar
  (`obligations:protocol`); `enforceGuardrails: false` registra
  `actorType: 'operator'`. Protocolo digitado manualmente reavalia a prova
  `protocol-official` e limpa `protocol-missing`.
- **Conflito:** `register` recusa qualquer outro protocolo ativo do mesmo par
  cliente/obrigação/competência, mesmo com hash diferente. `replace` aceita
  `targetFileId` explícito (validado contra cliente, obrigação, competência e
  estado arquivado) e marca somente aquele alvo como `superseded`;
  `complement` preserva os demais e cria `parentFileId`; `keep` grava
  `protocolStatus: 'pending'` sem baixa.

### 5.2 Numeração gerada

`recordProtocol` (`electron/main/db/repositories/protocol-records.ts`) grava uma
linha por `file_id` e atribui `traceCode` imutável `AUR-XXXXXX-000` por
`nextProtocolTraceCode`: sequência global persistida em
`protocol_trace_sequence` (inicializada na migração v59 e garantida antes de
cada incremento), corpo de 6 caracteres do alfabeto sem ambiguidade visual e
até 20 tentativas contra colisão, com índice único como barreira final. O
código aparece no painel, no visualizador e na conferência.

---

## 6. Baixa ao protocolar, reconciliação e canonicalização

`createRegisterDelivery` (`electron/main/files/container.ts`) resolve a
ocorrência do **mês de entrega = competência + 1** por
`resolveDeliveryDueDate` (`shared/obligation-delivery.ts`) e chama `setDelivery`
com `delivered: true`. A baixa é idempotente por
`(clientId, obligationId, dueDate)`, preserva o `completedAt` original e limpa o
aviso de vencimento correspondente. `replace` e `register` registram baixa;
`complement` e `keep` não.

O painel `obligations:documents` agenda `reconcileDeliveries`
(`delivery-reconciliation.ts`, ADR 0022), que confere
`document_files → obligation_deliveries → protocol_records` e autorremedia
inconsistências seguras sem apagar nada e sem rebaixar `canonicalized`. O
`ProtocolConflictDialog` exibe o protocolo ativo da competência e envia o
`targetFileId` escolhido.

`runCanonicalSweep` (`electron/main/files/canonical-worker.ts`) move **somente**
documentos `registered`/`complemented` para a árvore `DEPARTAMENTOS` e faz
backfill de `protocol_records`. Nunca protocola nem dá baixa: arquivos `none`
ou `pending` aguardam decisão humana.

---

## 7. Cobrança pelo calendário

1. **Cálculo:** `listMonthOverview` (`obligations.ts`) cruza vínculos ativos,
   obrigações ativas, departamentos ativos e clientes `active`, valida a regra
   com `obligationRuleIssues`, calcula `computeDueDate` com feriados nacionais e
   extras, aplica a vigência `dataInicio`/`dataFim` e junta
   `obligation_deliveries` por `(clientId, obligationId, dueDate)`.
2. **Avisos:** `startObligationReminderScheduler`
   (`electron/main/notifications/obligations-scheduler.ts`) roda no boot e a
   cada 6 horas. Para cada vínculo ativo cuja `dueDate - antecedencia` caia
   exatamente hoje, `insertNotificationIfAbsent` cria um aviso deduplicado por
   `(type, obligationId, clientId, dueDate)`. Não gera aviso para ocorrência já
   baixada nem para regra inválida.
3. **Encerramento:** dar baixa manual ou por protocolo remove o aviso daquela
   ocorrência e emite `notificationsChanged`. Inativar vínculo, obrigação,
   departamento ou cliente, ou excluir obrigação, dispara
   `pruneObligationNotifications` para eliminar cobranças órfãs. O badge de
   não lidos usa o mesmo limite da lista exibida.
4. **Limitação conhecida:** o gatilho é de dia exato. Se o aplicativo permanecer
   fechado no dia do gatilho, ou o vínculo for criado depois dele, a ocorrência
   não gera aviso retroativo; o calendário continua mostrando o vencimento.

---

## 8. Correções de lógica aplicadas

| Falha | Correção | Verificação |
| --- | --- | --- |
| Worker canônico protocolava e baixava arquivos `none`/`pending`/`keep` | `findPendingCanonicalFiles`, `canonicalizeOne` e `runCanonicalSweep` restritos a `registered`/`complemented`; remoção do auto-registro | `tests/unit/obligations-agentic-flow.test.ts` |
| `protocol_trace_sequence` sem linha em banco novo travava a sequência em `001` | `INSERT` defensivo em `nextProtocolTraceCode` e init incondicional na v59 | `tests/unit/obligations-agentic-flow.test.ts` |
| Segundo PDF da mesma competência virava outro `registered` | `registerProtocol` bloqueia por protocolo ativo do destino, não só por hash | `tests/unit/obligations-agentic-flow.test.ts` |
| Auditoria de sucesso do alvo emitida antes das validações | Evento movido para depois da gravação da substituição | `tests/unit/protocol-decisions.test.ts` |
| Evidência `n/a` travava N1/N2 em moldes sem CNPJ ou competência | `evidenceLevel` não bloqueia `n/a` | `tests/unit/recognition-evidence.test.ts` |
| Score bruto escolhia molde parcial e gerava ambiguidade indevida | Ordenação por `evaluationLevel`, ambiguidade só no nível máximo e `sameTarget` exige destino resolvido | `tests/unit/document-recognition.test.ts` |
| Razão social divergente ou competência fora da faixa competiam como nível 3 | `evaluationLevel` rebaixa provas reprovadas | `tests/unit/recognition-degradation.test.ts` |
| PDF inválido/criptografado disparava centenas de retries por âncora | `isFatalExtractionError` com fail-fast | `tests/unit/document-recognition.test.ts` |
| Estratégia `regex` devolvia o bloco inteiro da região | Hit construído com os trechos casados | `tests/unit/anchor-strategies.test.ts` |
| Override de competência no commit mantinha evidência obsoleta | Evidência invalidada e `direct` recusado quando há override | `tests/unit/documents-automation.test.ts` |
| `prepareArchive` e `registerProtocol` divergiam na porta de evidência e em barras de guia | Portão unificado e `shared/document-anchors.ts` separa barras de protocolo oficial | `tests/unit/files-mandate-integration.test.ts` |
| Avisos de vencimento ignoravam baixa e entidades inativadas | Scheduler consulta `obligation_deliveries`; `setDelivery` limpa aviso; `pruneObligationNotifications` nos eventos de inativação | `tests/unit/obligations-agentic-flow.test.ts` |
| `sendToClient` descartado por `updateLink` e `setLink` | Campo persistido e repassado pelo IPC | `tests/unit/obligations-agentic-flow.test.ts` |
| Reativação por grupo/colar preservava `dataFim` expirado | `dataInicio` aplicado e `dataFim` limpo | `tests/unit/obligations.test.ts` |
| Chip `AAAA-MM` rejeitado no diálogo de competência | `confirmCompetence` aceita `MM.AAAA` e `AAAA-MM` | `src/components/obligations/obligation-documents-panel.tsx` |
| Diálogo de conflito mostrava o documento entrante e não enviava `targetFileId` | Exibe o protocolo ativo e envia o alvo escolhido | `src/components/obligations/protocol-conflict-dialog.tsx` |
| Modal do dia mostrava itens do mês anterior ao trocar de mês; feriado só em dias vazios | Troca de mês fecha o modal; formulário de feriado disponível em qualquer dia | `src/components/obligations/obligations-month-view.tsx` |

---

## 9. Verificação

```powershell
npm run typecheck
npm run format:check
npm test
```

Os invariantes ponta a ponta ficam em
[`tests/unit/obligations-agentic-flow.test.ts`](../tests/unit/obligations-agentic-flow.test.ts).

---

**Referências:** [ADR 0021](adr/0021-competencia-referencia-mes-entrega.md) ·
[ADR 0022](adr/0022-reconciliacao-baixa-auto-remediacao.md) ·
[Reconhecimento de Documentos](../knowledge/reconhecimento-documentos.md) ·
[Protocolo e Substituição de Documentos](../knowledge/protocolo-substituicao-documentos.md) ·
[Banco de Dados e Migrações](../knowledge/banco-de-dados.md).
