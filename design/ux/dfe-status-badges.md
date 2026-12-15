# UX Spec: Status badges e cores — DF-e

> **Proposta.** Especificação de 6 de dezembro de 2026 ainda não implementada: não existe
> `DfeState` nem `DfeStateBadge` em `src/`. O estado atual do módulo está em
> [Módulo DF-e](../../knowledge/modulo-dfe.md).

**Status:** Proposta de design (Time de Design)
**Data:** 06/dez/2026
**Escopo:** badges de estado para documentos fiscais distribuídos (DF-e) e ações de manifestação do destinatário
**Complementa:** `src/components/nfse/nfse-state-badge.tsx`, `src/components/ui/badge.tsx`, `docs/COLOR_SYSTEM.md`, `src/app/globals.css`
**Relacionado (não confundir):** estados de emissão NFS-e (`Rascunho`, `Processando`, `Emitida`, `Falha`, …) descritos em `design/ux/nfse-emissao.md`

---

## 1. Contexto e problema

O módulo de **DF-e** não trata da *emissão* de uma nota (ciclo de vida da NFS-e
emitida pelo próprio sistema), mas da *recepção/distribuição* de documentos fiscais
em que a empresa aparece como emitente, tomador, intermediário ou destinatário
via ADN Contribuintes. Por isso seus estados descrevem **disponibilidade do
documento** e **manifestação do destinatário**, não autorização/processamento.

Reutilizar os mesmos rótulos/cores da NFS-e causaria ambiguidade visual: um
badge verde "Emitida" (NFS-e) e um badge verde "Completo" (DF-e) significam
coisas diferentes. A regra deste documento é: **DF-e usa o mesmo *estilo* de
badge (`NfseStateBadge`), mas um conjunto próprio de estados, tokens e ícones**,
com cores escolhidas para não colidir semanticamente com os estados de emissão.

---

## 2. Princípios de distinção

1. **Mesmo molde visual, vocabulário próprio.** Forma, tipografia, padding e
   animação seguem `Badge`/`NfseStateBadge` (pílula arredondada, `text-[11px]`,
   `font-semibold`, ícone `h-3 w-3` com `gap-1`, crossfade 120 ms).
2. **Nenhum estado DF-e reutiliza rótulo de estado NFS-e.** Nem "Emitida",
   "Processando", "Rascunho", "DLQ" nem "Rejeitada" aparecem como estado DF-e.
3. **Cor nunca é o único diferenciador.** Todo badge tem ícone + texto; daltonismo
   e modo escuro são cobertos pelos tokens `pv-*` (ver `docs/COLOR_SYSTEM.md`).
4. **Cores semânticas por *ação necessária*, não por "sucesso genérico":**
   - neutro/informativo = documento apenas resumido (ainda não há XML completo);
   - atenção = ação pendente do operador (ciência);
   - positivo = documento completo disponível;
   - destrutivo (bold) = documento cancelado;
   - teal = manifestação já registrada (ato concluído, distinto de "disponível").
5. **Manifestação é ato fiscal irreversível** — ações de manifestação exigem
   confirmação forte (padrão `strong-confirm-dialog.tsx`), nunca um clique simples.

---

## 3. Estados DF-e e mapeamento de badge

### 3.1 Tabela de mapeamento

| Estado DF-e (token) | Rótulo (pt-BR) | Variante `Badge` | Tokens `pv-*` (texto / fundo / borda) | Ícone sugerido (lucide) | Semântica |
|---|---|---|---|---|---|
| `RESUMO` | Resumo | `info` | `--pv-info` / `--pv-info-soft` / `--pv-info-border` | `FileText` (ou `FileSearch`) | Documento conhecido apenas pelo resumo distribuído; XML completo ainda não disponível/baixado. |
| `AGUARDANDO_CIENCIA` | Aguardando ciência | `warning` | `--pv-warning` / `--pv-warning-soft` / `--pv-warning-border` | `Clock3` (ou `BellRing`) | Documento recebido e pendente de manifestação do destinatário; requer ação do operador. |
| `COMPLETO` | Completo | `success` | `--pv-success` / `--pv-success-soft` / `--pv-success-border` | `FileCheck2` | XML completo disponível (baixado/verificado); documento pronto para consulta/arquivo. |
| `CANCELADO` | Cancelado | `danger` (bold) | `--pv-danger` / `--pv-danger-soft` / `--pv-danger-border` | `FileX2` (ou `XOctagon`) | Documento cancelado no emissor/portal; não pode ser manifestado como operação válida. |
| `MANIFESTADO` | Manifestado | `teal` | `--pv-accent-2` (texto) / `color-mix(--pv-accent-2, 12%)` / `color-mix(--pv-accent-2, 30%)` | `FileSignature` (ou `CheckCheck`) | Manifestação do destinatário já registrada (ciência/confirmação/desconhecimento/operação não realizada). |

> **Observação sobre `teal`:** a variante `teal` do `Badge` já existe em
> `src/components/ui/badge.tsx` e usa `--pv-accent-2` com `color-mix`. Manter esse
> padrão garante contraste nos dois temas sem novo token.

