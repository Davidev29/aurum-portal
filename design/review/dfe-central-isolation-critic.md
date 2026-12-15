# Isolation Critic — DF-e Central relocation ("mover a central")

> **Documento histórico.** Registra a revisão de 6 de dezembro de 2026. Não descreve
> necessariamente o comportamento atual; consulte [Módulo DF-e](../../knowledge/modulo-dfe.md)
> e [Padrão atual do módulo NFS-e](../../docs/NFSE_PADRAO_ATUAL.md) para o presente.

**Reviewed plan:** relocation of the "Central de notas" surface (today the `coletas` tab of
`src/app/nfse/painel/page.tsx`, also reachable from the NFS-e emitter shell) into a dedicated
Central surface that hosts the NFS-e tab plus the DF-e tabs (NF-e / NFC-e / CT-e / MDF-e).
**Plan of record:** no standalone plan file was present on disk at review time. This review takes
the brief plus these artifacts as the plan of record: `design/ux/dfe-central-tabs.md`,
`design/ux/nfse-central-de-notas.md`, `design/arch/dfe-components.md`, the uncommitted working
tree (`src/app/nfse/painel/page.tsx`, `src/components/app-shell.tsx`, `src/lib/dfe-api.ts`,
`src/lib/dfe-queries.ts`, `src/components/dfe/**`, `electron/main/dfe/**`, shared infra diffs).
**Reviewer:** isolation-critic (design review, no implementation).
**Date:** 06/dez/2026

**Verdict: FAIL (blocking) as currently evidenced.** The move cannot be signed off while the
NFS-e panel page and an NFS-e main module are edited to host/wire DF-e, and while the NFS-e
`coletas` deep-link is left pointing at a surface that no longer owns it. The verdict converts
to **CONDITIONAL PASS** only when constraints **C1–C11** below are satisfied and the acceptance
checklist passes.

---

## 1. Guarantees checked

| # | Guarantee requested | Status |
|---|---|---|
| G1 | NFS-e **emission APIs / hooks / tables untouched** (byte-identical) | **FAIL** — an NFS-e main file is edited (`sefin-adapter.ts`) and the NFS-e panel host is heavily edited |
| G2 | **No DF-e/NFS-e mixing** (code, types, state, cache, query params, storage) | **FAIL** — shared page state/params, single shared nav surface, unused feature flag, DFe→NFS-e imports in main |
| G3 | **Moving the central does not break NFS-e flow** (emissor window, `view=coletas`, `clientId`, `emitter=1`, reemitir/detalhe) | **FAIL** — emitter shell and `/nfse/painel?view=coletas` are NFS-e-owned entry points with no compatibility path defined |
| G4 | Supporting isolation: per-tab state, lazy data, error containment, additive infra | **CONCERNS** — query keys are isolated and code is split, but state/error/flag gating are incomplete |

NFS-e surface that must remain byte-identical for G1:
`src/lib/nfse-api.ts` (`nfseEmitir`, `nfseReemitir`, `nfseWindowOpen`), `src/lib/nfse-queries.ts`
(`useNfseEmitir`, `useNfseReemitir`, `['nfse']` keys), `nfse:*` IPC channels in
`shared/contracts.ts`, `electron/main/ipc/index.ts` NFS-e handler registration, and every
`nfse_*` table + index in `electron/main/db/schema.ts` / `electron/main/db/migrations.ts`
(`nfse_notes`, `nfse_note_events`, `nfse_note_documents`, `nfse_jobs`, `nfse_dps_sequences`,
`nfse_certificate_leases`, `nfse_service_profiles*`, `nfse_tomadores`, `nfse_collected_notes`,
`nfse_export_batches`, `nfse_tax_settings`, `nfse_municipal_params`, `nfse_homologacao_checklist`).

---

## 2. Evidence snapshot (what the plan currently relies on)

Positive — preserve these:
- `src/lib/dfe-queries.ts` uses only `['dfe', ...]` keys; no `invalidateNfse`, no `['nfse']` calls.
- `src/components/dfe/**` and `src/lib/dfe-*.ts` contain no imports from `src/lib/nfse-*` or
  `src/components/nfse/**`.
- `dfe_*` tables (migration 31) are new siblings; no NFS-e table/index is rewritten.
- `dfe` namespace in `shared/contracts.ts` / `electron/preload/index.ts` is additive and its
  events are optional (`onDfeChanged?`, `onDfeProgress?`).
