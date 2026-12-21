# AurumBit Portal — DESIGN.md

> Sistema de design do AurumBit Portal — cofre de acessos e sessões isoladas
> para portais públicos brasileiros (Electron + Next.js + Tailwind v4 + Radix).
> Linguagem visual derivada da referência **Linear** (catálogo awesome-design-md,
> pasta `linear.app`), adaptada para um **aplicativo desktop de uso prolongado**
> e para os dois temas (claro e escuro). Valores abaixo refletem **exatamente**
> o que está em `src/app/globals.css` e nos componentes de `src/components/`.
> Não documente token que não exista no código; mantenha os dois em sincronia.

---

## 1. Tema

**Resumo em uma frase:** "quiet luxury software" — canvas tinta-índigo
**elevado** (`#17171F`) com textura de filme (mesh índigo + grain) e um véu de
vidro "liquid glass" (iOS 26 em repouso: especular de 1px no topo da janela,
sidebar/header translúcidos com `backdrop-blur`) no escuro; o mesmo sistema de
textura/vidro em tom aquarela sobre o canvas frio no claro (tokens do claro
intocáveis); um único acento cromático (lavanda Linear `#5E6AD2`); hairlines
de 1px e ladder de superfícies carregam a hierarquia — nunca sombras pesadas
nem arco-íris.

- **Contexto:** app de gestão contábil/gov.br (kind: software), denso e técnico,
  para profissionais que usam o sistema o dia inteiro.
- **Símbolo:** a logo AurumBit (`public/Logomarca da empresa.png`) em chip de 44px.
- **Referência de linguagem:** Linear (cool greys, single accent, motion com
  overshoot contido). Nenhuma criação é afiliada à marca Linear.
- **Adaptação da referência:** Linear é dark-first; aqui o **tema claro foi
  derivado** do `inverse-*` do Linear (canvas branco puro → substituído por um
  canvas frio `#F6F6F8` com painéis brancos) e o escuro parte de `surface-1`
  `#0F1011`, elevado para `#101014` em 2026-11 e depois para `#17171F`
  (menos fadiga em sessões longas; contraste re-medido e aprovado).
- **Accent scarcity:** lavanda só em CTA primário, foco, item de navegação ativo,
  links e chips de identidade (gov.br). Semânticos (verde/âmbar/vermelho) só para
  estado. Nunca dois acentos decorativos.
- **Tipografia:** Inter (substituto aberto do Linear) com o stack de sistema
  como fallback — o app roda offline (Electron) e não baixa fontes.
- **Adaptação Mercury (2026-11):** a tela inicial ("Acessos", rota `/`) usa a
  superfície tonal do Mercury (catálogo awesome-design-md, pasta `mercury`):
  fills lavanda-pálida/noite-violeta, radius 12/32px, hierarquia por tamanho e
  cor, pill primário única por card. O acento do app é preservado. Nenhuma
  criação é afiliada à marca Mercury. Detalhes em §2 (Acessos) e §4.

## 2. Cores

### Escuro (`.dark` — padrão visual do app é o claro; o usuário escolhe)

| Token | Valor | Uso |
|---|---|---|
| `--pv-bg` | `#17171f` | canvas da janela (nunca `#000`) — elevado 2026-11-13 |
| `--pv-panel` | `#1f1f27` | surface-1: cards, sidebar (vidro `.pv-glass` sobre o canvas), header, dialog |
| `--pv-panel-2` | `#26262f` | surface-2: hover, chips, toolbar interna |
| `--pv-panel-3` | `#2d2d38` | surface-3: ícone ativo de seção |
| `--pv-inset` | `#13131a` | poços e trilhos |
| `--pv-border` | `#2d2d36` | hairline 1px padrão |
| `--pv-border-strong` | `#43434f` | hairline forte (inputs/hover) |
| `--pv-border-subtle` | `#23232c` | divisores internos |
| `--pv-text` | `#f2f2f6` | primário (15,9:1 no canvas) |
| `--pv-muted` | `#bec0ca` | secundário (9,8:1) |
| `--pv-faint` | `#9b9ea9` | terciário/labels (6,7:1 no canvas; 5,1:1 no panel-3) |
| `--pv-accent` | `#a5adff` | lavanda **texto** no escuro (8,5:1) |
| `--pv-accent-solid` | `#5e6ad2` | CTA sólido (branco sobre ele: 4,7:1 ✓ AA) |
| `--pv-accent-solid-hover` | `#6e77de` | hover do CTA (branco sobre: 4,8:1 ✓) |
| `--pv-accent-strong` | `#828fff` | lavanda clara ênfase |
| `--pv-accent-2` | `#8e94c8` | slate índigo (chips terciários) |
| `--pv-accent-soft` | `rgba(133,141,255,.13)` | fundo de seleção/ativo |
| `--pv-accent-soft-border` | `rgba(140,149,255,.32)` | borda do soft |
| `--pv-on-accent` | `#ffffff` | texto sobre CTA |
| `--pv-success` | `#3dd68c` | texto/estado válido |
| `--pv-success-solid` | `#1f7a3d` | fill verde com texto branco (5,4:1 ✓) |
| `--pv-success-soft` / `-border` | `rgba(61,214,140,.12/.28)` | tint |
| `--pv-warning` | `#fbb03b` | texto atenção |
| `--pv-warning-soft` / `-border` | `rgba(251,176,59,.11/.28)` | tint |
| `--pv-danger` | `#ff6369` | texto destrutivo (6,2:1) |
| `--pv-danger-solid` / `-strong` | `#d92d20` / `#b02a20` | fill destrutivo (4,8:1 ✓) |
| `--pv-danger-soft` / `-border` | `rgba(255,99,105,.12/.3)` | tint |
| `--pv-info` | `#a9b4cc` | texto informativo (slate-azulado) |
| `--pv-info-soft` / `-border` | `rgba(169,180,204,.12/.26)` | tint |

### Claro (`:root`)

| Token | Valor | Uso |
|---|---|---|
| `--pv-bg` | `#f6f6f8` | canvas frio (inverse-canvas adaptado) |
| `--pv-panel` | `#ffffff` | painéis de folha branca |
| `--pv-panel-2` | `#f1f1f4` | hover, chips, headers de tabela secudários |
| `--pv-panel-3` | `#e8e8ec` | trilhos fortes |
| `--pv-inset` | `#ededf1` | poços |
| `--pv-border` | `#e2e2e7` | hairline |
| `--pv-border-strong` | `#c7c7ce` | hairline forte |
| `--pv-border-subtle` | `#ececf1` | divisores |
| `--pv-text` | `#17181c` | primário (17,7:1) |
| `--pv-muted` | `#4e5058` | secundário (8,0:1) |
| `--pv-faint` | `#6e707a` | terciário (4,6:1 no painel) |
| `--pv-accent` | `#4e56c4` | lavanda **texto** no claro (6,0:1 ✓ AA) |
| `--pv-accent-solid` / hover | `#5e6ad2` / `#4e56c4` | CTA (branco: 4,7/6,0 ✓) |
| `--pv-accent-strong` | `#3f46a8` | ênfase profunda |
| `--pv-accent-2` | `#575e8a` | slate índigo |
| `--pv-accent-soft` / `-border` | `#ededfc` / `#d9d9f2` | tint de ativo |
| `--pv-success` / `-solid` | `#17753c` / `#1f7a3d` | texto/fill (5,8/5,4 ✓) |
| `--pv-warning` | `#b45309` | texto (5,0:1 ✓) |
| `--pv-danger` / `-solid` | `#b3261e` / `#d92d20` | texto/fill (6,5/4,8 ✓) |
| `--pv-info` | `#3f4c5e` | slate informativo |
| `--pv-success-soft/border`, `--pv-warning-soft/border`, `--pv-danger-soft/border`, `--pv-info-soft/border` | pares "soft" claro (`#edf7ef`/`#bfe5cc`, `#fbf3e4`/`#f0d7a8`, `#fcedeb`/`#f3c0b8`, `#eef0f5`/`#ccd2de`) | tints |

### Seleção, anel de foco, overlay, shimmer

- `::selection` — lavanda a 28–34% de opacidade.
- Foco: `outline: 2px solid var(--pv-accent-solid); outline-offset: 2px` (camada
  `base`). Inputs ganham também `box-shadow: var(--pv-ring)`
  (`rgba(94,106,210,.35)` / `rgba(130,143,255,.38)`).
