# Guardrails — Módulo NFS-e (Portal Nacional)

> Documento de proteção. Define as **invariantes** que não podem ser quebradas por
> futuras alterações, e os **testes** que as protegem. Atualizado em 05/12/2026.

## 1. Regras de ouro (não quebrar)

1. **A emissão é direta com o certificado digital do próprio cliente.** Não reintroduzir procuração/mandato/autorização intermediária sem decisão explícita. A tabela `nfse_authorizations` e o repositório foram removidos.
2. **Toda DPS gerada deve validar 100% contra `DPS_v1.01.xsd`** (`resources/nfse-xsd/v1.01/`). Protegido por `tests/unit/nfse-xsd-golden.test.ts` (9 cenários).
3. **Produção é fail-closed em 4 travas:** sem `fetchImpl` o adapter aborta; sem assinatura real o `vault-signer` aborta; resposta simulada em produção aborta; sem certificado válido a emissão nem começa. Protegido por `nfse-mtls-transport.test.ts` e `nfse-conformidade.test.ts`.
4. **Modo simulado nunca é confundido com real:** toda resposta simulada carrega `raw.simulado = true` e protocolo/chave com prefixo `SIM-`. O "teste de conexão" retorna `simulated: true` nesse modo.
5. **ISS na nota é a alíquota municipal (2% a 5%).** A alíquota efetiva do Simples é apenas informativa (DAS). Protegido por `nfse-regimes.test.ts` e `fiscal-values-policy.ts`.
6. **Alíquota do ISS nunca fora de 2%–5%** (LC 116/2003). Protegido por `validateValores`.
7. **Idempotência:** mesma `idempotencyKey` retorna o mesmo job/nota; reenvio não duplica número. Protegido por `nfse-emissao-e2e.test.ts` e `nfse-conformidade.test.ts`.
8. **Numeração nunca retrocede:** `sincronizarComPortal` usa `Math.max(local, portal)`. Protegido por `nfse-emissao-integridade.test.ts`.
9. **Lease de certificado:** 1 emissão por (certificado, cliente) por vez; segundo cliente é bloqueado (throws CONFLICT). Protegido por `nfse-concurrency.test.ts`.
10. **Duplo clique não processa duas vezes:** `jobs.acquire` retorna null na segunda chamada. Protegido por `nfse-concurrency.test.ts`.
11. **Acervo canônico:** XML e PDF classificados em `ENTRADA`/`SAIDA` no layout `<AAAA>/<MM.AAAA>/<ENTRADA|SAIDA>/` (central de notas), nunca sobrescreve (`writeUniqueFile`), hash SHA-256 persistido. Compatibilidade com layout legado `Entradas/`/`Saidas/` mantida em `parseNfseDirecaoFromPath`. Protegido por `nfse-tomadas.test.ts` e `nfse-canonical-acervo-guardrail.test.ts`.
12. **Tomador não identificado usa `<cNaoNIF>`** (não `<indNaoIdentificado>`). Protegido por `nfse-xsd-golden.test.ts`.
13. **Obra (cTribNac 07.x) exige `cObra` ou `end` (choice, não ambos) + `xBairro`.** Protegido por `nfse-xsd-golden.test.ts`.
14. **CNPJ alfanumérico preserva letras** (não usar `.replace(/\D/g)` no documento). Protegido por correção em `emitir/page.tsx`.
15. **Prévia fiscal usa `/\D/g` (não `/\\D/g`)**. Protegido por correção.

## 2. Arquivos protegidos (não alterar sem testes)

- `electron/main/nfse/infrastructure/dps-builder.ts` — geração do XML do DPS. Qualquer mudança deve manter os 9 cenários golden passando.
- `electron/main/nfse/infrastructure/xsd-validator.ts` — validação XSD real. Não desabilitar em produção.
- `electron/main/nfse/infrastructure/sefin-adapter.ts` — endpoints e transporte. Não inventar chaves/notas em modo simulado.
- `electron/main/nfse/infrastructure/vault-signer.ts` — assinatura. Nunca retornar "assinado" falso em produção.
- `electron/main/nfse/domain/fiscal-values-policy.ts` — validações fiscais. ISS entre 2% e 5%.
- `electron/main/nfse/application/emission-service.ts` — orquestração. Ordem: gates → competência → perfil → série → tomador → fiscal → valores → XSD → assinatura → envio → persistência → acervo.
- `shared/nfse-catalogo.ts` + `shared/catalogos/*` — catálogos oficiais. Atualizar `catalog-manifest.json` ao mudar.
- `electron/main/nfse/infrastructure/canonical-file-store.ts` — acervo. Nunca sobrescrever.

## 3. Testes de proteção (executar antes de merge)

```powershell
npm run typecheck
npx vitest run tests/unit/nfse
```

Todos os testes abaixo devem passar:

- `nfse-xsd-golden.test.ts` (9) — conformidade XSD real
- `nfse-emissao-e2e.test.ts` (2) — emissão + idempotência
- `nfse-conformidade.test.ts` (14) — validação + idempotência + imutabilidade
- `nfse-concurrency.test.ts` (3) — lease + duplo clique
- `nfse-regimes.test.ts` (12) — múltiplos regimes
- `nfse-mtls-transport.test.ts` (9) — transporte mTLS
- `nfse-xmldsig.test.ts` (7) — assinatura
- `nfse-tomadas.test.ts` (4) — coleta
- `nfse-status-worker.test.ts` (3) — worker
- `nfse-handlers-extra.test.ts` (9) — handlers

## 4. Checklist antes de alterar o módulo NFS-e

- [ ] Rodou `npm run typecheck` (0 erros)?
- [ ] Rodou `npx vitest run tests/unit/nfse` (todos verdes)?
- [ ] Se alterou `dps-builder.ts`, os 9 golden XSD passam?
- [ ] Se alterou `fiscal-values-policy.ts`, os regimes passam?
- [ ] Se alterou catálogos, atualizou `catalog-manifest.json`?
- [ ] Se alterou `emission-service.ts`, a ordem de gates está preservada?
- [ ] Não reintroduziu procuração/mandato sem decisão explícita?
- [ ] Não desabilitou o validador XSD em produção?
- [ ] Não confundiu modo simulado com real (prefixo SIM-/MOCK-)?