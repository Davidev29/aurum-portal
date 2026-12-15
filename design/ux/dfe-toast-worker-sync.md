# UX Spec: Sistema de Toast Padronizado e Central DF-e (Worker + Pipeline de Consulta por CNPJ)

> **Documento histórico.** Registra a especificação aprovada em 7 de dezembro de 2026.
> Parte do descrito foi implementada; os nomes de componentes podem diferir do código
> atual (a barra do Worker vive em `dfe-bot-center.tsx`). Consulte
> [Módulo DF-e](../../knowledge/modulo-dfe.md) para o presente.

> **Template**: UX Spec
> **Status**: Approved
> **Author**: Time de Design (`ux-design` + `ux-review`)
> **Last Updated**: 07/dez/2026
> **Platform Target**: Desktop Windows (Electron + Next.js, viewports 1440, 1024, 768, 390)
> **Accessibility Tier**: Standard — WCAG 2.2 AA (`design/accessibility-requirements.md`)
> **Complementa**: `DESIGN.md`, `design/ux/dfe-central-raiz.md`, `design/ux/dfe-central-tabs.md`

---

## 1. Purpose & Player/User Need

O operador contábil chega à **Central de Notas Fiscais (`/central-notas-fiscais`)** querendo:
1. **Monitorar o estado do Worker Bot DF-e** num painel contido e legível sem que textos de telemetria estourem a caixa externa ou empurrem os controles para fora da tela.
2. **Disparar uma consulta SEFAZ (mTLS)** e acompanhar visualmente o status **real de cada CNPJ** (qual empresa está na fila, qual está sendo consultada agora, quantas notas e eventos foram encontrados em cada CNPJ, quais concluíram, quais entraram em proteção anti-656 e quais estão sem certificado), com uma animação fluida e elegante.
3. **Interagir com as linhas da tabela de documentos** (clique esquerdo para selecionar, clique direito para abrir o menu de contexto exatamente junto ao cursor, duplo clique para visualizar) sem que o popup apareça longe do mouse.
4. **Receber notificações (Toasts)** claras, padronizadas por categoria de evento (Sucesso, Erro, Aviso, Informação e Em Andamento), com estética refinada ("quiet luxury software" Linear), animações suaves de entrada/saída e empilhamento inteligente sem sobreposição desordenada nem duplicação.

---

## 2. Player/Operator Context on Arrival

O operador trabalha horas seguidas no aplicativo desktop com dezenas de empresas (e-CNPJs) cadastradas. Quando clica em "Consultar todos os e-CNPJ (SEFAZ)" ou "Consultar empresa", ou quando realiza downloads/cópias/verificações no sistema:
- Hoje, o bloco do Worker Bot usa `truncate` sem `min-w-0` no contêiner flex pai, fazendo a caixa estourar horizontalmente a borda direita da página.
- Hoje, a animação de busca mostra um texto artificial (`10... 20... 40... 100...`) que não reflete o progresso real por CNPJ.
- Hoje, o menu de contexto (`DfeRowContextMenu`) está dentro de `<div class="pv-page-transition">`, cujo `transform` CSS sequestra o `position: fixed` e desloca o menu centenas de pixels para longe do cursor.
- Hoje, o `<Toaster>` do Sonner não possui estética customizada por evento, o botão de fechar fica desalinhado, e múltiplos cliques empilham toasts de forma pobre e sobreposta.

---

## 3. Navigation Position & Entry/Exit Points

- **Posição na hierarquia**:
  - Sistema Global (`src/components/providers.tsx` + `src/app/globals.css`) para o motor de Toasts.
  - Rota de 1º nível `/central-notas-fiscais` (`Trabalho > Central de notas fiscais`) para o Worker Bot, Pipeline de Consulta SEFAZ e Tabela DF-e.
- **Entry Points**: Menu lateral "Central de notas fiscais", atalho de retorno de `/clients`, qualquer ação que dispare `toast.*` no aplicativo.
- **Exit Points**: Visualização de DANFE/XML (`DfePdfPreviewDialog`), filtro de empresa (`/clients`), download de XML/PDF.

---

## 4. Layout Specification & Component Inventory