- Overlay de modais (scrim): `--pv-glass-scrim` = `rgba(16,16,20,.4)` claro /
  `rgba(5,5,8,.55)` escuro + `backdrop-filter: blur(10px) saturate(1.15)`
  (`.expo-glass-effect`; a camada full-screen é exclusiva de modais).
- Skeleton shimmer: `rgba(255,255,255,.55)` claro / `.06` escuro.

### Canvas — textura + liquid glass (ambos os temas, 2026-11-13)

O canvas deixou de ser cor chapada: recebe **grain de filme** + **mesh** índigo
e veste um **véu de vidro** ("liquid glass" iOS 26 em repouso). Tudo fixo,
`pointer-events:none`, `z-index:-1` (atrás de todo conteúdo); nada anima.

| Camada | Token | Claro | Escuro |
|---|---|---|---|
| Mesh (3 radiais nos cantos, só lavanda→índigo) | `--pv-mesh` | α .22/.15/.16 sobre `#f6f6f8` | α .13/.11/.085 sobre `#17171f` |
| Véu vertical + especular 1px no topo | `--pv-veil-top` | `rgba(255,255,255,.14)` | `rgba(226,229,255,.06)` |
| | `--pv-veil-bottom` | `rgba(23,24,28,.05)` | `rgba(0,0,0,.3)` |
| | `--pv-edge-specular` | `rgba(255,255,255,.9)` | `rgba(226,229,255,.14)` |
| Grain (SVG `feTurbulence`, soft-light) | `--pv-grain-image` | `url("data:image/svg+xml,…")` (compartilhado) | idem |
| | `--pv-grain-opacity` | `.06` | `.05` |
| Vidro — fill | `--pv-glass-fill` | `rgba(255,255,255,.68)` | `rgba(31,31,41,.66)` |
| Vidro — fallback (sem `backdrop-filter`, via `@supports`) | `--pv-glass-fallback` | `rgba(255,255,255,.94)` | `rgba(31,31,39,.94)` |
| Vidro — blur / saturação / especular interno | `--pv-glass-blur` / `--pv-glass-saturate` / `--pv-glass-specular` | `20px` / `1.5` / `rgba(255,255,255,.8)` | `20px` (herdado) / `1.6` / `rgba(255,255,255,.1)` |

**`.pv-glass`** (superfícies reais de vidro — sidebar, header da shell, header
da sessão isolada, barra de ações fixa das Configurações): fill translúcido
(light `rgba(255,255,255,.68)` / dark `rgba(31,31,41,.66)`) +
`backdrop-filter: blur(20px) saturate(1.5/1.6)` + especular interno no topo
(`box-shadow: inset 0 1px 0`). Fallback sem suporte: `@supports not
(backdrop-filter)` → fill sobe para α `.94` (vidro vira painel quase opaco).

**Nunca em painéis/cards/tabelas/dialogs** (AA + performance); blur só nas
superfícies de função. Painéis seguem opacos.
**Sombreado de seleção/foco/overlay:** inalterados.

Contraste re-medido (`.preview/contrast.mjs` + medição na build): text 15,9 ·
muted 9,8 · faint 6,7 (canvas) / 5,1 (panel-3) · accent 8,5 — todos AA.
Texturas são estáticas: `prefers-reduced-motion` respeitado por construção.

### Escala `brand` (Tailwind, mapeada ao lavanda)

`brand-50…900` — `#f0f0fc #e3e3fa #c7c8f5 #a5adff #5e6ad2 #4e56c4 #3f46a8 #2f348a #23255f`.
Usada por utilitários legados (`text-brand-600` etc.). **Não introduzir novas
cores fora desta escada.**

### Semântica obrigatória

- `--pv-accent`, `--pv-success`, `--pv-warning`, `--pv-danger` são cores de
  **texto** (soft backgrounds). Fundo sólido com texto branco usa `--pv-*-solid`.
- Destrutivo nunca é só vermelho: peso 700 + tint + borda (`.pv-danger-surface`).

### Acessos (tela inicial) — linguagem tonal Mercury adaptada

Frame do card de acesso derivado do catálogo awesome-design-md (pasta `mercury`),
**adaptado**, não afiliado. Mercury entra pela **superfície, forma e tom** — o acento
de ação continua `--pv-accent-solid` (`#5E6AD2`, índigo a 2% de matiz do Mercury
`#5266eb`); adotar os dois criaria deriva dual-accent no mesmo pixel. Cards são
separados por **fill**, nunca por borda/sombra de repouso.

| Token | Claro | Escuro | Uso |
|---|---|---|---|
| `--pv-access-fill` | `#edecfb` | `#1e1e2a` | fill do card (lavender / night-raised Mercury) |
| `--pv-access-fill-hover` | `#e2e1f8` | `#242432` | hover — UM degrau tonal, sem translateY |
| `--pv-access-fill-active` | `#d7d6ef` | `#1a1a26` | press |
| `--pv-access-ink` | `#28253b` | `#ededf3` | título do acesso (plum-ink / on-dark) |
| `--pv-access-ink-2` | `#554e7b` | `#c3c3cc` | secundário (ink-secondary / fog) |
| `--pv-access-divider` | `rgba(40,37,59,.08)` | `rgba(237,237,243,.08)` | hairline do rodapé de ações |

Contraste no card (medido, WCAG): `#28253b` sobre `#edecfb` 12,7:1; `#554e7b` 6,5:1.
No escuro: `#ededf3` sobre `#1e1e2a` 14,1:1; fog `#c3c3cc` 9,4:1. Branco sobre CTA
`#5e6ad2` 4,7:1. Tudo ≥ 4,5:1 (AA).

## 3. Tipografia

- **Família:** `Inter` → `'Segoe UI Variable Text'` → `'Segoe UI'` → `system-ui`
  → `-apple-system` → `BlinkMacSystemFont` → `Helvetica Neue` → `sans-serif`.
  (`--font-sans` em `@theme`.)
- **Mono:** `ui-monospace` → `Cascadia Mono` → `JetBrains Mono` → `Consolas`
  (`--font-mono`) — usado em partições, thumbprints, códigos CID.
- **Pesos usados:** 400 (corpo), 500 (labels/eyebrows semibold discretos),
  600 (botões, títulos de card, headers), 700 (eyebrows de seção).
- **Tracking:** corpo `-0.011em`; títulos `-0.02em`; eyebrow `+0.13em` upper-case 10.5px.
- **Escala efetiva (Tailwind arbitrário):**
  - h1 de tela: 19px / 600 / `-0.02em` / `text-wrap: balance`
  - título de card/dialog: 15–20px / 600
  - corpo: 13–14px / 400–500
  - caption/labels: 11–12px
  - eyebrow: 10.5px / 700 / tracking `.13em`
  - métrica grande (StatCard): 20px / 600 / `.pv-num` (`tnum`)
- `h1,h2,h3` recebem `text-wrap: balance` **na camada `utilities`** (nunca fora
  dela: `text-wrap` reseta `text-wrap-mode` e quebraria `.truncate`).

## 4. Componentes

### Botões (`ui/button.tsx`, base `.pv-btn` em `globals.css`)
- Base: `rounded-[var(--pv-radius-control)]` (8px), `text-sm font-semibold`,
  shine hover (`.pv-btn::before`), press `scale .97`, ripple JS opcional.
- `default`: fill `--pv-accent-solid` + `--pv-on-accent`; hover `--pv-accent-solid-hover` + `shadow-md`.
- `secondary`: borda `--pv-border-strong` + painel; hover: borda lavanda, texto lavanda, fundo `--pv-accent-soft`.
- `ghost` / `outline` / `soft` / `link` / `destructive` (fill `--pv-danger-solid`, branco).
- Tamanhos: `h-10 px-4` padrão, `sm h-9`, `lg h-11`, `icon h-10 w-10`, `icon-sm`, `icon-xs`.

### Inputs (`ui/input.tsx`, `ui/select.tsx`, `ui/tabs.tsx`, `ui/switch.tsx`)
- 8px radius, borda `--pv-border-strong`, hover `--pv-accent-solid`,
  foco: borda lavanda + `box-shadow: var(--pv-ring)`. Sem sombra no hover (enxuto).
- Switch: trilho `--pv-border-strong` → checked `--pv-accent-solid`; thumb branco;
  `data-state` transição suave (expo, 200ms).
- Checkbox: checked → `--pv-accent-solid`, ícone Check com `pv-anim-check-pop`.
- Tabs: lista `--pv-panel-2` + hairline; aba ativa = `--pv-panel` com `shadow-sm`
  + `ring-1 --pv-border` + texto forte (**surface-lift**, não CTA lavanda).