- DFe components are lazy-loaded via `next/dynamic` with `ssr: false`.

Blocking — must be removed before the move is accepted:
- `src/app/nfse/painel/page.tsx` carries ~414 changed lines: four `dynamic()` DFe imports, a
  `dfeSubview` state, DFe render slots inside `tab === 'coletas'`, and `selectTab` now writes
  `subview: null`. This is the NFS-e panel host, not a neutral extension point.
- `electron/main/nfse/infrastructure/sefin-adapter.ts` changed `asVaultService` from private to
  exported, solely so `electron/main/dfe/dfe-transport.ts` can import it; that file also imports
  `createMtlsFetch` from `../nfse/infrastructure/mtls-transport`.
- `dfeModuleEnabled` was added to `shared/settings.ts` / `shared/types.ts` (default `true`) but is
  **never read** in `src/**`; DFe tabs render unconditionally, including in the emitter window.
- The NFS-e emitter shell (`src/components/nfse/fse-emitter-shell.tsx`) lists `view: 'coletas'` in
  `NAV_GROUPS` and `hrefFor()` maps it to `/nfse/painel?...view=coletas`. `src/app/nfse/layout.tsx`
  resolves `view=coletas` through `isEmitterView` and falls back to `NfseEmpresaDashboardPage`.
- `TABS` in the panel still includes `coletas`; if the move removes that entry, `view=coletas`
  silently falls back to `overview` (no error, wrong screen) — a regression for both the emitter
  window and any saved/bookmarked link.

---

## 3. Findings

### B1 — Blocking: the move still edits the NFS-e panel page
- **Requirement:** G1, G2.
- **Location:** `src/app/nfse/painel/page.tsx` (diff above); `design/arch/dfe-components.md` §10.
- **Issue:** The Central is being relocated *through* the NFS-e page: DFe imports, state and
  render slots live in the file that also owns `useNfseEmitir`-adjacent dashboard state,
  `noteRows`, `coletaRows`, `coletaFiltro`, `previewColeta`, `buscarNaSefin`, `removerTomada` and
  `selectTab`. Even "additive" edits make the NFS-e panel a shared NFS-e/DF-e surface and put DFe
  chunks into the NFS-e bundle. If the plan removes the `coletas` branch to move it elsewhere,
  that is still an edit to an NFS-e-owned file.
- **Required:** The new Central must be its own route/component tree. `src/app/nfse/painel/page.tsx`
  must return to its pre-DFe state (no DFe imports, no `dfeSubview`, no DFe slots). If NFS-e must
  link to the Central, use a one-way link/redirect with no DFe code in the NFS-e page.

### B2 — Blocking: `view=coletas` and the emitter shell are not covered by the move
- **Requirement:** G3.
- **Location:** `src/components/nfse/fse-emitter-shell.tsx` (`NAV_GROUPS`, `hrefFor`,
  `selectEmitterView`), `src/app/nfse/layout.tsx` (`resolveEmitterState`), `src/app/nfse/painel/page.tsx`
  (`TABS`, `tab` from `viewParam`).
- **Issue:** The emitter window reaches the Central through NFS-e-owned navigation with
  `clientId` + `emitter=1` + `view=coletas`. Removing/relocating the `coletas` tab without a
  compatibility path either navigates to an empty/overview screen or requires editing the NFS-e
  emitter shell — which is itself part of the emission flow and must stay untouched.
- **Required:** Keep `/nfse/painel?view=coletas&clientId=…&emitter=1` working as a redirect to the
  new Central, preserving all query context; or keep a thin `coletas` alias tab. No edits to NFS-e
  emitter views, `hrefFor`, `selectEmitterView`, or `nfse:window:open(clientId, 'painel'|'emitir')`.
  The redirect must live outside the NFS-e emission branches.

### B3 — Blocking: DF-e main imports from, and edits, NFS-e main modules
- **Requirement:** G1, G2.
- **Location:** `electron/main/nfse/infrastructure/sefin-adapter.ts` (export change);
  `electron/main/dfe/dfe-transport.ts` (imports `asVaultService`, `createMtlsFetch`).
- **Issue:** Exporting `asVaultService` modifies an NFS-e file; importing NFS-e infrastructure from
  DF-e couples DF-e lifecycle to NFS-e transport code and makes future NFS-e refactors break DF-e.
