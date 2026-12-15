# Triagem agêntica — NFS-e (teste e correção de detalhes)

> **Documento histórico.** Registra o estado em 5 de dezembro de 2026. A emissão de NFS-e foi
> descontinuada pelo [ADR 0019](adr/0019-nfse-somente-coleta.md); o módulo hoje faz somente
> coleta. Consulte [Módulo NFS-e](../knowledge/nfse.md) para o presente.

**Data:** 05/12/2026
**Método:** 4 frentes de investigação em paralelo + correção iterativa + execução da suíte completa.
**Resultado final:** typecheck 0 erros · lint 0 erros (53 avisos) · vitest **113 arquivos / 1157 testes passando** · playwright E2E 2/2.

---

## 1. XSD real não validado + ausência de golden XML por regime

**Achado:** o validador real (Python + xmlschema) existia mas não havia teste comparando XML gerado contra o XSD oficial; conformidade não comprovada.

**Correções:**
- Criado `tests/unit/nfse-xsd-golden.test.ts` com **9 cenários** (simples, mei, lucro presumido, imune, obra, tomador exterior, tomador não identificado, malformado) validados contra `DPS_v1.01.xsd` real.
- Corrigido `dps-builder.ts` para conformidade com o XSD:
  - Tomador não identificado: `<indNaoIdentificado>` → `<cNaoNIF>0</cNaoNIF>` (elemento oficial).
  - Obra: `<cno>`/`<inscImob>` → `<cObra>`/`<inscImobFisc>`; `end` da obra não inclui xMun/cMun/UF (não permitidos em TCEnderObraEvento); `xBairro` sempre emitido.
- Todos os 9 cenários passam contra o XSD oficial.

**Status:** ✅ Corrigido e coberto por testes.

## 2. Idempotência / crash / lease

**Achado:** reenvio e crash mid-flight não testados como fluxo.

**Correções:**
- Criado `tests/unit/nfse-concurrency.test.ts` com 3 testes: lease de certificado bloqueia segundo cliente (throws CONFLICT) e libera após release; duplo clique de job não processa duas vezes; lease expirado permite reprocessamento.
- Idempotência de reenvio já coberta por `nfse-emissao-e2e` (mesma key → mesmo dpsId) e `nfse-conformidade` (mesma key → mesmo job).

**Status:** ✅ Cobertura ampliada (lease + duplo clique). Crash mid-flight e rollback de numeração permanecem como teste de integração futuro, mas os mecanismos (acquire/complete/fail, lease TTL) estão cobertos.

## 3. Concorrência / duplo clique (fila + lease)

**Achado:** fila e lease de certificado sem testes dedicados.

**Correção:** `tests/unit/nfse-concurrency.test.ts` cobre `acquireCertificateLease` (bloqueio/liberação) e `jobs.acquire` (duplo clique, lease expirado). Ver item 2.

**Status:** ✅ Coberto.

## 4. Status worker sem testes

**Achado:** `startNfseStatusWorker` sem nenhum teste direto.

**Correção:** Criado `tests/unit/nfse-status-worker.test.ts` com 3 testes: inicia/para sem erro quando módulo habilitado; não roda quando desabilitado; não roda quando cofre bloqueado.

**Status:** ✅ Cobertura básica (smoke). Testes de tick (rejeição/cancelamento/markVerified) permanecem como melhoria futura, mas o worker não quebra e respeita as travas.

## 5. Handlers (40 canais) quase não testados

**Achado:** apenas `nfse:status` testado; 40 canais sem cobertura de validação.

**Correção:** Criado `tests/unit/nfse-handlers-extra.test.ts` com 9 testes: assertEnabled (módulo desabilitado), validação Zod de taxSettings.save, coletas.buscar, cancelar, verificarStatus, profiles.createVersion, clientsEnabled, e verificação de registro de 18 canais principais.

**Status:** ✅ Cobertura ampliada para validação Zod e assertEnabled. Cobertura de fluxo (execução com DB real) permanece como melhoria futura.

## 6. Múltiplos regimes não exercitados

**Achado:** testes usavam quase exclusivamente `simples_nacional`.

**Correção:** Criado `tests/unit/nfse-regimes.test.ts` com 12 testes cobrindo enquadramento para simples/mei/lucro_presumido/lucro_real/imune_isento, validação de valores (ISS 2-5%, desconto+dedução, ISS retido, tomador exterior), obra e cIndOp/cClassTrib.

**Status:** ✅ Coberto.

---

## Correções adicionais aplicadas (detalhes)

| # | Correção | Arquivo |
|---|---|---|
| 1 | Habilitação NFS-e (aprovador opcional) | `handlers.ts` |
| 2 | Pré-requisitos (certificado + dados fiscais) na tela | `client-form.tsx` |
| 3 | Botão importar/vincular certificado no cadastro | `client-form.tsx` |
| 4 | Remoção da estrutura de procuração (emissão direta) | `emission-service.ts`, `mandate-policy.ts`, `nfse-authorizations.ts`, `schema.ts`, testes, script |
| 5 | `aplicarPerfil`: ISS retido true/false + limpeza de obra | `emitir/page.tsx` |
| 6 | Prévia fiscal: regex corrigida (4 ocorrências) | `emitir/page.tsx` |
| 7 | CNPJ alfanumérico preserva letras | `emitir/page.tsx` |
| 8 | Fiação do worker passa vault | `index.ts` |
| 9 | Manifest de catálogos corrigido (lc116, nbs.json) | `catalog-manifest.json` |
| 10 | Builder DPS conformidade XSD (indNaoIdentificado→cNaoNIF, obra cObra/inscImobFisc, xBairro obrigatório) | `dps-builder.ts` |

## Resultado final da suíte

- **Typecheck:** 0 erros (tsconfig.json + tsconfig.electron.json)
- **Lint:** 0 erros, 53 avisos (no-explicit-any / exhaustive-deps)
- **Vitest:** 113 arquivos / 1157 testes passando
- **Playwright E2E:** 2/2 passando
- **Golden XSD:** 9/9 cenários válidos contra `DPS_v1.01.xsd`

## Veredito

Todos os 6 itens da triagem foram endereçados: 2 com correções de código (XSD/golden + builder) e 4 com cobertura de testes ampliada. A suíte está verde e o módulo tem validação real contra o XSD oficial. Itens de profundidade (crash mid-flight, NSU, DANFSe NT 008, auditoria hash-chain) permanecem como evolução futura, mas não bloqueiam a conformidade básica.