### 3.2 Distinção explícita vs. NFS-e

| Aspecto | NFS-e (emissão) | DF-e (distribuição) |
|---|---|---|
| Pergunta que responde | "Em que ponto está a nota que *eu emiti*?" | "O que *recebi/distribuí* e o que falta fazer?" |
| Estados | `rascunho`, `processando`, `emitida`, `falha`, `substituida`, `cancelada`, `dlq`, `pendente`, `rejeitada` | `RESUMO`, `AGUARDANDO_CIENCIA`, `COMPLETO`, `CANCELADO`, `MANIFESTADO` |
| Verde (`success`) | `Emitida` (autorizada) | `Completo` (XML disponível) — mesmo hue, ícone `FileCheck2` vs. `CheckCircle2` |
| Âmbar (`warning`) | `Substituída` / `Pendente` | `Aguardando ciência` (ação pendente) — ícone `Clock3` vs. `RefreshCw`/`Clock` |
| Vermelho (`danger`, bold) | `Falha` / `DLQ` / `Rejeitada` | `Cancelado` (ato concluído) — ícone `FileX2` vs. `XCircle`/`AlertCircle` |
| Neutro (`info`) | `Processando` | `Resumo` (documento parcial) — ícone `FileText` vs. `Loader2` |
| Teal (`teal`) | não usado em estados NFS-e | `Manifestado` — exclusivo do DF-e para evitar colisão |

**Regra de implementação futura:** criar um tipo separado `DfeState` (paralelo a
`NfseState`) e um componente `DfeStateBadge` que reutiliza `Badge` + `cn`, com
`stateMeta` próprio. **Não** estender `NfseState` com os valores DF-e, para evitar
mistura de domínios em listagens e filtros.

---

## 4. Estados compostos / transições sugeridas

| De | Para | Gatilho | Observação de UI |
|---|---|---|---|
| `RESUMO` | `COMPLETO` | download/verificação do XML completo bem-sucedida | badge troca por crossfade 120 ms; toast "XML completo disponível" |
| `RESUMO` / `COMPLETO` | `AGUARDANDO_CIENCIA` | documento recebido sem manifestação registrada | badge âmbar com CTA "Manifestar" visível |
| `AGUARDANDO_CIENCIA` | `MANIFESTADO` | registro de manifestação aceito | badge teal; exibir tipo de manifestação + data |
| qualquer | `CANCELADO` | evento de cancelamento recebido/confirmado | badge vermelho bold; desabilitar ações de manifestação |
| `MANIFESTADO` | (sem retorno) | — | manifestação é irreversível na UI; correções exigem novo evento fiscal |

**Regra de ouro:** a UI **nunca** deriva o estado DF-e localmente a partir de
heurística; exibe o que o Main persistiu (mesma regra dos estados NFS-e).

---

## 5. Manifestação do destinatário — ações de UI

### 5.1 Conjunto de ações na linha/documento

| Ação | Rótulo | Variante botão | Ícone | Quando disponível |
|---|---|---|---|---|
| Baixar XML | "Baixar XML" | `secondary` (ou `outline`) | `Download` | quando existir XML (resumo ou completo); desabilitado com tooltip "XML ainda não disponível" em `RESUMO` sem payload |
| Ver XML | "Ver XML" | `ghost` | `Eye` | quando o XML estiver baixado/localmente disponível; abre prévia (modal/leitor) |
| Manifestar | "Manifestar" | `default` (accent solid) | `Stamp` (ou `FileSignature`) | documentos não cancelados e não manifestados; abre menu com as 4 opções |

**Disposição sugerida (linha da tabela / card do documento):**

```
[ Baixar XML ]  [ Ver XML ]  [ Manifestar ▾ ]
```

- Em larguras estreitas (≤ 768 px) as ações colapsam em menu `⋯` ("Mais ações")
  mantendo "Manifestar" como ação primária visível quando o estado for
  `AGUARDANDO_CIENCIA`.
- Alvos de clique ≥ 44 px; foco visível 2 px (`--pv-accent-solid`).

### 5.2 Opções do menu "Manifestar"

| Opção | Rótulo | Ícone sugerido | Cor semântica | Confirmação |
|---|---|---|---|---|
| Ciência da Operação | "Ciência da Operação" | `Eye` | `info` (neutro) | confirmação simples (dialog padrão) |
| Confirmação da Operação | "Confirmar Operação" | `CheckCircle2` | `success` | confirmação simples + aviso de irreversibilidade |
| Desconhecimento da Operação | "Desconhecer Operação" | `XCircle` | `danger` | **confirmação forte** (digitar token, padrão `strong-confirm-dialog.tsx`) |
| Operação não Realizada | "Operação não Realizada" | `Ban` | `warning` | **confirmação forte** (motivo obrigatório + token) |

**Regras:**

