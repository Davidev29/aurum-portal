# Isolation Critic — DF-e tabs (NFe / NFCe / CTe / MDFe)

> **Documento histórico.** Registra a revisão de 6 de dezembro de 2026. Não descreve
> necessariamente o comportamento atual; consulte [Módulo DF-e](../../knowledge/modulo-dfe.md)
> para o presente.

**Reviewed document:** `design/arch/dfe-components.md`  
**Reviewer:** isolation-critic (design review, no implementation)  
**Date:** 06/dez/2026  
**Verdict:** **FAIL — isolation requirements are not satisfied as written.**  
The proposal is additive in intent but still edits NFS-e-owned modules/files and couples
DF-e state/lifecycle to the NFS-e panel. It must be revised before implementation.

---

## 1. Isolation requirements checked

1. **No NFS-e files, endpoints, hooks or stores changed** (no edits to
   `src/app/nfse/**`, `src/lib/nfse-*`, `src/components/nfse/*` existing files, and no
   reuse/mutation of `['nfse']` query keys or `invalidateNfse`).
2. **No mixing of types** (DF-e types must not reuse or be merged with NFS-e types such as
   `NoteRow`, `ColetaRow`; DF-e kinds must not share one bag of optional fields).
3. **Per-tab state** (filters, pagination, sort, preview state are owned by the active tab and
   survive tab switches).
4. **Lazy loading** (data is fetched only when the tab is active; code is split).
5. **Error isolation** (a failure in one DF-e tab must not crash the panel or invalidate
   unrelated tabs/caches).

---

## 2. What the proposal gets right

- Query keys are namespaced under `['dfe']` and explicitly separated from `['nfse']`
  (`dfeQueryKeys.all = ['dfe']`).
- Read hooks accept an `enabled` flag and the design states `enabled: isActive && Boolean(clientId)`.
- Mutations are specified to invalidate only `['dfe', ...]` and **not** call `invalidateNfse`.
- The shared table exposes `isError` / `errorMessage` / `onRetry`, which supports error
  containment at the component level.
- Code-splitting via `next/dynamic` with `ssr: false` is specified.

These points are acceptable and should be preserved.

---

## 3. Findings

### F1 — Critical: NFS-e panel page is modified for integration

- **Requirement:** no NFS-e files changed.
- **Location:** `design/arch/dfe-components.md` §2, §10.
- **Issue:** The proposal edits `src/app/nfse/painel/page.tsx` (an NFS-e-owned file) to add
  DF-e tab entries, `dynamic(...)` imports and render slots. Even though existing branches are
  said to remain untouched, the file itself changes, and the outer tab bar (`TABS`) becomes a
  shared NFS-e/DF-e surface. This breaks strict isolation and couples DF-e lifecycle to the
  NFS-e panel.
- **Required change:** Do not modify `src/app/nfse/painel/page.tsx`. If DF-e must live in the
  same screen, implement it behind a single, already-existing extension point that does not
  alter NFS-e branches; otherwise provide DF-e as a separate route (e.g. a dedicated central
  page) reached by navigation. Any in-page integration requires an explicit, documented
  exception to the isolation rule.

### F2 — Critical: DF-e hooks/wrappers are added to NFS-e modules

- **Requirement:** no NFS-e hooks changed.
- **Location:** `design/arch/dfe-components.md` §6, §7; files `src/lib/nfse-queries.ts`,
  `src/lib/nfse-api.ts`.
- **Issue:** The design explicitly says “`src/lib/nfse-queries.ts` (+ hooks DF-e, aditivo)” and
  “`src/lib/nfse-api.ts` (+ wrappers DF-e, aditivo)”. Adding exports to NFS-e-owned modules
  changes those files and mixes DF-e concerns into NFS-e code, even if the additions are
  additive.
- **Required change:** Create separate modules `src/lib/dfe-queries.ts` and
  `src/lib/dfe-api.ts`. They may import shared primitives (React Query, `aurumBitPortal`,
  constants) but must not import from or append to `nfse-queries`/`nfse-api`. Hook names must
  be `useDfe*` and live only in `dfe-queries`.

### F3 — High: DF-e components are placed inside the NFS-e component folder