### Zone A — Sistema Global de Toasts (`Toaster` + `globals.css`)
- **Container (`[data-sonner-toaster]`)**: `position: fixed`, `bottom-right`, `z-index: var(--pv-z-toast)` (80), `visibleToasts={4}`, `expand={true}`, `gap={10}`, `offset={20}`.
- **Anatomia do Card de Toast (`.pv-toast`)**:
  - Largura `380px` (máx `calc(100vw - 32px)`), `border-radius: 14px`, `padding: 13px 16px`, `background: var(--pv-panel)` (light) / `var(--pv-panel-2)` (dark), `box-shadow: var(--pv-shadow-float)`, `border: 1px solid var(--pv-border-strong)`.
  - **Barra de acento lateral (3.5px)** + **Chip tonal do ícone (28×28px, radius 8px)** identificando imediatamente a natureza do evento:
    - `success`: verde `--pv-success`, chip `--pv-success-soft`, borda `--pv-success-border`.
    - `error`: vermelho `--pv-danger`, chip `--pv-danger-soft`, borda `--pv-danger-border`.
    - `warning`: âmbar `--pv-warning`, chip `--pv-warning-soft`, borda `--pv-warning-border`.
    - `info`: índigo/slate `--pv-accent`, chip `--pv-accent-soft`, borda `--pv-accent-soft-border`.
    - `loading`: lavanda `--pv-accent-solid`, spinner fluido.
  - **Tipografia**: Título `13px`, `font-weight: 600`, `color: var(--pv-text)`, `line-height: 1.35`; Descrição `12px`, `font-weight: 400`, `color: var(--pv-muted)`, `line-height: 1.45`.
  - **Botão Fechar (`[data-close-button]`)**: Integrado no canto superior direito interno do card (`top: 10px, right: 10px`), `22×22px`, `border-radius: 6px`, sem flutuar para fora da caixa.

### Zone B — Bloco do Worker Bot DF-e (`DfeWorkerStatusBar`)
- **Caixa externa**: `w-full min-w-0 overflow-hidden rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel)] p-3.5 sm:px-4 shadow-sm`.
- **Estrutura interna responsiva**:
  - Cabeçalho com ícone do Bot (`36×36px`), título `Worker Bot de Coleta & Integridade DF-e`, badge de estado semântico (`Ativo em 2º plano` / `Sincronizando com a SEFAZ` / `Proteção anti-656 ativa`) e badge `SHA-256 & mTLS`.
  - **Pílulas de telemetria (flex-wrap, contidas na caixa)**:
    - `Acervo: N doc(s)`
    - `Verificação SHA-256: há X min`
    - `Última consulta SEFAZ: HH:MM`
    - `Próxima janela: MM:SS` (quando aplicável)
    - `Cooldown anti-656: N CNPJ(s)` (quando > 0)
    - `Pendentes de completude: N` (quando > 0)
  - **Ação à direita**: Botão `Verificar integridade` (`shrink-0`, largura total em mobile `< sm`, alinhado à direita em `lg+`).
  - **Garantia estrutural**: Todo flex child textual usa `min-w-0` e `break-words`, impedindo que qualquer linha empurre a largura além de 100% do container.

### Zone C — Painel de Animação e Progresso Real por CNPJ (`DfeSyncProgressPanel`)
- Substitui o bloco improvisado "Localizando notas: 10... 20... 40...".
- **Cabeçalho do Pipeline**:
  - Indicador animado de pulso mTLS + título da operação (`Sincronização SEFAZ em andamento` ou `Sincronização SEFAZ concluída`).
  - Contadores tabulares (`pv-num`): `Empresas: X/Y`, `Notas localizadas: N`, `XMLs salvos: M`.
  - Barra de progresso contínua (`height: 6px`, `rounded-full`) com preenchimento suave (`transition: width 320ms cubic-bezier(0.16, 1, 0.3, 1)`) + shimmer líquido.