### Cards (`ui/card.tsx`, `ui/primitives.tsx`)
- `pv-lift`: painel 12px, hairline, hover: `--pv-shadow-md` + borda forte (sem subir).
- `StatCard`: label 11px CAPS/faint (`break-words`/`[overflow-wrap:anywhere]`),
  valor 20px/600 `pv-num`; ícone em chip tonal (brand/success/warning/danger/teal=accent-2).
- `Toolbar`, `SectionTitle`, `SkeletonGrid`, `SkeletonTable`: mesma linguagem.

### Acessos — card de acesso (`app/page.tsx`, `.pv-access-card` / `.pv-access-logo`)

Tela inicial ("Acessos", rota `/`). Mercury adaptado (ver §2). Regras do card:

- **Sem borda nem sombra de repouso** — separação por `--pv-access-fill`;
  hover = UM degrau tonal (`-hover`), press = `-active`. Nada de `translateY`.
- Anatomia: cabeçalho (logo 72px em tile arredondado 18px, nome 16px/500
  `--pv-access-ink`, máx. 2 linhas via `line-clamp-2` + `title`; eyebrow de
  categoria 10px/500 uppercase `+0.14em` `--pv-access-ink-2`) → linha 1 de
  badges (sessões abertas primeiro, `AuthMethodBadges`, chip `gov.br`, estados
  de atenção: `Desabilitado` danger / `Automação com falha` warning) →
  linha 2 quieta: `Origem · automação` em `--pv-access-ink-2` + switch Ativo/Inativo
  à direita → rodapé com hairline `--pv-access-divider`: **uma** ação sólida
  ("Abrir portal", pill 40px, raio 32px, `--pv-accent-solid`) + ações
  translúcidas redondas (`variant="soft"`, `rounded-full`) para editar/menu.
- Favorito: estrela flutuante absoluta no canto superior direito (botão 40×40,
  ícone 20px), hover âmbar + `pv-star-pop`; `focus-visible:ring-2`.
- `Nativo`/`Personalizado` e `sem automação`/`automação ativa` são **texto**,
  não badge — badges só para o que pede atenção.
- Grid 1/2/3 colunas por **container query** (`@container` + `@min-[600px]`,
  `@min-[1080px]` — a sidebar alterna 264px/76px, invalidando breakpoints de
  viewport); gap 20px; `SkeletonGrid` permanece em sm/xl (estado de carga).
- Logos: `loading="lazy"` removido — 8 ícones de ≤ 35 KB, eager evita frame
  vazio no primeiro paint.

### Navegação (`components/app-shell.tsx`)
- Sidebar **dois modos**: completa 264px (≥ `lg`, 1024px) e **rail de ícones 76px**
  (< `lg`); **superfície de vidro** (`.pv-glass` — fill translúcido +
  backdrop-blur + especular no topo) sobre o canvas texturizado, borda
  direita hairline; transição `width` 200ms.
  Seções: OPERAÇÃO / TRABALHO / SISTEMA (eyebrow 10.5px faint, só no modo completo).
- No rail: rótulos ocultos, `title` nativo + `aria-label` com o nome do item, ícone
  32px centralizado (`justify-center`), seções ocultas, badge de sessões vira
  bolinha absoluta no ícone (`aria-hidden`); contador no header fica só ícone+número.
- Item: ícone chip 32px (`--pv-panel-2`, borda, radius 6px), label 13.5px/500;
  rail centraliza (`px-2`), modo completo alinha à esquerda (`lg:px-3`).
  **Ativo:** `--pv-accent-soft` + inset ring `--pv-accent-soft-border` + rótulo e ícone
  em `--pv-accent` (fundo lavanda suave, sem barra lateral).
  **Hover:** `--pv-panel-2`, ícone sobe para `--pv-panel-3`.
- Badge de sessões abertas: `--pv-success-solid` + texto branco, `pv-anim-check-pop`.
- Header 64px: **superfície de vidro** (`.pv-glass`), borda inferior hairline;
  breadcrumb crumb + nome da tela (`pv-anim-slide-right` a cada rota),
  relógio ao vivo ao centro (`xl+`), `ThemeToggle` (`components/theme-toggle.tsx`:
  lua/sol, ao lado do sininho; binário claro↔escuro, grava o tema explícito
  via `settings.set` e invalida o cache — o "Seguir o Windows" segue no select
  de Configurações) + `NotificationCenter` + chip de sessões à direita
  (chip: texto completo `xl+`, só ícone+contagem abaixo).
- Sessão isolada (`/session`) e barra de ações fixa das Configurações usam a
  mesma `.pv-glass` (nunca painéis opacos duplicando o vidro).

### Tabela (`ui/table.tsx`)
- Header: **sem preenchimento**, label 11px CAPS `--pv-faint` tracking `.08em`,
  borda inferior hairline. Linhas: hairline, `pv-row-hover` (lavanda 60% no hover).
- Wrapper `overflow-x-auto` (sempre) — scroll horizontal próprio, nunca da página.
- Células `px-3 sm:px-5`; colunas secundárias por **prioridade de viewport**:
  Clientes (Contato `lg+`, Tags/Criado `2xl+`) · Auditoria (ID `lg+`,
  Metadados `xl+`, coluna Detalhes sempre visível) · Certificados (Origem `xl+`,
  Clientes `2xl+`). Identidade (Nome/Titular) sempre visível.

### Skeleton de tela (`ui/primitives.tsx`, `.pv-skeleton`)
- `ScreenSkeleton` — variantes `access`, `table`, `cards`, `matrix`, `signature`,
  `settings`, `detail` e `list`, uma por arquétipo de tela de menu. Reserva a
  altura mínima do conteúdo real para não causar layout shift; o `PageHeader`
  continua real e montado fora do skeleton.
- Uso: `{isLoading ? <ScreenSkeleton variant="table" /> : <conteúdo real />}`.
  Cache quente (`staleTime` 30s + `keepPreviousData`) vence o skeleton: dados em
  cache nunca são trocados por placeholder.
- Acessibilidade: `role="status"` + `aria-busy="true"` + `<span class="sr-only">`
  com “Carregando dados…”; barras individuais `aria-hidden="true"`.
- Movimento: reusa o shimmer existente (`pv-shimmer`, 1.4s, `transform`) sobre
  `--pv-panel-2`; a resolução entra com `pv-anim-fade-up` (≤ 220ms). Sob
  `prefers-reduced-motion` o shimmer congela e o skeleton permanece visível.
- Não usar `animate-pulse` ad-hoc nas telas de menu; não confundir com o
  `BootLoader` da tela isolada `/session` (fora do escopo de menu).

### Feedback
- Toasts (sonner, `providers.tsx` + `.pv-toast` em `globals.css`): card 384px,
  radius 14px, painel opaco (`--pv-panel` / dark `--pv-panel-2`) + `--pv-shadow-float`.
  Padronização por evento via `data-type` + classes `pv-toast--{success|error|warning|info|loading}`:
  barra de acento lateral 3.5px (`inset box-shadow`), chip tonal de ícone 28x28
  (soft + border do tipo), título 13px/600, descrição 11.5px muted.
  Botão de fechar interno no canto superior direito (22x22, opacity .72 → 1 no hover),
  nunca flutuando fora do card. Empilhamento do Sonner preservado (`--y/--lift/--scale`
  com `transition: transform/opacity/height 320-360ms cubic-bezier(.22,1,.36,1)`);
  **nunca** `animation` de entrada sobre `[data-sonner-toast]` (quebra o stacking e sobrepõe toasts).
  `visibleToasts={4}`, `gap={10}`, `offset={20}`, duração padrão 4600ms.
  Regra de uso: todo toast recorrente/renovável usa `id` determinístico
  (ex.: `dfe-copy-chave`, `dfe-xml-${id}`, `dfe-sync-all`) para atualizar no lugar
  em vez de empilhar duplicatas. Copy padrão: título curto da ação/estado +
  descrição com contexto (contagens, CNPJ mascarado, próximo passo), pt-BR, `…` (nunca `...`).

### Central DF-e — Worker, pipeline de consulta e menu de contexto (2026-12-07)
- **Worker Bot no header (2026-12-09):** a barra `dfe-worker-status-bar.tsx` foi removida
  da Central de notas; a ação "verificar integridade" vive no popup enxuto do Bot no
  header (§11, atualizado em 16/12/2026). O painel de pipeline por CNPJ
  (`dfe-sync-progress-panel.tsx`) deixou de ser renderizado: o progresso da consulta
  é feedback de toast/`BuscaNotasDock`, não do popup do Bot.
