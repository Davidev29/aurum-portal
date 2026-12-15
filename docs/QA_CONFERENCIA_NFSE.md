# Conferência de implementação — Módulo NFS-e (AurumBit Portal)

> **Documento histórico.** Conferência de 02/12/2026, na branch `nfse_emissor`.
> A emissão de NFS-e foi descontinuada ([ADR 0019](adr/0019-nfse-somente-coleta.md))
> e este relatório não descreve o produto atual. Para a coleta vigente, consulte
> [NFSE_PADRAO_ATUAL.md](NFSE_PADRAO_ATUAL.md).

**Data:** 02/dez/2026
**Branch:** `nfse_emissor`
**Escopo:** implementação completa do plano `docs/ESTUDO_MODULO_NFSE_EMISSAO.md` (P0–P2) + UX spec `design/ux/nfse-emissao.md`.
**Método:** 6 subagentes (3 frontend, 2 backend, 1 QA/compliance) + validação de gates pelo orquestrador.

## 1. Gates automatizados (orquestrador)

| Gate | Resultado |
| --- | --- |
| `npm run typecheck` (tsconfig + tsconfig.electron) | OK 0 erros |
| `npm run lint` (eslint) | OK 0 erros (155 warnings, preexistentes) |
| `npm run format:check` (prettier) | OK todos os arquivos conformes |
| `npm test` (vitest) | OK 92 arquivos, 1013 testes passando |
| Pre-push (format+lint+typecheck+unit) | OK (mesmo padrão do main) |

## 2. Veredito

**GO CONDICIONAL para spike/homologação de código; NO-GO para emissão em produção.**

A fundação (schema, migração v21, contratos IPC, preload, settings, types, clients, handlers, repositories, policies, services, UI pages e componentes) está implementada, tipada e passa nos gates. Porém, três **bloqueantes P0** permanecem como stubs e devem ser fechados antes de qualquer emissão real:

1. **Assinatura XMLDSig real** (`vault-signer.ts` apenas marca o XML) — sem isso, a SEFIN rejeita (`E0717`/`E0718`).
2. **Adaptador mTLS real** (`sefin-adapter.ts` retorna mock 201) — sem mTLS, nenhuma chamada oficial.
3. **PDF DANFSe conforme NT 008 v1.02** (`danfse-renderer.ts` gera placeholder) — acervo não conforme.

Além disso, itens jurídicos/operacionais (parecer AC, certificado de homologação, municípios aderentes) dependem do dono, não de código.

## 3. Cobertura do plano

### Implementado (código)
- **Dados (§6):** 11 tabelas NFS-e + 5 colunas de habilitação em `clients` (migração v21, Drizzle schema, tipos). Repositórios: tomadores, perfis/versões, sequências, jobs, notas/eventos/documentos, autorizações, leases, export batches.
- **Contratos (§5.2):** `IPC.nfse` completo (tomadores, perfis, emitir/preview/reemitir/exportar, fila, catálogos, status, verificarStatus, clientsEnabled). Preload + `nfse-api.ts` + `nfse-queries.ts`.
- **Handlers (§5.1):** `registerNfseHandlers` com fail-closed (`nfseModuleEnabled` + cofre bloqueado) e auditoria.
- **Domínio:** `CompetenciaPolicy`, `NumberingPolicy` (série 00001–49999), `SubstitutionPolicy`, `ValidationPolicy` (formato CNPJ alfanumérico).
- **Aplicação:** `EmissionService` (valida habilitação, resolve versão por competência, aloca número, monta DPS, assina, envia, persiste nota/job, grava PDF/XML canônicos), `ProfileService`, `TomadorService`, `ReissueService`, `ExportService`, `QueueRunner`.
- **Infraestrutura:** `CanonicalFileStore` (path `DEPARTAMENTOS/FISCAL/NFS-e/ANO/COMPETENCIA/NFS-E N° número.ext`, saneamento, `writeUniqueFile`, nunca sobrescrever), `SefinNacionalAdapter` (stub), `VaultSigner` (stub), `DanfseRenderer` (stub).
- **UI (§9 + UX spec):** 7 páginas (`/nfse`, `/nfse/emitir`, `/nfse/perfis`, `/nfse/tomadores`, `/nfse/reemitir/[id]`, `/nfse/exportar`, `/nfse/fila`), 9 componentes reutilizáveis (ComboboxCatalogo, MonthPicker, TomadorCombobox, CepDiffDialog, FiscalPreviewDialog, DynamicOperationSelector, OperationSections, NfseStateBadge, NfseRepresentationBanner), navegação no app-shell controlada por `nfseModuleEnabled`, EventBridge invalidando `['nfse']`.
- **Segurança/auditoria (§10):** fail-closed, redação de PII em auditoria (`nfse.emitted` com `chaveAcessoHash`, sem XML cru), `on_behalf_of` via banner, thumbprint reservado.
- **ADRs 0011–0017** criados e indexados.