- **Requirement:** no NFS-e files changed / namespace separation.
- **Location:** `design/arch/dfe-components.md` §2 (`src/components/nfse/aba-*.tsx`,
  `dfe-documents-table.tsx`).
- **Issue:** New files are created under `src/components/nfse/`, an NFS-e-owned directory.
  This invites cross-imports and makes DF-e look like part of the NFS-e module. It also
  increases the chance of bundling DF-e code into NFS-e chunks.
- **Required change:** Use a dedicated directory `src/components/dfe/` (e.g.
  `src/components/dfe/aba-nfe.tsx`, `src/components/dfe/dfe-documents-table.tsx`). No new
  files under `src/components/nfse/`.

### F4 — High: outer-tab integration conflicts with the UX spec and isolation

- **Requirement:** no NFS-e files changed; per-tab state.
- **Location:** `design/arch/dfe-components.md` §10; `design/ux/dfe-central-tabs.md` §2, §8.
- **Issue:** The architecture adds `nfe/nfce/cte/mdfe` as **outer** panel tabs, while the UX
  spec defines them as **inner** tabs inside “Central de notas” (`coletas`), driven by
  `subview`. These are different integration models. The outer-tab model also requires editing
  the NFS-e page and changes the panel’s tab contract.
- **Required change:** Pick one integration model and document it. Under strict isolation,
  prefer the UX model implemented without editing NFS-e branches, or move DF-e to its own
  route. Do not silently mix outer and inner tab schemes.

### F5 — High: per-tab state is discarded on unmount

- **Requirement:** per-tab state.
- **Location:** `design/arch/dfe-components.md` §4.2, §4.3, §10 (conditional render
  `{tab === 'nfe' ? <AbaNfe/> : null}`).
- **Issue:** Tabs are conditionally rendered, so inactive tabs unmount and lose local
  `filters`, `page`, `pageSize`, `sort`, `preview` and `previewData`. This contradicts both
  the design acceptance criterion “Cada aba mantém filtros/paginação próprios ao alternar
  abas” and the UX requirement that filters are local to the active tab. The design’s own
  note (“Estado é descartado ao desmontar”) makes this explicit.
- **Required change:** Either (a) keep tab components mounted and toggle visibility with CSS
  while gating fetches via `enabled`, or (b) externalize each tab’s state to URL params /
  `localStorage` scoped to that tab. Lazy loading must apply to data fetching and code chunks,
  not to component unmounting that destroys state.

### F6 — Medium: one mixed type is used for all DF-e kinds

- **Requirement:** no mixing of types.
- **Location:** `design/arch/dfe-components.md` §3 (`DfeDocument`, `DfeFilterState`,
  `DfeListParams`).
- **Issue:** A single `DfeDocument` carries an optional `direcao`, and a single
  `DfeFilterState` carries `direcao` and `emitente` for all kinds, even though NF-e, NFC-e,
  CT-e and MDF-e have different columns and filters (e.g. MDF-e has no recipient/direction in
  the UX spec). This invites invalid combinations and cross-kind data mixing. The table props
  also mix optional column flags (`showDestinatario`, `showTomador`) on one component.
- **Required change:** Model DF-e as a discriminated union keyed by `kind`, with per-kind
  document interfaces extending a small common base, per-kind filter interfaces, and generic
  hooks `useDfeDocuments<K extends DfeDocumentKind>(...)`. Column visibility should be derived
  from `kind` (or separate per-kind table components), not from loose boolean props.

### F7 — Medium: no error boundary per tab

- **Requirement:** error isolation.
- **Location:** `design/arch/dfe-components.md` §4, §5, §10.
- **Issue:** A render-time error in one DF-e tab (or a missing preload module) can take down
  the whole panel because no per-tab `ErrorBoundary` is specified. Table-level `isError` only
  covers query failures.
- **Required change:** Wrap each DF-e tab in its own error boundary with a local fallback and
  retry action. Module-availability checks (`api.dfe` missing) must render a disabled/empty
  state instead of throwing during render.

### F8 — Medium: mutation invalidation may be too broad