- **Pipeline de consulta por CNPJ** (`dfe-sync-progress-panel.tsx`): painel substituindo
  o contador fictício `10… 20… 40…`. Cabeçalho com métricas tabulares (empresas X/Y,
  localizadas, XMLs salvos), barra fluida (`width 300ms --pv-ease-out-expo` + `pv-step-wave`),
  grid de cards por CNPJ com estados `waiting → consulting/saving → completed|throttled|no_certificate|error`
  (ícone + badge com texto, nunca só cor). Auto-recolhe em ~10s após concluir (botão fechar imediato).
- **Menu de contexto da linha**: sempre via `createPortal(..., document.body)` — dentro de
  `.pv-page-transition` (que tem `transform`/`animation`) um `position: fixed` é sequestrado
  pelo stacking context e o popup abria centenas de px longe do cursor. Posição = `(clientX, clientY)`
  com clamp real pela altura medida em `useLayoutEffect` (`offsetHeight`), não estimativa fixa.
- Dialog: `--pv-panel` 16px radius, overlay escuro + blur, `pv-dialog-in` spring.
- EmptyState: borda tracejada + ícone em chip accent-soft; `pv-anim-slide-up`.
- `Alert`: tint por variante + ícone Lucide; `role="alert"` só quando danger.

### Status (`components/status-badges.tsx`)
- Pills `rounded-full` 11px/600: success/warning/danger/outline — via `Badge`.

### Motion (`globals.css`, respeitando `prefers-reduced-motion`)
- Tokens: `--pv-ease-spring` `cubic-bezier(.33,1.24,.4,1)` · `--pv-ease-spring-soft`
  `(.25,1.1,.35,1)` · `--pv-ease-out-expo` `(.16,1,.3,1)` · `--pv-ease-in-out (.65,.05,.36,1)`.
- Durações: `--pv-dur-micro 120ms` · `--pv-dur-fast 160ms` · `--pv-dur-base 220ms`
  · `--pv-dur-slow 380ms` · `--pv-dur-modal 340ms`.
- Padrões: press `scale .96/.97`; listas com `pv-stagger`; entradas `pv-fade-up`;
  ícones `pv-anim-check-pop`; favoritos `pv-star-pop`; "ao vivo" `pv-live-dot`;
  páginas `pv-page-transition` na troca de rota (via `key={pathname}`).
- **Troca de tema (2026-11-13):** dissolução ("cross-fade") da janela inteira
  via View Transitions API (Chromium ≥111 / Electron) — `::view-transition-old/new(root)`
  com `animation-duration .5s` e curva ease-in-out `cubic-bezier(.45,0,.15,1)`
  (dissolução cinematográfica, meio 50/50). Disparo **só em troca efetiva** de
  tema, em `components/providers.tsx` (`ThemeSync`): montagem,
  `prefers-reduced-motion: reduce` e engines sem suporte fazem a troca
  instantânea. `useLayoutEffect` isomórfico aplica a classe `.dark` antes da
  primeira pintura (acabou o "flash" de tema errado no boot). Seletor de tema
  da página Configurações e `ThemeToggle` (header) compartilham o mesmo caminho.