- **Required:** Move shared primitives (vault adapter coercion, mTLS fetch) to a neutral module
  (e.g. `electron/main/shared/**`) imported by both. NFS-e files return to byte-identical state.
  If read-only reuse of a NFS-e primitive is granted as an exception, it must be documented,
  frozen, and never edited by DFe work — export changes are not allowed.

### B4 — Blocking: query-param namespace collision (`subview`)
- **Requirement:** G2, G3.
- **Location:** `src/app/nfse/layout.tsx` (`subview` = `reemitir` / `nota-detalhe` / `exportar`),
  `src/components/nfse/fse-emitter-shell.tsx` (`selectEmitterSubview`),
  `design/ux/dfe-central-tabs.md` §2 (`?view=coletas&subview=nfe`),
  `src/app/nfse/painel/page.tsx` (`setSearchParams({ view: nextTab, subview: null })`).
- **Issue:** The plan writes DF-e kind values into `subview`, a param owned by NFS-e emitter
  sub-screens, and `selectTab` clears it. Sharing this param on `/nfse/*` risks a DFe value being
  interpreted by NFS-e routing (or an NFS-e subview being silently dropped) and mixes the two
  lifecycles in one URL contract.
- **Required:** The new Central owns its own URL namespace (route-scoped param such as
  `dfeTipo`, or path segment). No DFe value may be written to `view`/`subview` on `/nfse/*`.
  NFS-e deep links into the Central remain one-way, carrying only `clientId` and `emitter` context.

### B5 — Blocking: DF-e feature flag is inert and leaks into the emitter window
- **Requirement:** G2.
- **Location:** `shared/settings.ts`, `shared/types.ts` (`dfeModuleEnabled`, default `true`);
  `src/app/nfse/painel/page.tsx` (DFe tabs always rendered); `src/components/app-shell.tsx` (no DFe nav).
- **Issue:** A default-on flag with no consumer gives no real gating. DFe tabs are currently shown
  even when the module is disabled and inside the emitter window; this is exactly the NFS-e/DF-e
  mixing the spec forbids (`dfe-central-tabs.md` §9 wants a disabled tab + tooltip).
- **Required:** Read `dfeModuleEnabled` on the new Central (and on any new nav item) independently
  of `nfseModuleEnabled`; disabled state + tooltip when off; never change NFS-e flag semantics.
  Adding the setting itself is acceptable as an additive sibling change.

### H1 — High: DFe state is co-located with NFS-e state
- **Requirement:** G1, G2.
- **Location:** `src/app/nfse/painel/page.tsx` state block (`coletaFiltro`, `nsuBusca`,
  `previewColeta`, `previewData`, `dfeSubview`).
- **Issue:** The inner tab switch and the NFS-e central filters share one component's state and
  one `setSearchParams` call. Any change to NFS-e central state can reset DFe navigation and vice
  versa.
- **Required:** All DFe filters/pagination/preview state lives in the Central's DFe components;
  the NFS-e tab keeps its existing state untouched and unaware of DF-e.

### H2 — High: two incompatible integration models remain documented
- **Requirement:** G2.
- **Location:** `design/arch/dfe-components.md` §10 (new **outer** tabs in panel `TABS`) vs.
  `design/ux/dfe-central-tabs.md` §2 (**inner** tabs inside `coletas`).
- **Issue:** The move must not inherit both. Outer tabs would force a return to editing the NFS-e
  page; inner tabs on `/nfse/*` collide with B4.
- **Required:** Adopt one model on the new Central only. Update `design/arch/dfe-components.md` §10
  to remove panel `TABS` additions if the Central becomes a separate surface.

### H3 — High: per-tab state is destroyed on switch
- **Requirement:** G4.
- **Location:** current conditional render of `AbaNFe`/`AbaNFCe`/`AbaCTe`/`AbaMDFe` in the
  `coletas` branch; `design/arch/dfe-components.md` §4.2 ("estado descartado ao desmontar").
- **Issue:** Filters, page, sort and preview are lost when switching DFe kinds, contradicting the
  UX spec §4 ("filtros locais à aba ativa") and the arch acceptance criterion.
- **Required:** Keep DFe tab panels mounted and CSS-hidden (fetch gated by `enabled`), or persist
  each kind's state in the Central's own URL/localStorage scope. Lazy loading applies to data and
  code chunks, not to unmounting state.

