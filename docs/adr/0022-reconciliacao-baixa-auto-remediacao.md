# ADR 0022 — Reconciliação automática da baixa com autorremediação

- **Status:** Aceita
- **Data:** 11/dez/2026
- **Decisores:** Equipe AurumBit Portal
- **Relacionados:** ADR 0009 (arquivos/automação documental), ADR 0021 (competência de referência × mês de entrega)

## Contexto

O protocolo de um documento grava, em sequência, a baixa em `obligation_deliveries`, o vínculo `document_files.delivery_id` e o registro em `protocol_records`. Essas escritas não eram conferidas ponta a ponta depois do fato. Uma falha parcial (crash, erro de disco/banco, registro em `catch` silencioso) podia deixar:

- baixa sem vínculo com o arquivo (ou arquivo sem baixa);
- protocolo registrado sem linha em `protocol_records` (ou com `dueDate`/`deliveryId` nulos);
- arquivo apontando para baixa de mês divergente (dados da regra antiga, anterior ao ADR 0021).

Também não havia um lugar único que respondesse “esta entrega está consistente?” nem uma correção automática dos casos seguros.

## Decisão

1. **Verificação ponta a ponta por arquivo protocolado** (`registered`/`complemented`):
   `document_files.protocolStatus → dueDate resolvido pela regra → obligation_deliveries → document_files.delivery_id → protocol_records (dueDate/deliveryId)`.
2. **Autorremediação somente aditiva e segura**: cria a baixa ausente (via `setDelivery`, com todas as validações), preenche `delivery_id`, faz o backfill do registro de protocolo. Cada arquivo corrigido roda em **uma transação**; nunca apaga linhas, nunca altera o vínculo cliente↔obrigação e nunca toca no disco.
3. **Escalonamento em vez de chute**: vínculo inativo/ausente, vencimento fora do período do vínculo, competência sem ocorrência no mês de entrega, obrigação inexistente e baixa legada em mês divergente **não** são corrigidos automaticamente. O relatório devolve o motivo para o operador resolver na conferência. A baixa legada é preservada; apenas o vínculo do arquivo passa a apontar para a baixa correta.
4. **Idempotência**: uma segunda execução não encontra o que já foi corrigido. A identidade da baixa continua `(clientId, obligationId, dueDate)` e a resolução estrita do ADR 0021 garante o mapeamento injetivo.
5. **Execução**: no boot (cofre desbloqueado), após qualquer mudança documental (debounce de 3 s), ao abrir o painel de documentos, a cada 5 minutos e sob demanda pelo canal `obligations:reconcile`. `obligations:reconcileStatus` devolve o último relatório sem executar. O canal manual respeita a flag do módulo e o cofre desbloqueado.
6. **Auditoria**: cada correção e cada falha de correção gera `delivery.reconciled` na trilha encadeada do módulo, com cliente, obrigação, competência, `dueDate`, HMAC do caminho e sha256. O relatório (contagens e motivos) é devolvido ao renderer e exibido em “Consistência da baixa” no painel de documentos.
7. **Limites**: até 5.000 arquivos por execução (padrão 2.000) e até 500 itens no relatório; as contagens refletem todos os achados.

## Consequências

**Positivas**

- Consistência entre baixa, arquivo e protocolo é verificada e reparada sem intervenção.
- Falhas não corrigíveis ficam visíveis com motivo, em vez de ficarem silenciosas.
- Nada é destrutivo: o pior caso é “nada foi feito”.

**Negativas**

- É uma rede de segurança, não substituta da transação única no fluxo de protocolo (recomendação P0 da auditoria); a reconciliação roda depois.
- Itens que exigem decisão humana continuam pendentes até a conferência.
- O relatório vive em memória por sessão (a trilha de auditoria é o registro persistente).

## Alternativas consideradas

1. **Corrigir tudo automaticamente, inclusive vínculo e baixa legada** — rejeitada: alteraria o período do vínculo sem consentimento e poderia mascarar erro do operador.
2. **Só reportar, sem corrigir** — rejeitada: o objetivo é reduzir a pendência sem intervenção em casos objetivos (baixa/registro ausentes).
3. **Deslizar para a próxima ocorrência quando o mês de entrega não é ocorrência** — rejeitada pelo ADR 0021 (mapeamento não injetivo).
4. **Tabela própria de estado da reconciliação** — postergada: a auditoria encadeada já registra cada correção e o relatório em memória atende a UI.