- **Requirement:** no stores changed / error isolation.
- **Location:** `design/arch/dfe-components.md` §6.3.
- **Issue:** Mutations invalidate `['dfe', 'documents', clientId, kind]` and “optionally
  `['dfe']`”. Invalidating the `['dfe']` root would mark every DF-e kind stale and can
  trigger refetches in tabs that should remain isolated.
- **Required change:** Invalidate only the affected `kind` key. Do not invalidate the `['dfe']`
  root. Document the exact invalidation key per mutation.

### F9 — Low: preload/contracts edits must remain strictly additive

- **Requirement:** no NFS-e endpoints changed.
- **Location:** `design/arch/dfe-components.md` §8, §9; `electron/preload/index.ts`,
  `shared/contracts.ts`.
- **Issue:** Adding `dfe` siblings in shared infrastructure files is necessary, but these
  files also define the `nfse` namespace. Any edit risks touching NFS-e entries or reordering
  them.
- **Required change:** Add `dfe` blocks as siblings only, without modifying, reformatting or
  reordering the existing `nfse` blocks. New events (`onDfeChanged`, `onDfeProgress`) must be
  optional (`?`) to preserve preload compatibility.

### F10 — Low: module availability is surfaced by throwing

- **Requirement:** error isolation.
- **Location:** `design/arch/dfe-components.md` §7 (`dfeApi()` throws if `!api.dfe`).
- **Issue:** `dfeApi()` throws synchronously when the preload lacks `dfe`. In hooks this
  becomes a query error (acceptable), but in direct calls (sync/remove) it can surface as an
  unhandled exception unless every caller wraps it.
- **Required change:** Make callers treat a missing `dfe` module as a disabled feature
  (disabled tab + tooltip), and ensure all `dfeApi()` calls are inside try/catch with user
  feedback. Alternatively expose `hasDfeModule()`.

---

## 4. Required changes summary (must be applied to the design before coding)

1. **Separate modules:** create `src/components/dfe/*`, `src/lib/dfe-types.ts`,
   `src/lib/dfe-queries.ts`, `src/lib/dfe-api.ts`. Do not edit
   `src/components/nfse/*`, `src/lib/nfse-queries.ts` or `src/lib/nfse-api.ts`.
2. **No NFS-e page edits:** do not modify `src/app/nfse/painel/page.tsx` for DF-e tabs.
   Use a separate route or an explicitly approved, branch-neutral extension point.
3. **Resolve integration model:** align the architecture with `design/ux/dfe-central-tabs.md`
   (inner tabs via `subview`) or document a deliberate deviation. Do not mix outer and inner
   tabs.
4. **Preserve per-tab state:** keep tabs mounted (CSS-hidden) or persist state per tab in URL/
   `localStorage`; gate only data fetching with `enabled`.
5. **Split types by kind:** use a discriminated union and per-kind filters; derive columns
   from `kind`; avoid optional cross-kind fields and loose column booleans.
6. **Contain errors:** add a per-tab error boundary; missing modules render a disabled state;
   mutations invalidate only the affected kind; never invalidate `['dfe']` root or
   `['nfse']`.
7. **Keep lazy loading:** retain `next/dynamic` + `ssr: false` + loading fallbacks and
   `enabled`-gated queries; ensure inactive tabs do not fetch.
8. **Infrastructure edits additive only:** add `dfe` siblings in preload/contracts without
   touching `nfse` blocks; events optional.

---

## 5. Isolation acceptance criteria (for the revised design)

- [ ] No diff in `src/app/nfse/**`, `src/lib/nfse-*` or existing `src/components/nfse/*`.
- [ ] DF-e code lives only under `src/components/dfe/`, `src/lib/dfe-*`.
- [ ] `['nfse']` query cache is unchanged after any DF-e operation (verified by tests).
- [ ] Each DF-e tab keeps filters/pagination/sort/preview after switching tabs.
- [ ] No DF-e request occurs while its tab is inactive.
- [ ] A failure in one DF-e tab does not crash the panel or affect other tabs.
- [ ] DF-e types are not assignable to or mixed with NFS-e types.
- [ ] Preload/contracts changes are additive siblings; `nfse` blocks are byte-identical.

---

**Verdict: FAIL (requires revision).** Apply the required changes above, then re-review.