1. Cada opção exibe, além do rótulo, uma linha de ajuda curta (≤ 60 caracteres)
   descrevendo o efeito fiscal (ex.: "Registra que você tomou ciência do documento").
2. Opções destrutivas (`Desconhecer`, `Operação não Realizada`) usam estilo
   `danger`/`warning` no item do menu e exigem confirmação forte; as demais exigem
   apenas confirmação padrão com aviso de irreversibilidade.
3. Após sucesso, o badge passa para `MANIFESTADO` e o menu "Manifestar" é
   desabilitado com tooltip "Já manifestado em {data} — {tipo}".
4. Em caso de falha (4xx/5xx/timeout), **não** há retry automático; exibir erro
   traduzido e botão "Tentar novamente" (mesmo padrão da emissão NFS-e).
5. Toda manifestação gera evento de auditoria redigido
   (`dfe.manifestation.registered` com `tipo_evento`, `num_seq`, `chave_hash`,
   `actor_id`, `timestamp`) — sem CNPJ/CPF/valores.

### 5.3 Disponibilidade por estado

| Estado | Baixar XML | Ver XML | Manifestar |
|---|---|---|---|
| `RESUMO` | desabilitado (sem payload completo) | desabilitado | habilitado |
| `AGUARDANDO_CIENCIA` | habilitado | habilitado (se baixado) | habilitado |
| `COMPLETO` | habilitado | habilitado | habilitado (até manifestar) |
| `CANCELADO` | habilitado (se disponível) | habilitado (se disponível) | desabilitado ("documento cancelado") |
| `MANIFESTADO` | habilitado (se disponível) | habilitado (se disponível) | desabilitado ("já manifestado em {data}") |

### 5.4 Acessibilidade das ações

- Botões com `aria-label` incluindo o identificador redigido do documento
  (número/chave mascarada), nunca dados de terceiro.
- Menu "Manifestar" via `DropdownMenu` com `role="menu"`, itens `role="menuitem"`,
  navegáveis por teclado (`↑↓`/`Enter`/`Esc`).
- Confirmação forte: foco preso no dialog, devolvido ao gatilho ao fechar;
  `aria-live="polite"` anuncia o resultado.
- Estados desabilitados sempre com `title`/tooltip explicativo (não apenas cor).

---

## 6. Tokens e contraste (referência rápida)

Todos os pares abaixo seguem `docs/COLOR_SYSTEM.md` e passam WCAG 2.2 AA nos
dois temas. Nenhum token novo é necessário — reutilizam-se os existentes:

| Variante | Token de texto | Token de fundo | Token de borda |
|---|---|---|---|
| `info` (`RESUMO`) | `--pv-info` | `--pv-info-soft` | `--pv-info-border` |
| `warning` (`AGUARDANDO_CIENCIA`) | `--pv-warning` | `--pv-warning-soft` | `--pv-warning-border` |
| `success` (`COMPLETO`) | `--pv-success` | `--pv-success-soft` | `--pv-success-border` |
| `danger` (`CANCELADO`) | `--pv-danger` (bold) | `--pv-danger-soft` | `--pv-danger-border` |
| `teal` (`MANIFESTADO`) | `--pv-accent-2` | `color-mix(--pv-accent-2 12%)` | `color-mix(--pv-accent-2 30%)` |

**Regra de ouro do sistema (mantida):** tons claros do dark são só para texto;
fundo + branco usa `*-solid`. Badges usam texto colorido sobre fundo soft — nunca
branco sobre soft.

---

## 7. Critérios de aceite

- [ ] `DfeState` definido com os 5 valores (`RESUMO`, `AGUARDANDO_CIENCIA`,
      `COMPLETO`, `CANCELADO`, `MANIFESTADO`) — separado de `NfseState`.
- [ ] `DfeStateBadge` reutiliza `Badge` + `cn` com `stateMeta` próprio e ícones
      distintos dos badges NFS-e.
- [ ] Nenhum estado DF-e compartilha rótulo com estado NFS-e.
- [ ] Cores derivadas exclusivamente de tokens `pv-*` (sem hex solto em
      componentes).
- [ ] Ações "Baixar XML", "Ver XML", "Manifestar" implementadas com
      disponibilidade conforme §5.3.
- [ ] Menu "Manifestar" oferece as 4 opções com confirmação adequada (simples
      para ciência/confirmação; forte para desconhecimento/operação não realizada).
- [ ] Manifestação registra evento de auditoria redigido e atualiza o badge para
      `MANIFESTADO`.
- [ ] Acessibilidade: teclado, foco visível, `aria-label`, tooltips em
      desabilitados, `aria-live` no resultado.
- [ ] Contraste AA verificado em light e dark para todos os 5 badges.

---

## 8. N/A justificados

- `art-bible`, `map-systems`, `asset-spec` (projeto não é jogo): N/A.
- `design-system` (DESIGN.md completo) já existe na raiz; apenas referenciar a
  seção de tokens `pv-*` existente, sem duplicar.
- Implementação de código: **fora do escopo deste documento** (apenas design);
  a implementação segue em story separada.