- Cena de autenticação (`components/session/boot-loader.tsx` + `boot-loader.css`):
  "cofre" escuro índigo (#0e0e13→#0a0a0f), grade `rgba(133,141,255,.05)`,
  spinner duplo lavanda — tela única de espera para TODAS as autenticações.
- Banners de estado da sessão (sessions/page): erro→danger, autenticado→success,
  demais→warning — sempre via tokens, nunca cor fixa.
- Tudo respeita `@media (prefers-reduced-motion: reduce)`.

### Dark mode por classe (`@custom-variant dark`)
O Tailwind v4 por padrão amarra o variante `dark:` a `prefers-color-scheme` do SO —
diferente do seletor de tema do app (claro/escuro/sistema, toggle em Settings).
Para coerência, `globals.css` declara `@custom-variant dark (&:where(.dark, .dark *))`:
os utilitários `dark:` só valem sob `.dark` na `<html>` (aplicada pelo `ThemeSync`).

### Cascade & layers (regra de ouro desta base)
Tailwind v4 usa `@layer theme, base, components, utilities`. **Não usar regras
globais fora de camada**: elas vencem qualquer utility (especificidade
diferente não se aplica entre origens). Regras globais de elemento vivem em
`@layer base`; `.pv-*` em unlayered por ser API do design system.

## 5. Layout

- Janela Electron: 1380×900 padrão, **mínimo 768×680** (`minWidth` no main;
  reduzido em 2026-11-13 de 1024).
- Shell: sidebar 264px (≥`lg`) / **rail 76px** (<`lg`) + coluna principal; header
  64px; conteúdo `max-width: 1440px`, padding `16/24/32px` (`p-4 sm:p-6 lg:p-8`).
- Grid de cards: 2–3 colunas responsivas; stats em 3–4 col (`sm:grid-cols-2/3/4`).
  A grade de acessos usa **container queries** (`@container`, `@min-[600px]`/`@min-[1080px]`)
  porque a sidebar tem dois modos — breakpoints de viewport seriam mentirosos.
- Grids de conteúdo denso (forms da aba Aparência + letterhead 1fr/360px) vão a
  2 colunas só em `xl`; pares simples (quickcards Acessos, cards de sessão,
  dados do cliente + notas) permanecem `lg` (340px é suficiente); pares de
  formulário só em `sm+`; toolbars de busca com `basis-full` (full row) abaixo de `sm`.
- Páginas de formulário (settings): coluna `max-w-[980px]` centralizada.
- Unit base 4px; gaps 12/16/24/32; paddings de seção 24–32.
- Superfícies: canvas `--pv-bg` < painel `--pv-panel` < `--pv-panel-2` < `--pv-panel-3`.

## 6. Profundidade

| Nível | Claro | Escuro |
|---|---|---|
| 0 — canvas | `#f6f6f8` (sem sombra) | `#17171f` (sem sombra) |
| 1 — card | `#ffffff` + `--pv-shadow-sm` | `#1f1f27` + hairline |
| 2 — raised/hover | `--pv-shadow-md` | `#26262f` + hairline forte |
| 3 — overlay/top | `--pv-shadow-lg` | `#2d2d38` + `--pv-shadow-lg` |
| Focus | `outline 2px accent + offset 2px` | idem |

- No escuro a profundidade vem da **ladder**, não de sombras (bordas metálicas);
  o canvas carrega profundidade própria (mesh + grain + véu de vidro com
  especular de 1px no topo) — nunca replicar isso em área interna de conteúdo.
- O vidro (`.pv-glass`) é reservado às superfícies de **função** (navegação e
  barras de ação fixas): logo acima do canvas texturizado, abaixo dos painéis.
  O vidro de nível superior vive na **própria superfície flutuante**
  (`.pv-glass-surface`: menus, popovers, painéis e modais) e nos **controles**
  da camada de comando (`.pv-glass-control`: header, ações de modal); o modal
  usa só um scrim com blur contido (`.expo-glass-effect`). Nunca uma camada de
  vidro full-screen atrás de menus (ver §14).
- No claro, sombras de baixa opacidade (≤ 0,13) em camadas (`--pv-shadow[...]`).
- Cards elevam **só** sombra/borda — nunca `translateY` permanente. O card de
  acesso (`pv-access-card`) nem sequer usa isso: a elevação é **tonal**
  (`--pv-access-fill` → `-hover` → `-active`), a única exceção deliberada ao
  padrão de sombra — linguagem Mercury (profundidade como cor, não como sombra).

## 7. Do's e Don'ts

**Do**
- Usar exatamente os tokens `--pv-*` (nada de hex literal em tsx novo).
- Accent lavanda apenas em CTA, foco, nav-ativo, links e identidade gov.br.
- Hierarquia por ladder + hairline; sombras sutis só no claro.
- Radii: 8px controles, 12px cards, 16px painéis grandes/diálogos; status = pill.
- Números/tabelas com `.pv-num`; rótulos 11px CAPS com tracking.
- `prefers-reduced-motion` sempre respeitado; motion contido (≤ 380ms).
- Contraste ≥ 4,5:1 texto secundário; ≥ 7:1 primário.

**Don't**
- Não introduzir segundo acento decorativo (laranja, rosa, verde "só de enfeite").
- Não usar `#000` no canvas nem `#fff` puro em painéis do claro.
- Não usar `transition-all` (sempre propriedades explícitas) nem `outline-none`.
- Não substituir skeleton de tela por spinner nem por bloco `animate-pulse` avulso.
- Não usar regras globais sem camada (`@layer base` apenas).
- Não pintar fundo de seção inteiro com lavanda; soft tints apenas (exceção:
  os fills tonais dos cards da tela Acessos — ver §2/§4 — são componentes, não seção).
- Não "levantar" cards no hover (border + sombra apenas).
- **Acessos:** nunca borda/sombra de repouso no card (o fill separa), nunca duas
  ações sólidas, nunca nome de portal em peso ≥ 600, nunca badge para o que é
  texto quiet (origem/automação).
- Não usar branco sobre `--pv-accent` translúcido — sempre `--pv-on-accent` sobre `--pv-accent-solid`.
- Não dar `backdrop-filter` a cards ou tabelas; vidro só nas superfícies de
  função (`.pv-glass`), nas superfícies flutuantes (`.pv-glass-surface`), nos
  controles (`.pv-glass-control`) e no scrim do modal (`.expo-glass-effect`);
  nunca criar camada de vidro full-screen atrás de menus; não usar mesh fora de
  lavanda→índigo;
  não animar grain/mesh/véu (sempre estáticos); não remover o hairline estrutural
  da sidebar/header (o especular é enfeite, não fronteira).

## 8. Responsividade

- **Alvo real:** Electron desktop. Largura mínima **768px** (janela 768×680,
  2026-11-13). Telas fluidas até ultrawide (conteúdo limita em 1440px).
- **< 1024px (Compacto):** sidebar = **rail de ícones 76px** (rótulos ocultos,
  `title`+`aria-label`, seção eyebrows ocultas, badge de sessões como bolinha
  no ícone); relógio oculto; chip de sessões no header só ícone+contagem;
  breadcrumb sem nome do app (`sm-`); padding de conteúdo 16px; PageHeader
  compacto (padding 14px, ícone 36px, h1 17px); tabelas por prioridade de
  coluna (seção 4); tabs de Obrigações com scroll horizontal
  (`nowrap`+`overflow-x-auto`, antes `flex-wrap`); toolbars de busca full-row abaixo de `sm`.
- **≥ 1024px (Padrão):** sidebar completa 264px; relógio segue oculto até `xl`;
  padding 24px.
- **≥ 1280px (Amplo):** relógio visível (`xl`); Contato/ID visíveis; padding 32px.
- **≥ 1536px (Máximo) / ≥ 2xl:** Tags/Criado (Clientes), Clientes (Certificados)
  visíveis.
- **Em 1440×900:** grid de acessos = 2–3 colunas conforme a largura do
  container (container query); stats 3–4 col.
- **Diálogos:** `w-[calc(100vw-2rem)]` + `max-h-[92vh]` + footer empilhado
  (`flex-col-reverse`) — intactos; funcionam em 768px (verificado com shots
  reais em 768×640: Novo cliente, Novo acesso, Detalhes do evento).
- **Sessões isoladas (`/session`):** header chrome (`overflow-x-auto`,
  "Credencial manual" icon-only abaixo de `lg`), barra de URL e tiras com
  scroll horizontal próprio; janelas ≥ 860px.
- Safe areas, zoom mínimo, touch 44px: aplicáveis só como piso de robustez CSS
  (Electron é desktop); item do rail = 52px de altura (py-2.5 + ícone 32px).
- Console limpo em todas as rotas (768/1024/1280/1440) — verificado;
  `prefers-reduced-motion` desabilita a transição `width` do rail.
- Media queries do Tailwind medem a **área de conteúdo**, não o frame da janela
  (a ~16px de moldura no Windows, uma janela de 1024px tem viewport ~1008px —
  por isso "1024×680" exibe o rail; correto por design).

## 9. Prompt Guide (para agentes/devs)

Ao estender o sistema:

1. **Antes de criar componente:** verifique `src/components/ui/*` e `ui/primitives.tsx`.
   Reutilize `Button`, `Card`, `Badge`, `EmptyState`, `Alert`, `Field`, `Toolbar`,
   `StatCard`, `SectionTitle`, `SkeletonGrid`, `SkeletonTable`, `ScreenSkeleton`.
   Para estado de carga de tela, use `ScreenSkeleton` com a variante do arquétipo —
   nunca crie um `animate-pulse` novo.
2. **Cor:** escolha o token mais semântico (`--pv-accent-soft` para item ativo,
   `--pv-warning-soft` para estado), nunca hex.
3. **Texto destrutivo:** `text-[var(--pv-danger)]` + `pv-danger-surface` em blocos;
   fill só via `--pv-danger-solid`.
4. **Foco:** nunca remover outline; o anel global cobre tudo. Inputs usam ring lavanda.
5. **Animação nova:** declarar keyframes no `globals.css` com `prefers-reduced-motion`
   respeitado; usar `pv-anim-*` existentes antes de criar novos.
6. **Novo asset de tema:** sincronizar `:root` e `.dark` — os dois temas são obrigatórios.
7. **Canvas/vidro:** nunca adicionar `backdrop-filter` a cards ou tabelas;
   vidro só nas superfícies de função (`.pv-glass`), flutuantes
   (`.pv-glass-surface`), controles (`.pv-glass-control`) e no scrim do modal
   (`.expo-glass-effect`) — nunca uma camada full-screen atrás de menus.
   Grain/mesh são estáticos — não animar. Hex literais de
   textura vivem só em `globals.css` (tokens `--pv-mesh`, `--pv-veil-*`,
   `--pv-grain-*`, `--pv-glass-*`); nunca `#000` no canvas nem mesh fora de
   lavanda→índigo (um único acento cromático).
8. **Ícones:** Lucide (`lucide-react`), 18–20px, `strokeWidth` padrão, `aria-hidden="true"`
   quando decorativos; `aria-label` em botões só-ícone.
9. **Verificação:** `npm run build` → `out/` + `dist-electron/`; screenshots em
   768×640, 1024×680, 1280×800, 1440×900 (`.preview/responsive-shots.mjs`,
   dados reais via IPC); `npm run typecheck`; `npm test`; console limpo.

---

## 10. Padrões de interação e sobreposição (padronização)

### 10.1 Camadas (z-index) · tokens em src/app/globals.css
| Token | Valor | Uso |
|---|---|---|
| --pv-z-base | 0 | conteúdo |
| --pv-z-shell | 10 | sidebar/header .pv-glass |
| --pv-z-skip | 20 | link Pular para o conteúdo (só com foco) |
| --pv-z-notification | 30 | painel da central de avisos (popover, sem backdrop) |
| --pv-z-dialog-overlay | 40 | overlay de modal |
| --pv-z-dialog | 50 | superfície do modal |
| --pv-z-floating | 60 | dropdown/popover/select/tooltip (acima do modal, por design) |
| --pv-z-busy | 70 | overlay de operação crítica |
| --pv-z-toast | 80 | toasts Sonner |

Regra: nenhum componente usa z-[9999] ou z-50 literal. Todo position: fixed que precise escapar do header (.pv-glass tem backdrop-filter) deve ser portado via createPortal(..., document.body).

### 10.2 Sombra de sobreposição
- Modais e popovers usam --pv-shadow-float (3 camadas) + ring-1 ring-[var(--pv-border-strong)].
- Cards/superfícies usam --pv-shadow / --pv-shadow-md; hover apenas troca sombra, nunca desloca.

### 10.3 Motion
- Entradas de rota: 200ms (pv-page-in). Modais: 340ms (--pv-dur-modal). Toasts: 380ms (--pv-dur-slow). Press: 120ms (--pv-dur-micro).
- prefers-reduced-motion: reduce zera durações (CSS globals.css + MotionConfig reducedMotion=user).
- Framer Motion só em pontos de mount/desmontagem e microinterações; CSS mantém press/ripple/hover para não duplicar animação.
- whileHover nunca desloca (só cor/borda/sombra).

### 10.4 Modais de confirmação
- Sempre usar ConfirmDialog (src/components/confirm-dialog.tsx) com AlertDialog por baixo — nunca window.confirm/alert/prompt.
- variant=destructive para ações irreversíveis; busy para ações assíncronas com label Processando….
- Fechamento de janela com alterações não salvas: prevenir beforeunload (sem returnValue) e mostrar ConfirmDialog in-app; confirmar com allowCloseRef + window.close().

### 10.5 Acessibilidade mínima
- Alvos de toque >= 40px (preferir h-10 w-10 em ícones de header).
- Textos auxiliares >= 11px; validar contraste 4.5:1.
- :focus-visible nunca removido; anel --pv-ring.
- Escape em cascata: modal > floating > painel de avisos.

## 11. Bot DF-e no header + popup de busca em segundo plano (2026-12-09)

- **Bot Center** (`src/components/dfe/dfe-bot-center.tsx`): o Bot saiu da barra do worker
  e passou a viver no header do `app-shell.tsx` (antes do toggle de tema), visível apenas
  com o módulo DF-e habilitado. É o único ponto de identidade do worker no chrome do app. O rosto tem 22 px dentro do botão de 36 px (o alvo de toque não cresce).
- **Rosto** (`src/components/dfe/dfe-bot-face.tsx`, SVG próprio): quatro humores com
  microexpressões só em CSS puro (sem biblioteca de animação) - `working` (olhos varrem,
  antena pulsa, boca processa), `tired` (pálpebras caem, balanço lento), `excited`
  (quique com overshoot contido, olhos e brilho pulsando), `curious` (cabeça inclina,
  olhar lateral e pisca).
- **Ciclo ocioso** de 6 s por humor; estado real tem precedência: `running` ->
  trabalhando, `throttled`/backoff anti-656 -> cansado; varredura concluída -> animado por
  4,5 s. `prefers-reduced-motion` congela no humor `curious` (sem troca).
- **Popup enxuto (16/12/2026):** Popover Radix ancorado no ícone (`align=end`, 324 px máx.),
  sem véu nem blur de tela inteira, apenas a sombra local do popup. Conteúdo em
  `--pv-z-floating`; superfície `--pv-panel`, hairline `--pv-border`, sombra
  `--pv-shadow-float`. O menu é orgânico e mínimo: rosto + selo curto de estado
  (`Ativo`/`Sincronizando`/`Em cooldown`/`Indisponível`) + uma linha de resumo
  (acervo em dia ou só as pendências reais) + o botão "Verificar integridade".
  Sem bloco de telemetria e sem painel de pipeline dentro do popup: o feedback
  de consultas vive nos toasts e no `BuscaNotasDock`, e o popup não abre sozinho
  quando uma sincronização começa. O progresso por CNPJ (`dfe-sync-progress-panel.tsx`)
  segue alimentado pelo store, mas fora do Bot.
- **Worker bar removida (2026-12-09):** a barra da Central foi excluída (componente
  `dfe-worker-status-bar.tsx` removido); a ação de varredura vive no popup do
  Bot. Os formatadores e a ação compartilhada ficam em `dfe-worker-shared.ts`.
## 12. E-mail — assistente de conexão (2026-12-13)

- **Wizard em 4 passos** (`components/email/account-dialog.tsx`, substitui o formulário único): Provedor (cards selecionáveis dos presets) → Sua conta (e-mail, autenticação, senha com mostrar/ocultar) → Remetente (rótulo sugerido do e-mail, nome de exibição, padrão, servidores SMTP/IMAP em resumo + "Ajustar servidores" recolhível) → Conectar. Transição direcional `pv-anim-slide-left/right` ≤ 220ms; stepper com check nos concluídos (clicáveis para voltar) e linha de progresso; validação por passo. Na criação, nada é salvo antes do teste passar (canal `email:accounts:testDraft`, rascunho); escape explícito "Salvar mesmo assim" só no erro. Na edição, o passo de teste salva e testa a conta existente.
- **Animação dial-up** (`components/email/connection-animation.tsx`): cena SVG gerada por código (monitor CRT → modem com LEDs → globo) em tokens `--pv-*`, pacotes viajando pelo cabo (`pv-dial-packet`), LEDs piscando fora de fase (`pv-dial-led`), cursor piscando na tela (`pv-dial-cursor`), anéis ao redor do globo (`pv-dial-ring`) e lista de fases estilo Windows clássico ("Discando para… / Autenticando como… / Registrando na rede…") + barra de progresso. Só `transform`/`opacity`; o estado vem do IPC real (mínimo de exibição de 1,2 s) e a falha de autenticação marca o X na fase "Autenticando". `prefers-reduced-motion` congela tudo (bloco final do CSS).

### E-mail — diagnóstico de conexão (2026-12-13)
- Falha de teste SMTP nunca colapsa tudo em "senha inválida": o Main classifica pelas propriedades estruturais do erro do nodemailer (`electron/main/email/smtp-errors.ts` — `code`/`responseCode`/`response`/`command`) em códigos estáveis exibíveis: `smtp_auth_failed` (535), `app_password_required` (534-5.7.9, Google/Zoho 2FA), `smtp_auth_disabled` (535 5.7.139 Microsoft — SMTP AUTH/básica desativada, nenhuma senha resolve), `smtp_auth_unsupported`, `smtp_tls_error`, `smtp_timeout`, `smtp_network`. Resultado tipado `EmailConnectionTestResult` (`shared/types.ts`): `message`, `responseCode`, `smtpResponse`, `command`.
- Evidência sempre coletada: log `email.smtp_test_failed` (código, responseCode, nodeCode, comando, porta/TLS — nunca credenciais) e auditoria com `responseCode`/`smtpResponse`. A UI mostra a resposta crua do servidor em detalhes recolhíveis e o botão "Copiar diagnóstico" (provedor, servidor, usuário, autenticação e resposta — sem a senha). Outbox e sync IMAP reusam o mesmo classificador.
- Credencial colada é normalizada: trim no schema Zod (criação e rascunho) e, para `app_password`, remoção de espaços internos no wizard (agrupamento de exibição do provedor). Zoho fora do datacenter `.com` exige ajustar os hosts (hint nos servidores avançados).

### E-mail — login com Google (OAuth2/XOAUTH2, 2026-12-13)
- No wizard, Google abre já em **OAuth2** com o painel "Entrar com Google" (sem campo de senha): o botão abre o navegador no consentimento do Google; o retorno chega no loopback local do Main, os tokens vão para o cofre e o wizard segue para remetente/teste como edição. Senha/senha de app continuam disponíveis trocando a autenticação.
- SMTP (nodemailer) e IMAP (imapflow) autenticam com `accessToken` (AUTH XOAUTH2); o access token é renovado pelo refresh token com folga de 60 s. Falhas de sessão usam códigos próprios (`oauth_reconnect_required`, `oauth_client_not_configured`).
- Configuração do app OAuth em **Configurações de e-mail → Login com Google (OAuth2)**: Client ID (settings) + Client secret (cifrado no cofre, com badge de status). Segredo nunca volta para a UI. Variáveis `AURUMBIT_GOOGLE_CLIENT_ID`/`AURUMBIT_GOOGLE_CLIENT_SECRET` têm prioridade.

### E-mail — "Entrar com o Google": abertura do navegador (2026-12-13)
- O clique no login Google sempre tem efeito: a URL de consentimento é publicada por evento (`email:oauthUrl`) assim que o servidor loopback sobe e aparece no painel com **Copiar** enquanto se aguarda; `shell.openExternal` abre o navegador padrão do usuário. Se o navegador não abrir, o link continua copiável e o erro traz a URL.
- Sem Client ID configurado, o clique não sai do assistente: o próprio diálogo abre um painel inline (Client ID, segredo opcional e **Salvar e conectar**) e, ao salvar, já dispara o consentimento. **Ver instruções completas** continua levando a Configurações de e-mail. Falhas de login aparecem em Alert (topo do passo) + toast, e o Main registra `email.oauth_google_start`/`email.oauth_google_failed` no log.
- Ao trocar de provedor no passo 1, o tipo de autenticação é reaplicado ao preferido do provedor (Google → OAuth2), garantindo que o painel "Entrar com o Google" apareça.

### E-mail — correções da auditoria agêntica (2026-12-13)

- **Cliente Desktop/PKCE:** `configured` passa a exigir apenas o Client ID (`container.ts`); o segredo é opcional e continua cifrado no cofre. Trocar o Client ID envia `clientSecret: ''`, que apaga o segredo antigo (o Google mostra o segredo uma única vez). Antes, só Client ID preenchido fazia o botão "Entrar com Google" fechar o diálogo e navegar para Configurações, parecendo inerte.
- **E-mail verificado:** `id_token` (claims assinados) tem prioridade sobre o userinfo; e-mail com `email_verified` falso/ausente é recusado antes de criar/vincular a conta. Escopo `https://mail.google.com/` ausente no consentimento vira `oauth_scope_missing`; falta de refresh token é registrada em log.
- **Callback loopback:** valida o cabeçalho `Host` (só `127.0.0.1:<porta>`, RFC 8252 §8.3), traduz `access_denied`/`admin_policy_enforced` e a UI de espera orienta sobre `redirect_uri_mismatch`/`unverified app`.
- **Diagnóstico por provedor:** o `provider` do rascunho chega ao classificador; `535 5.7.14` vira `google_less_secure_blocked` (a saída é OAuth2, não senha de app) e Zoho com 535 vira `zoho_region_mismatch`. O `535` só casa como número inteiro. "Corrigir dados" leva Google a OAuth2 em vez de senha de app.
- **Zoho regional:** seletor de datacenter (`.com/.eu/.in/.com.au/.jp`) no passo de servidores, reescrevendo SMTP/IMAP e gravando `region`.
- **Segurança:** IMAP com `doSTARTTLS` obrigatório quando `secure:false`; `invalid_grant` apaga os tokens locais e marca `auth_error`; outbox trata erros de credencial como terminais; o cursor `deltaLink` do Graph não é apagado por um sync IMAP; "Copiar diagnóstico" mascara o usuário.
- **Pendente (atualizado em 15/12/2026):** o relay e o webhook de entrada do WhatsApp oficial, além do fluxo OAuth da Meta na interface. O Microsoft Graph está implementado de ponta a ponta (ver abaixo).

### E-mail — espera do consentimento: cancelar em vez de travar (14/12/2026)

- Durante a espera do consentimento, o diálogo permanecia não fechável por até 180 s e não havia como desistir. Agora o botão **Cancelar** e o fechamento do assistente abortam a espera pelo canal `email:oauth:cancel` (`{ provider }`), que encerra o `AbortController` no Main e fecha o servidor loopback.
- `runLoopbackAuth` aceita um `AbortSignal` e rejeita com `oauth_cancelled`; o timeout padrão caiu para **120 s**. Cancelamento exibe toast neutro, não erro.
- O popover ⓘ ao lado do login traz o passo a passo para obter o Client ID (Google e Microsoft) e lembra a alternativa de senha de app do Google, que exige 2FA.
- **Gate:** `npm run verify` verde - 175 arquivos, ≈1.474 testes, 0 falhas.

### E-mail — multiprovedor e Microsoft Graph (13/12/2026)

- **Pesquisa por provedor (fontes oficiais, dez/2026):** Google removeu "apps menos seguros" (mar/2025) - senha comum nunca autentica no SMTP; senha de app exige 2FA; OAuth2 com `https://mail.google.com/` é o caminho oficial. Microsoft 365 mantém SMTP AUTH básico até dez/2026 e depois o desabilita por padrão; OAuth/Graph é o método suportado. Outlook.com desabilita SMTP AUTH em muitos mailboxes novos. Zoho exige senha de app com 2FA e datacenter regional. Genérico segue SMTP/IMAP com senha.
- **OAuth generalizado:** `runLoopbackAuth` (Google e Microsoft; `runGoogleLoopbackAuth` preservado). id_token OIDC é a fonte primária de identidade; Google exige `email_verified`, Microsoft usa `preferred_username`/UPN, userinfo/`/me` como fallback.
- **Microsoft configurável:** Client ID em `emailMicrosoftOAuthClientId`, segredo selado em `email:oauth:microsoft`, env `AURUMBIT_MICROSOFT_CLIENT_ID/SECRET`, canais `email:oauth:microsoftStatus|setMicrosoftConfig|startMicrosoft`, escopos `openid profile email offline_access Mail.Send Mail.Read`.
- **Graph de ponta a ponta:** conta Microsoft/Outlook nasce com `transport='microsoft_graph'`; teste chama `/me/messages/delta`, envio usa `sendMail` (anexos inline até 3 MB), sincronização usa delta com cursor em `email_sync_state.delta_link` (`graph-sync.ts`; corpo cifrado no cofre, anexos apenas sinalizados).
- **Wizard:** OAuth2 sem login no passo Conectar dispara o consentimento ("Entrar com Google/Microsoft") em vez de falhar com `oauth_not_configured`; Microsoft 365/Outlook abrem em OAuth2 por padrão.
- **Gate:** `npm run verify` verde - 175 arquivos, ≈1.474 testes, 0 falhas (dez/2026).

---

## 13. Redesenho do módulo de notas fiscais + expo-glass-effect (2026-12-18)

- **Quadrinhos de loading** (pré-visualizações DF-e/NFS-e, `src/components/ui/preview-loading-animation.tsx`):
  6 painéis (`pv-comic-panel`) em cascata com delays 0/300/600/900/1200/1500 ms;
  `pv-comic-fill` (2.8s) e `pv-comic-sweep` (4.6s) com easing suave (`var(--pv-ease-in-out)`);
  `pv-comic-sparkle` 2.2s; aurora 7s; grid com `gap-3`. Estrutura de 6 painéis e classes
  `pv-comic-panel`, `pv-comic-fill`, `pv-comic-sparkle` preservadas.
- **PDF condicional** (`src/components/dfe/dfe-pdf-preview-dialog.tsx`,
  `src/components/fiscal/coletas-preview-dialog.tsx`): o iframe só é montado quando os dados
  do PDF estão carregados; a exibição exige o evento `load` (`iframeProntoKey`);
  sem o tempo mínimo `PREVIEW_MIN_MS` (1100 ms) para o PDF — o tempo mínimo permanece
  para o XML (`tempoXmlKey` + `PREVIEW_MIN_MS`).
- **Ordenação clicável** (`src/components/dfe/dfe-documents-table.tsx`,
  `src/components/fiscal/coletas-table.tsx`):
  - DF-e: EMPRESA CONSULTADA, EMITENTE, DESTINATÁRIO, VALOR, CFOP, CHAVE DE ACESSO
    (checkbox e AÇÕES fora).
  - NFS-e: Número, Empresa (só quando `showCompany`), Emitente, Competência, Direção,
    Situação, Origem, Chave (coluna de ações fora).
  - Ciclo de direção: nova coluna → asc; mesma coluna → asc → desc → asc
    (`nextSortDirection`). `aria-sort` no `<th>` ativo (`ascending`/`descending`);
    chevron ChevronUp (asc) / ChevronDown (desc) só na coluna ativa.
  - Comparadores/ordenação em `src/lib/fiscal-table-sort.ts` (`sortRows`, `nextSortDirection`,
    `compareText`, `compareNumber`, `parseCurrencyValue`, tipos `SortDirection`/`SortableColumn`).
  - `parseCurrencyValue` trata moeda pt-BR (`R$ 1.234,56` → 1234.56; ponto=milhar, vírgula=decimal),
    usada na ordenação da coluna VALOR do DF-e.
  - Os cabeçalhos de ordenação são focáveis (`tabIndex={0}`) e respondem a Enter/Space
    além do clique; `aria-sort` no `<th>` ativo.
  - Reordenação animada (FLIP) via `src/lib/use-flip-rows.ts`; linhas carregam
    `data-flip-id` (id estável da linha).
- **Modais fluidos** (`src/components/ui/dialog.tsx`, `src/components/ui/alert-dialog.tsx`):
  keyframes `pv-dialog-in`/`pv-dialog-out` suavizados (scale 0.96, translateY 14px, blur 6px);
  abertura 340ms / fechamento 240ms com `--pv-ease-in-out`; overlay `.pv-overlay` com fade
  260ms `--pv-ease-out-expo`; conteúdo ganha a classe `pv-dialog-glass`.
- **expo-glass-effect (nível superior)**: pacote `expo-glass-effect` (npm) não roda no web;
  o wrapper web `src/components/ui/expo-glass-effect.tsx` (`ExpoGlassEffect`, classe CSS
  `.expo-glass-effect`: backdrop blur 24px, translucência via `--pv-overlay`, borda fina,
  shadow) e a classe `.pv-dialog-glass` (vidro sutil sobre o painel do modal) foram criados.
  Aplicado a: overlay dos modais (`dialog.tsx`, `alert-dialog.tsx`) e a superfícies
  flutuantes portais via `src/components/ui/expo-glass-overlay.tsx` (`ExpoGlassOverlay`,
  camada full-screen `pointer-events-none fixed inset-0` com `ExpoGlassEffect` dentro,
  atrás do conteúdo): `DropdownMenuContent`, `PopoverContent` (inclui popup do Bot e
  combobox), `DropdownMenuSubContent`, menu de contexto da linha DF-e (`DfeRowContextMenu`),
  menu de contexto do Disk Explorer e o painel da Central de avisos
  (`notification-center.tsx`). Desvio documentado: a regra "vidro só em superfícies de função"
  (§6 e comentário em `globals.css`) foi relaxada para os overlays de modal e dos
  menus flutuantes, conforme o pedido de "sobreposição real" / "efeito de vidro de nível
  superior".

---

## 14. Correção da arquitetura do expo-glass-effect (2026-12-19)

- **Bug raiz:** `PopoverContent` e `DropdownMenuContent` renderizavam o overlay de vidro
  como irmão do conteúdo dentro de `*Primitive.Portal`. O `Portal` do Radix usa
  `asChild` e exige **um único filho React**: o segundo filho derrubava a árvore com
  `Primitive.div failed to slot onto its children`. Na prática, abrir o popup do Bot DF-e
  (ou qualquer dropdown) quebrava a interface inteira. Além disso, o overlay aplicava
  `backdrop-blur(24px)` na tela toda atrás de cada menu — alto custo de composição e app
  embaçado.
- **Arquitetura corrigida:** o vidro é o material da **própria superfície flutuante**,
  não uma camada atrás dela.
  - `.pv-glass-surface` (fill translúcido + `blur(18px) saturate(1.6)` + especular interno
    de 1px + sombra em camadas) em `DropdownMenuContent`/`DropdownMenuSubContent`,
    `PopoverContent`, menus de contexto (DF-e e Disk Explorer), painel da Central de avisos,
    `DialogContent` e `AlertDialogContent`.
  - `.pv-glass-control` (fill translúcido + especular + borda clara, com hover e
    `data-state=open` no acento) nos controles do header (Bot DF-e, tema, avisos, chip de
    sessões) e no botão secundário do `AlertDialog`.
  - `.expo-glass-effect` ficou restrito ao **scrim do modal**: blur contido de 10px; o
    dim vem de `.pv-overlay` (`--pv-glass-scrim`). Menus/popovers/painéis não montam
    camada full-screen.
- **Tokens novos (claro e escuro):** `--pv-glass-surface-*`, `--pv-glass-control-*`,
  `--pv-glass-scrim` / `--pv-glass-scrim-blur`.
- **Motion:** `pv-dialog-in/out` não animam mais `filter: blur` — `filter` no mesmo
  elemento desativa o `backdrop-filter` do vidro e o fill `both` retinha uma camada de
  composição para sempre. A entrada continua por opacity/scale/translate.
- **Regressão:** `tests/e2e/glass-surfaces.spec.ts` captura home, popup do Bot, Central de
  avisos, dropdown e modal (claro, escuro e 768px) e falha se uma camada de vidro
  full-screen reaparecer ou se uma superfície flutuante perder o material.

---

## 15. Relatório de documentos fiscais (2026-12-19)

- **Onde:** Central de notas fiscais → botão "Relatório" no header → modal `DfeRelatoriosDialog`
  (`src/components/dfe/dfe-relatorios-dialog.tsx`), montado só enquanto aberto (estado limpo a cada abertura).
- **Superfície:** o modal é o `DialogContent` existente — `.pv-glass-surface` (material na própria
  superfície) sobre o scrim `.expo-glass-effect`, centralizado, `max-w-3xl`, altura máxima de 92vh com
  rolagem interna. Nenhum token ou camada de vidro nova.
- **Formulário:** uma coluna com empresa (`DfeCombobox`), período (chips de presets + intervalo
  personalizado + dias específicos), modelos (chips com contagem, vazio = todos), direção (segmentado
  Todas/Entradas/Saídas com a explicação tomador/destinatário × prestador/emitente), switches
  (sem XML, canceladas, detalhar operações) e ordem. Rodapé fixo com resumo vivo (`N operações ·
  valor · sem XML · mínimo ≈ P páginas`) e as ações Cancelar/Gerar.
- **Resultado:** o mesmo modal troca para o estado pronto (badges de operações/páginas/recebidas/
  emitidas/sem XML/valor, prévia do PDF em iframe, aviso quando a lista detalhada é truncada) com
  "Gerar outro" e "Salvar PDF".
- **Acessibilidade:** grupos com `role="group"` e `aria-label`, chips com `aria-pressed`, campos com
  `label` associado, resumo em `aria-live="polite"`, foco movido para o resultado após a geração,
  fechamento bloqueado enquanto o PDF é montado.
- **Documento gerado (analítico, sem embutir as notas):** capa com filtros e indicadores, painel visual de
  gráficos (quem mais comprou/vendeu por valor, movimento mensal, composição por modelo e completude),
  resumo geral (operações por modelo, evolução mensal, situação e principais contrapartes) e uma seção por
  modelo (NF-e, NFC-e, CT-e, CT-e OS, MDF-e, GTV-e, NFS-e) com as mesmas quebras + lista de operações
  opcional (chave de acesso inclusa). Notas sem XML continuam contadas pela chave, e o rodapé carimba
  "Página X de Y" com o total real.
- **Gráficos:** vetoriais desenhados com pdf-lib (`dfe-relatorios-graficos.ts`), sem biblioteca de gráficos:
  barras horizontais, colunas empilhadas, rosca por polígonos (o Y do `drawSvgPath` é invertido) e barra
  segmentada. Cada gráfico responde a uma pergunta diferente; rankings mostram o topo + o agregado restante
  e o total, nunca escondem o resto.

---

## 16. E-mail — workspace com barra utilitária e contas centralizadas (2026-12-21)

- **Onde:** rota `/email` (`src/app/email/page.tsx`), componentes `MessageList`,
  `ScheduledPanel`, `OutboxPanel`, `SyncIndicator`.
- **Intenção:** uma área de trabalho de e-mail em vez de uma pilha de painéis. A organização
  de contas sai da coluna lateral e vira **um único botão "Contas"** no `PageHeader`
  (`Users`/ponto de status + contador) que leva a `/email/contas`.
- **Barra utilitária:** uma linha única logo abaixo do header com `TabsList`/`TabsTrigger`
  (Entrada · Enviados · Agendados · Fila), links de área (`Rotinas`, `Comunicados` em
  `buttonVariants` ghost) e, à direita, `SyncIndicator` + link de configuração em ícone.
  `TabsContent` usa `mt-0` para não duplicar espaçamento.
- **Conteúdo:** Entrada e Enviados compartilham o workspace de duas colunas
  (`lg:grid-cols-[minmax(320px,380px)_minmax(0,1fr)]`) com a lista à esquerda e o leitor à
  direita; o filtro de conta é um `Select` sempre visível no cabeçalho da lista (não mais
  escondido em breakpoint). Agendados combina comunicados com data e rotinas ativas em dois
  cards; Fila mantém a tabela da outbox.
- **Regras:** nenhum token novo; estados vazios por aba; a seleção da mensagem é limpa ao
  trocar de aba/filtro sem efeito colateral (`setSelectedId(null)` no handler, não em
  `useEffect`).

---

*Versão do design system: 1.11.0 — revisado em 21/12/2026 (workspace de e-mail: barra
utilitária única, contas num só botão, workspace de duas colunas). Anteriores:
1.10.0 em 19/12/2026 (relatório fiscal da Central: modal de vidro
reaproveitando `DialogContent`, formulário em coluna única, prévia do PDF no resultado).
1.9.0 em 19/12/2026 (expo-glass-effect corrigido: material na superfície flutuante em vez de camada
full-screen; Portal do Radix exige um único filho; scrim de modal com blur contido). 1.8.0 em 18/12/2026 (e-mail:
espera do consentimento cancelável, timeout de 120 s, configuração OAuth inline e popover de
instruções; encoding das §§ 10–12 reparado); 1.6.0 em 28/11/2026 (skeleton de tela unificado `ScreenSkeleton` em todas
as rotas de menu; shimmer reaproveitado; `role=status`/`aria-busy`; cache quente preservado);
1.5.0 em 13/11/2026 (canvas escuro elevado `#17171F` + ladder re-medida; textura mesh+grain nos
dois temas; "liquid glass" iOS 26 em repouso; `.pv-glass` na sidebar/header/sessão/barra fixa;
`ThemeToggle` no header; troca de tema com dissolução via View Transitions, sem flash no boot).*

*Referências de linguagem: Linear (awesome-design-md) + Mercury (awesome-design-md, só a tela
Acessos). Sem afiliação a marcas.*