### H4 — High: error containment is incomplete
- **Requirement:** G4.
- **Location:** single `ErrorBoundary` wrapping all DFe slots in `page.tsx`;
  `src/lib/dfe-api.ts` (`dfeApi()` throws when `api.dfe` is missing).
- **Issue:** One render crash takes down every DFe tab (the NFS-e branch is unaffected, but the
  Central is not per-tab isolated). A synchronous throw in direct calls (manifestar/sync) can
  escape the query layer.
- **Required:** Per-DFe-tab error boundary with local fallback/retry; missing `api.dfe` renders a
  disabled state (or `hasDfeModule()`) instead of throwing during render; wrap all direct calls.

### H5 — High: mutation invalidation crosses DFe kinds
- **Requirement:** G2, G4.
- **Location:** `src/lib/dfe-queries.ts` — `useDfeManifestar` invalidates
  `['dfe', 'documents']` (all companies/kinds).
- **Issue:** A manifestação in NF-e refetches every DFe document list, defeating per-tab
  isolation. It is still safely away from `['nfse']`, which must stay true.
- **Required:** Scope invalidation to company + kind (`['dfe','documents',companyId,kind]`). Never
  invalidate the `['dfe']` root or `['nfse']`.

### H6 — High: app-shell integration must not touch NFS-e navigation
- **Requirement:** G2, G3.
- **Location:** `src/components/app-shell.tsx` — `nfseNavItem`, `isActive`, `PageTransition`,
  `if (isEmitter) return <>{children}</>`.
- **Issue:** Adding a Central nav item requires editing `app-shell.tsx`; careless edits could
  reorder/alter the NFS-e item or the emitter bypass. The bypass also means a new top-level Central
  nav is invisible in the emitter window, while the NFS-e Central remains there — an asymmetry
  that must be explicit, not accidental.
- **Required:** Add a new nav entry behind `dfeModuleEnabled` only; do not modify `nfseNavItem`,
  `isActive`, section logic, or the emitter early return. Document where DFe is reachable from the
  emitter window (or explicitly state it is not, with the NFS-e Central unchanged).

### H7 — Medium: shared-infra edits must remain additive and byte-stable for `nfse`
- **Requirement:** G1.
- **Location:** `electron/preload/index.ts`, `shared/contracts.ts`, `shared/settings.ts`,
  `shared/types.ts`, `electron/main/ipc/index.ts`, `electron/main/db/schema.ts`,
  `electron/main/db/migrations.ts`.
- **Issue:** All of these also contain NFS-e blocks; the current diffs are additive siblings, but
  the move must not reorder/reformat them or reuse `nfse:*` channels/events.
- **Required:** `nfse` blocks byte-identical; new `dfe` blocks siblings only; events optional;
  migration 31 adds `dfe_*` tables only and does not touch `nfse_*` tables/data.

### M1 — Medium: storage roots must not overlap
- **Requirement:** G2.
- **Location:** `design/ux/dfe-central-tabs.md` §4.6/§5 (`DEPARTAMENTOS/FISCAL/NF-e|NFC-e|CT-e|MDF-e`),
  NFS-e central (`DEPARTAMENTOS/FISCAL/NFS-e/{Entradas|Saidas}`).
- **Issue:** A shared "Central" could accidentally route DFe imports/downloads into the NFS-e
  acervo or reclassify NFS-e `direcao`.
- **Required:** Separate canonical folders and separate index tables; NFS-e coletas classification
  and canonical files must not be read/written by DFe sync/import, except read-only shared file
  explorer primitives.

### M2 — Low: bundle isolation regresses if DFe imports stay in the NFS-e page
- **Requirement:** G2.
- **Location:** `dynamic()` imports at the top of `src/app/nfse/painel/page.tsx`.
- **Issue:** Even lazy imports declared in the NFS-e page attach DFe chunks to that route's graph.
- **Required:** Remove those declarations with the move; DFe chunks are owned by the Central route.

### M3 — Low: no regression proof for the NFS-e flow
- **Requirement:** G3.
- **Issue:** The plan has no test/evidence item for the emitter deep-link or `['nfse']` cache
  stability after DFe operations.
- **Required:** Add regression checks (see acceptance checklist) before declaring the move done.

---

## 4. Required constraints (C1–C11)

1. **C1 — NFS-e emission surface frozen.** `src/lib/nfse-api.ts`, `src/lib/nfse-queries.ts`,
   `nfse:*` IPC/contract entries, NFS-e emitter views and every `nfse_*` table/index remain
   byte-identical. No `invalidateNfse`, no `['nfse']` key mutation from DFe code.