- **Grid/Lista de Status Real por CNPJ**:
  - Exibe cada empresa do escopo com seu **Nome**, **CNPJ formatado** e **Estado em tempo real**:
    - `waiting` (Na fila): ícone de relógio discreto, badge `Na fila`.
    - `consulting` (Consultando SEFAZ / Baixando XMLs): borda lavanda `--pv-accent-soft-border`, fundo `--pv-accent-soft`, spinner ativo, contador ao vivo de notas localizadas/salvas.
    - `completed` (Concluído): ícone `CheckCircle2` verde, badge com resultado real (`N nova(s) nota(s)` ou `Acervo em dia · cStat 137`).
    - `throttled` (Cooldown anti-656): ícone `ShieldAlert` âmbar, badge `Proteção anti-656 (aguardar 1h)`.
    - `no_certificate` (Sem certificado): ícone `KeyRound` âmbar/cinza, badge `Sem e-CNPJ no cofre`.
    - `error` (Falha): ícone `AlertCircle` vermelho, badge com resumo do erro.
  - Permanece visível durante a consulta e por 8 segundos após a conclusão (com botão "Recolher painel" imediato), permitindo ao operador ler com calma o resultado de cada CNPJ.

### Zone D — Menu de Contexto e Popups da Tabela (`DfeRowContextMenu`)
- Renderizado via `createPortal(..., document.body)` para escapar do stacking context / `transform` de `.pv-page-transition`.
- Posicionado exatamente nas coordenadas `(clientX, clientY)` do clique, com cálculo real de `offsetWidth`/`offsetHeight` via `useLayoutEffect` para manter o menu colado ao cursor e dentro da janela (`viewport clamping`).

### Component Inventory Table

| Component | Source | Role |
|---|---|---|
| `Toaster` / `.pv-toast` | `src/components/providers.tsx`, `src/app/globals.css` | Sistema global de notificações padronizado por evento |
| `DfeWorkerStatusBar` | `src/components/dfe/dfe-worker-status-bar.tsx` | Painel contido de telemetria e verificação SHA-256 do Worker |
| `DfeSyncProgressPanel` | `src/components/dfe/dfe-sync-progress-panel.tsx` | Pipeline animado de busca SEFAZ com status real por CNPJ |
| `DfeRowContextMenu` | `src/components/dfe/dfe-row-context-menu.tsx` | Menu de contexto portado em `document.body` junto ao cursor |
| `DfeDocumentsTable` | `src/components/dfe/dfe-documents-table.tsx` | Tabela de documentos com toasts padronizados e IDs de deduplicação |

---

## 5. States & Variants

- **Loading / Syncing State**:
  - `DfeSyncProgressPanel` expande suavemente (`pv-anim-slide-up`), exibindo a barra de progresso e os cards de cada CNPJ mudando de `Na fila` → `Consultando SEFAZ...` → `Concluído / Cooldown / Sem e-CNPJ`.
  - Toast único (`id: 'dfe-sync-all'` ou `id: 'dfe-sync-company'`) acompanha o estado sem criar múltiplos toasts.
- **Populated / Idle State**:
  - `DfeWorkerStatusBar` mostra status `Ativo em 2º plano` e pílulas de telemetria dentro da caixa sem overflow horizontal.
- **Empty State**:
  - Quando não há documentos no filtro ou no modelo, exibe orientação clara e botão de ação rápida.
- **Error / Throttled State**:
  - Toasts de `warning` (cStat 656 ou empresas sem certificado) com `duration: 7000ms` e mensagem clara em português contábil; toasts de `error` com motivo legível e ação recomendada.

---

## 6. Interaction Map (PC: Mouse & Keyboard)

| Input | Target | Action |
|---|---|---|
| Clique esquerdo | Linha da tabela (`TableRow`) | Alterna seleção do documento (checkbox) |
| Clique direito (`ContextMenu`) | Linha da tabela (`TableRow`) | Seleciona a linha e abre `DfeRowContextMenu` exatamente em `(clientX, clientY)` via Portal |
| Duplo clique | Linha da tabela (`TableRow`) | Abre `DfePdfPreviewDialog` com DANFE e XML |
| Tecla `Escape` | `DfeRowContextMenu` / `Dialog` / `Toast` | Fecha o menu de contexto ou modal ativo |
| `Tab` / `Shift+Tab` | Todos os botões, comboboxes, linhas e ações | Navegação com anel de foco visível (`2px solid --pv-accent-solid`) |
| Hover sobre Toast | `[data-sonner-toaster]` | Expande a pilha de toasts e pausa o timer de auto-dismiss |

