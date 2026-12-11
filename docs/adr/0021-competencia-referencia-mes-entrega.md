# ADR 0021 — Competência de referência × mês de entrega das obrigações

- **Status:** Aceita
- **Data:** 11/dez/2026
- **Decisores:** Equipe AurumBit Portal
- **Relacionados:** ADR 0009 (arquivos/automação documental), ADR 0010 (comunicação e entrega de clientes)

## Contexto

Documentos protocolados carregam uma competência de referência `AAAA-MM` (ex.: `11/2026`, mês apurado). A entrega/vencimento da obrigação ocorre no **mês seguinte** (`12/2026`): é a regra do escritório, independentemente do mês em que o operador está trabalhando.

O calendário (`listMonthOverview`) é indexado pelo **mês do `dueDate`**, e as baixas vivem em `obligation_deliveries` com identidade `(clientId, obligationId, dueDate)`. O código, porém, registrava a baixa no mês da competência e o painel de documentos consultava a baixa no mesmo mês. Efeitos observados:

- a entrega do documento de `11/2026` não aparecia baixada em `12/2026` (ficava pendente no calendário);
- quando o vínculo do cliente começava no mês da conferência, o `dueDate` calculado ficava antes do `dataInicio` e o protocolo inteiro falhava com “fora do período do vínculo”;
- o painel de documentos e o calendário discordavam sobre qual mês consultar.

## Decisão

1. **Invariante:** `deliveryMonth = competence + 1` e `competence = month(dueDate) − 1`. `mesReferencia` da obrigação continua definindo apenas *quais meses têm ocorrência* da recorrência; não define competência.
2. **Módulo puro único** em `shared/obligation-delivery.ts`: `shiftCompetence` (aritmética inteira, nunca `Date` local), `deliveryCompetenceOf`, `referenceCompetenceOf` e `resolveDeliveryDueDate`.
3. **Resolução estrita:** se o mês de entrega não é mês de ocorrência da obrigação, retorna erro tipado com a próxima ocorrência apenas **informativa**. Não desliza em silêncio para outro mês: o mapeamento precisa ser injetivo porque a baixa é identificada por `(cliente, obrigação, dueDate)`.
4. **`createRegisterDelivery`** (`electron/main/files/container.ts`) grava a baixa no `dueDate` resolvido e devolve o `dueDate`; competência inválida ou sem ocorrência gera erro acionável na conferência (`DELIVERY_MONTH_MISMATCH`).
5. **`obligations:documents`** resolve o mesmo `dueDate` pela regra da obrigação e consulta a baixa por ele; a listagem de arquivos e a checagem de duplicidade permanecem na competência de referência.
6. **O calendário** abre documentos, anexos e contagens com a competência de referência do mês exibido (mês anterior ao vencimento).
7. **`dataInicio` do vínculo deve ser ≤ `dueDate`.** O modal da conferência sugere o primeiro dia do mês de entrega e ajusta vínculo existente; `setDelivery` continua validando ocorrência real e período do vínculo (não foi relaxado).
8. **`dueDate` entra na trilha:** o evento `delivery.protocol_recorded` passa a carregar o `dueDate` baixado (o vencimento não é reproduzível depois, pois feriados e regras mudam) e `protocol_records.dueDate` é preenchido nos protocolos.

## Consequências

**Positivas**

- Baixa, calendário e painel de documentos passam a concordar: protocolo de `11/2026` marca a entrega de `12/2026`.
- Colisões de baixa entre competências deixam de existir (mapeamento injetivo).
- O `dueDate` efetivo fica congelado na trilha de auditoria e na tabela de protocolos.

**Negativas**

- Baixas históricas gravadas no mês da competência pela regra antiga não são encontradas pela nova navegação. Não há migração automática (o deslocamento pode gerar data inválida: dia 31, feriado, mês sem ocorrência); um backfill manual assistido pode ser feito se necessário.
- Protocolos de obrigações não mensais cuja competência não siga a convenção “mês anterior à entrega” passam a falhar com erro explícito até a competência ser corrigida na conferência.
- Ajustar `dataInicio` de vínculos retroativamente pode expor ocorrências passadas como atrasadas no calendário.

## Alternativas consideradas

1. **Deslizar para a próxima ocorrência (`nextDueDate`) em silêncio** — rejeitada: não injetiva (anual de dezembro: competências 10 e 11 resolveriam para o mesmo `12/12`) e pode saltar um ano.
2. **Relaxar `setDelivery` para baixa vinda de protocolo** — rejeitada enquanto `listMonthOverview` filtra por `dataInicio`: criaria baixa invisível no calendário. A correção é ajustar o vínculo, guiada pelo modal.
3. **Incluir `competence` na identidade da baixa (migração)** — postergada: só necessária se o produto exigir aceitar competências fora do calendário da obrigação.