### Pendente (bloqueantes P0)
- **P0-2 (spike real):** mTLS + XMLDSig (SHA-256) + GZip/Base64 em `dpsXmlGZipB64`, HTTP/1.1, `tpAmb=2` em Produção Restrita. Requer certificado de homologação (decisão do dono).
- **P0-3 (mandato/representação):** procuração eletrônica NFS-e (01/11/2026) + teste HOM-009 com e-CNPJ do escritório. Requer parecer jurídico.
- **P0-6 (XSD/RN):** validação XSD real (libxml/xsd-schema-validator) por competência; atualmente apenas validações de formato. Falta instalar/validar pacote XSD pós-julho/2026 (CNPJ alfanumérico).
- **P0-7 (PDF):** renderizador DANFSe conforme NT 008 v1.02 (geração local). Atualmente placeholder.
- **P0-8 (jurídico):** parecer sobre procuração, "acesso intermediado", retenção, LGPD.

### Pendente (P1, não bloqueante para spike)
- Perfis versionados com editor completo de payload (atualmente create/update simples).
- Reemissão por substituição com diff e evento 105102 (serviço existe, UI básica).
- Exportação em lote com ZIP + manifest + checkpoint (serviço existe, UI básica).
- Lease de certificado, rate limit, circuit breaker, DLQ (estrutura existe, sem enforcement).
- Reconciliação diária `GET /dps/{id}` / `GET /DFe/{NSU}`.
- Manifestação do tomador (NT 010) como estado na listagem.
- Progressive disclosure de campos por atividade (UI existe; validação por grupo parcial).
- FAL-007 (leiaute retrocompatível em leitura/eventos).

## 4. Achados de conferência (gaps)

| Severidade | Achado | Local | Ação |
| --- | --- | --- | --- |
| Alto | `vault-signer.ts` não assina (retorna XML cru) | `electron/main/nfse/infrastructure/vault-signer.ts` | Integrar com `vault/service` + certificado; confirmar SHA-256 |
| Alto | `sefin-adapter.ts` é mock | `electron/main/nfse/infrastructure/sefin-adapter.ts` | Implementar mTLS + XMLDSig + GZip/Base64 + HTTP/1.1 |
| Alto | `danfse-renderer.ts` gera placeholder | `electron/main/nfse/infrastructure/danfse-renderer.ts` | Implementar renderizador NT 008 v1.02 |
| Alto | Validação XSD ausente (apenas formato) | `validation-policy.ts` | Adicionar validador XSD pós-julho/2026 |
| Médio | `replaces_note_id` não preenchido na reemissão | `emission-service.ts` / `reissue-service.ts` | Vincular nota substituída |
| Médio | `catalogos` retorna dados vazios | `handlers.ts` (catalogos) | Popular com Anexos B/C + parâmetros municipais |
| Médio | `next_number` não é transacional com nota (gap auditado, mas sem rollback) | `nfse-sequences.ts` | Envolver em transação com nota |
| Médio | `createGateway` ignora `baseUrl` de settings | `sefin-adapter.ts` | Ler de settings/env |
| Baixo | `next-env.d.ts` auto-modificado pelo typecheck | (revertido) | ok |
| Baixo | Warnings de lint preexistentes (155) | vários | não bloqueante |

## 5. Segurança / LGPD

- OK Fail-closed em handlers e emission-service.
- OK Sem PFX/senha/token em logs (auditoria redigida; chave de acesso hasheada).
- OK Caminho absoluto não retorna ao renderer (apenas relativePath/sha256).
- OK `nfseModuleEnabled` default `true` (decisão do dono, consistente com filesModuleEnabled).
- Atenção Retenção/LGPD depende de parecer jurídico (P0-8).
- Atenção HSM/PSC não implementado (P1).

## 6. Acessibilidade

- OK Componentes com `role="combobox"`, `aria-expanded`, `aria-controls`, `aria-live`, foco visível, alvos ≥ 44 px (conforme spec).
- Atenção Validação final com `axe`/Playwright no app real ainda pendente (UI ainda consome stubs de backend).

## 7. Normativa

- OK DPS (não RPS), série 00001–49999.
- OK mTLS + XMLDSig assumido (sem OAuth/Bearer no desenho).
- OK CNPJ alfanumérico aceito em `ValidationPolicy` e campo.
- OK IBS/CBS condicional por competência (policy + UI).
- OK Competência governa pasta e versão de perfil.
- OK Storage path conforme exigência do dono.
- Atenção Algoritmo de assinatura SHA-256 a confirmar na homologação (P0-2).
- Atenção DV do CNPJ alfanumérico não implementado (apenas formato) — aguarda doc RFB.

## 8. Próximos passos recomendados

1. Fechar P0-2/P0-3/P0-6/P0-7/P0-8 com certificado real e parecer jurídico.
2. Implementar mTLS/XMLDSig real, validador XSD pós-julho/2026 e renderizador DANFSe.
3. Popular catálogos (Anexos B/C + parâmetros municipais) e vincular `replaces_note_id`.
4. Rodar `ux-review`, `axe` e Playwright no app real (1440/1024/768/390, zoom 200%).
5. Formalizar `design/ux/interaction-patterns.md` com ComboboxCatalogo, MonthPicker, TomadorCombobox.
6. Decidir backend alvo, modelo de certificado, volume, reemissão, PDF, ambiente, adesão municipal (§13 do estudo).

## 9. Veredito final

**APROVADO para consolidação e commit na branch `nfse_emissor`**, com os bloqueantes P0 registrados como pendências de spike/homologação. Nenhum erro de tipo, lint ou teste. A implementação é aditiva e não quebra os 1013 testes existentes.