---

## 7. Data Requirements & Events Fired

- **Data Sources**:
  - `useDfeWorkerStatus` → `dfe:worker:status` (owner: `dfe-integrity-worker.ts`).
  - `useDfeSyncAll` / `useDfeSync` + `useDfeRealtimeBridge` → `dfe:sync:all`, `dfe:sync:run`, `dfe:progress`, `dfe:changed` (owner: `dfe-sync.ts`).
  - `useDfeDocuments` → `dfe:documents:list` (owner: `dfe-documents.ts`).
- **Update Frequency**:
  - Eventos `dfe:progress` em tempo real a cada empresa/lote NSU consultado e a cada XML salvo no disco.
  - Status do worker atualizado a cada 30s e invalidado ao fim de cada sync/sweep.
- **Null Handling**:
  - Sem `lastConsultationAt`: exibe `Aguardando 1ª ronda`.
  - Sem CFOP em resumo: exibe `—`.

---

## 8. Transitions & Animations

- **Entrada do Toast**: `340ms cubic-bezier(0.22, 1, 0.36, 1)` — desliza `translateY(14px) scale(0.96)` → `translateY(0) scale(1)` com fade-in limpo.
- **Saída do Toast**: `200ms cubic-bezier(0.4, 0, 1, 1)` — recolhe suavemente com fade-out sem corte brusco.
- **Pipeline de Consulta SEFAZ**:
  - Entrada do painel: `280ms var(--pv-ease-spring-soft)`.
  - Transição de estado de cada CNPJ: crossfade de cor/borda em `180ms ease` + `pv-anim-check-pop` no ícone ao concluir.
  - Barra de progresso: `transition: width 300ms var(--pv-ease-out-expo)` + onda luminosa (`pv-step-wave`).
- **`prefers-reduced-motion: reduce`**: Desativa ondas, rotações contínuas e transições de deslocamento, mantendo mudanças instantâneas de estado e cor.

---

## 9. Input Method Completeness & Accessibility Requirements

- [x] **PC Mouse**: Clique esquerdo, direito (menu na posição exata do cursor), duplo clique, hover nos toasts.
- [x] **PC Keyboard**: Todos os controles focáveis, `Escape` fecha menu/dialog, `Enter`/`Space` acionam botões.
- [x] **WCAG 2.2 AA Contrast**: Texto primário ≥ 15.9:1 (dark) / 17.7:1 (light); texto secundário ≥ 4.5:1; toasts nunca usam texto colorido de baixo contraste para o corpo da mensagem.
- [x] **Screen Reader (`aria-live`)**: Painel de sincronização com `role="status"` e `aria-live="polite"`; `DfeWorkerStatusBar` com `role="region"` e `aria-label`.

---

## 10. Localization & Copy Standards (Padronização de Mensagens de Toast)

Todas as mensagens de toast do módulo DF-e seguem o padrão **Título conciso (ação/estado) + Descrição estruturada (contexto/números/próximo passo)**, com IDs determinísticos para evitar empilhamento duplicado:

1. **Copiar chave de acesso (`id: 'dfe-copy-chave'`)**:
   - Sucesso: `"Chave de acesso copiada"` · description: `"44 dígitos copiados para a área de transferência (final ${chave.slice(-6)})."`
2. **Download de XML individual (`id: 'dfe-xml-${row.id}'`)**:
   - Completo: `"XML fiscal exportado"` · description: `"${filename} salvo com integridade SHA-256 verificada."`
   - Resumo: `toast.warning("Resumo fiscal exportado")` · description: `"O XML completo ainda aguarda liberação da SEFAZ pós-ciência."`
3. **Download de PDF/DANFE individual (`id: 'dfe-pdf-${row.id}'`)**:
   - Sucesso: `"DANFE (PDF) exportado"` · description: `"${filename} gerado e salvo com sucesso."`
   - Pendente: `toast.warning("DANFE completo indisponível no momento")` · description: `"Esta nota está em resumo SEFAZ. Use a visualização rápida enquanto o XML completo é coletado."`