2. **C2 — New Central is a separate surface.** DFe UI/state/routes live under the new Central
   (e.g. `src/app/central/**`, `src/components/dfe/**`, `src/lib/dfe-*`). No DFe code in
   `src/app/nfse/**` or existing `src/components/nfse/**`.
3. **C3 — Panel page reverts.** Remove all DFe imports, `dfeSubview` state and render slots from
   `src/app/nfse/painel/page.tsx`; restore its pre-DFe diff, including `selectTab` behaviour.
4. **C4 — Compatibility redirect for `coletas`.** `/nfse/painel?view=coletas&clientId=…&emitter=1`
   continues to reach the Central (redirect or alias) without editing NFS-e emitter navigation,
   and preserves `clientId` + `emitter=1`.
5. **C5 — URL namespaces isolated.** DFe kind uses a Central-scoped param/path; no DFe value in
   NFS-e `view`/`subview` on `/nfse/*`; NFS-e `reemitir`/`nota-detalhe`/`exportar` subviews unchanged.
6. **C6 — No DF-e → NFS-e main imports.** Extract `asVaultService`/`createMtlsFetch` equivalents to
   a neutral module; `electron/main/nfse/**` is byte-identical. Any read-only reuse exception must
   be documented and frozen.
7. **C7 — Flag gating.** `dfeModuleEnabled` gates the new Central nav and DFe tabs independently of
   `nfseModuleEnabled`; disabled state + tooltip; no unconditional DFe rendering in emitter window.
8. **C8 — One integration model.** Update `design/arch/dfe-components.md` §10 to drop panel outer
   tabs; keep inner-kind tabs only inside the new Central (per `dfe-central-tabs.md` §2).
9. **C9 — Per-tab state + error isolation.** DFe tabs keep their own filters/page/sort/preview
   across switches (mounted-hidden or Central-scoped persistence); one error boundary per DFe tab;
   missing preload module renders a disabled state; invalidate only `['dfe','documents',companyId,kind]`.
10. **C10 — App-shell additive only.** New nav entry behind `dfeModuleEnabled`; `nfseNavItem`,
    `isActive`, `PageTransition` and the `isEmitter` early return unchanged; document emitter-window
    reachability.
11. **C11 — Infrastructure additive + proven.** Preload/contracts/settings/types/IPC/schema/migrations
    changes are siblings; `nfse` blocks byte-identical; migration 31 adds `dfe_*` only; storage roots
    separated (`DEPARTAMENTOS/FISCAL/{NF-e,NFC-e,CT-e,MDF-e}` vs `NFS-e/{Entradas,Saidas}`).

---

## 5. Isolation acceptance criteria (for re-review)

- [ ] `git diff` shows **no** changes in `src/app/nfse/**`, `src/lib/nfse-*`, existing
      `src/components/nfse/**`, or `electron/main/nfse/**`.
- [ ] `['nfse']` cache is unchanged after DFe list/sync/manifestar/remove (test asserted).
- [ ] `nfse:window:open(clientId, 'painel'|'emitir')` and `/nfse/emitir` flow behave identically
      before/after the move.
- [ ] `?view=coletas&clientId=…&emitter=1` lands on the Central with context preserved; no silent
      fallback to `overview`.
- [ ] No DFe value appears in `view`/`subview` on `/nfse/*`; NFS-e subviews still resolve.
- [ ] DFe code exists only under the new Central surface / `src/components/dfe/**` / `src/lib/dfe-*`.
- [ ] No DFe request while its tab is inactive; each DFe tab retains filters/pagination on switch.
- [ ] A render/runtime failure in one DFe tab does not crash the Central or the NFS-e panel.
- [ ] `dfeModuleEnabled=false` hides/disables DFe nav and tabs; `nfseModuleEnabled` semantics unchanged.
- [ ] Preload/contracts/schema/migration `nfse` blocks are byte-identical; events optional; DFe
      storage path disjoint from NFS-e acervo.
- [ ] No `pageerror` at 1440/1024/768/390 for both the NFS-e emission flow and the new Central.

---

**Verdict: FAIL (blocking).** Remove B1–B5 and satisfy C1–C11, then re-review. The existing
`design/review/dfe-isolation-critic.md` remains valid for the architecture doc; this document
governs the relocation of the Central specifically.
