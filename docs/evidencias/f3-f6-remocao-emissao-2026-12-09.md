# Evidência F3–F6 — Remoção da emissão e migração destrutiva

> **Documento histórico.** Evidência das fases F3–F6, executadas em 9 de dezembro de 2026. A
> emissão de NFS-e foi descontinuada pelo [ADR 0019](../adr/0019-nfse-somente-coleta.md); o
> módulo hoje faz somente coleta. Consulte [Módulo NFS-e](../../knowledge/nfse.md) para o
> presente.

Data: 09/12/2026 · Plano: `docs/plano-nfse-coleta-central-2026-12-09.md`

## F3/F4/F5 — Remoção

- **Frontend**: 12 diretórios de rotas de emissão, host/janela do emissor, 21 componentes
  de emissão, 2 libs e o modo `?emitter=1` removidos. `/nfse` virou a lista de empresas da
  coleta; `/nfse/coletas` é a gestão; `/nfse/integracao` ficou só com as flags.
- **Backend**: 7 serviços, 7 módulos de domínio, 4 de infraestrutura, 7 repositórios,
  worker de status e janela do emissor removidos. `sefin-adapter` ficou só com ADN/DANFSe;
  `xml-dsig` ficou só com `pfxToPem` (usado pelo DF-e); `mtls-transport` intacto.
- **Flag de emissor**: removida do tipo `Client`, do repositório de clientes, do cadastro,
  dos badges e dos testes. As colunas do banco foram removidas na F6.

## F6 — Migração v40 (`nfse_somente_coleta`)

- Importa `nfse_notes` + `nfse_note_documents` para `nfse_collected_notes`
  (`id = 'legado-' || id`, mesmos `relativePath`, `direcao='saida'`, `origem='import'`),
  sem duplicar chaves já coletadas.
- Remove: `nfse_notes`, `nfse_note_events`, `nfse_note_documents`, `nfse_jobs`,
  `nfse_dps_sequences`, `nfse_certificate_leases`, `nfse_service_profiles`,
  `nfse_service_profile_versions`, `nfse_tomadores`, `nfse_export_batches`,
  `nfse_homologacao_checklist`, `nfse_municipal_params`, `nfse_authorizations`.
- Remove de `clients`: `nfse_emission_enabled`, `nfse_enabled_at/by/reason/approved_by`
  via `ALTER TABLE ... DROP COLUMN` (SQLite 3.53).
- Preserva: `nfse_collected_notes`, `nfse_nsu_control`, `nfse_tax_settings` e todas as
  demais tabelas/FKs.

Teste dedicado: `tests/unit/nfse-legado-migration.test.ts` (upgrade real v39 → v40 em
arquivo SQLite, com dados de emissão e coleta; valida importação, preservação, remoção e
`foreign_key_check` vazio).

## Verificação final

| Gate | Resultado |
|---|---|
| `npm run typecheck` | OK (renderer + electron) |
| `npm run lint` | 0 erros (5 warnings pré-existentes) |
| `npm run format:check` | OK |
| `npm test` | **134 arquivos / 1238 testes passando** |
| `npm run build` | OK (Next export estático + tsup main/preload/workers) |
| e2e visual | Spec reescrito para coleta (`tests/e2e/nfse-coleta-visual.spec.ts`); requer renderer em execução para rodar |