4. **Exportação de XMLs em lote (`id: 'dfe-batch-xml'`)**:
   - Loading: `"Exportando lote de XMLs..."` · description: `"Preparando ${count} documento(s) fiscal(is) selecionado(s)."`
   - Sucesso: `"Lote de XMLs exportado"` · description: `"${count} arquivo(s) XML salvo(s) com sucesso."`
5. **Varredura de integridade do Worker (`id: 'dfe-worker-sweep'`)**:
   - Loading: `"Verificando integridade do acervo DF-e..."` · description: `"Conferindo hashes SHA-256 no disco e pendências de ciência."`
   - Sucesso: `"Integridade do acervo confirmada"` · description: `"${verified} XML(s) íntegro(s) no disco · ${repaired} autorreparo(s) · Proteção anti-656 ativa."`
6. **Consulta SEFAZ de todas as empresas (`id: 'dfe-sync-all'`)**:
   - Loading: `"Consultando SEFAZ (${idx}/${total}): ${companyName}"` · description: `"CNPJ ${formatCnpj} · ${located} nota(s) localizada(s) · ${saved} XML(s) salvo(s) no disco."`
   - Sucesso: `"Sincronização SEFAZ concluída"` · description: `"${totalCompanies} CNPJ(s) verificado(s) · ${totalSaved} documento(s) gravado(s) com hash SHA-256."`
   - Com alertas (sem certificado / cooldown): `toast.warning("Sincronização concluída com avisos")` · description detalhando quantos concluíram, quantos estão em proteção anti-656 e quantos precisam de certificado e-CNPJ.
7. **Consulta SEFAZ de empresa individual (`id: 'dfe-sync-company-${id}'`)**:
   - Loading: `"Consultando SEFAZ: ${name}"` · description: `"Autenticando mTLS para o CNPJ ${formatCnpj}..."`
   - Sucesso (com notas): `"Novos documentos coletados"` · description: `"${qtd} documento(s) fiscal(is) salvo(s) para ${name}."`
   - Sucesso (sem notas novas - cStat 137): `toast.info("Acervo em dia na SEFAZ")` · description: `"Nenhum novo documento distribuído para ${name} desde o último NSU."`
   - Cooldown (cStat 656): `toast.warning("Intervalo obrigatório da SEFAZ (cStat 656)")` · description: `"A Receita Federal exige aguardar até 1 hora entre consultas sem novas notas para o mesmo CNPJ."`

---

## 11. Acceptance Criteria

1. **Zero overflow no `DfeWorkerStatusBar`**: Em 1440px, 1024px, 768px e 390px, `scrollWidth <= clientWidth` na barra do Worker Bot e na página inteira; todos os badges, métricas e o botão "Verificar integridade" permanecem estritamente dentro da caixa bordada.
2. **Menu de contexto colado ao cursor**: Ao clicar com o botão direito em qualquer linha da tabela (em qualquer posição de scroll), `DfeRowContextMenu` abre a ≤ 4px das coordenadas `(clientX, clientY)`, respeitando as bordas da viewport via `createPortal(..., document.body)`.
3. **Animação de consulta por CNPJ em tempo real**: Ao acionar "Consultar todos os e-CNPJ (SEFAZ)" ou "Consultar empresa", o painel `DfeSyncProgressPanel` exibe a barra de progresso fluida e a lista real de CNPJs transitando pelos estados (`Na fila` → `Consultando SEFAZ` → `Concluído` / `Anti-656` / `Sem e-CNPJ`) com contagens reais de notas.
4. **Toasts padronizados e sem sobreposição quebrada**: Toasts de `success`, `error`, `warning`, `info` e `loading` exibem barra lateral semântica, chip de ícone tonal, botão fechar interno alinhado, animação spring de entrada/saída e deduplicação por `id`.
5. **Zero erros no console**: Navegação e execução completa dos fluxos em 1440, 1024, 768 e 390 sem erros de console ou `pageerror`.
