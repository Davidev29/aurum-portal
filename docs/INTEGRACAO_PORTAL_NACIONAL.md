# Integração com o Portal Nacional da NFS-e (SEFIN)

> **Documento histórico.** Registra o estado do código em `nfse_emissor@c33168c`,
> em 02/12/2026. A emissão de NFS-e foi descontinuada
> ([ADR 0019](adr/0019-nfse-somente-coleta.md)); este documento não descreve o
> produto atual. Para a coleta vigente, consulte
> [NFSE_PADRAO_ATUAL.md](NFSE_PADRAO_ATUAL.md).

> Documento técnico: como o sistema se conecta (e **até onde** se conecta hoje)
> ao Portal Nacional da NFS-e. Estado do código em `nfse_emissor@c33168c`.
> Leitura complementar: `docs/ESTUDO_MODULO_NFSE_EMISSAO.md` (regras fiscais),
> `docs/QA_CONFERENCIA_NFSE.md` (conferência de UI), `docs/relatorio-auditoria-nfse-2026-12-02.md`.

## 0. Resumo executivo (leia isto primeiro)

- Existe **uma camada de integração real e isolada**: `electron/main/nfse/infrastructure/sefin-adapter.ts`
  (`SefinNacionalAdapter`), com URLs oficiais de produção e homologação
  (produção restrita) e métodos para os 5 pontos de contato do portal.
- **Estado atual: homologação simulada.** Nenhum ponto do código injeta o
  transporte mTLS real (`fetchImpl`); sem ele, o adapter responde de forma
  **determinística e marcada como `simulado: true`**. Isso é proposital e
  auditável — nunca confundido com resposta real.
- **Produção é fail-closed em 4 travas independentes**: sem `fetchImpl` o
  adapter aborta; sem assinatura real o `vault-signer` aborta; resposta
  simulada em produção aborta; sem mandato/certificado/sequência a emissão
  nem chega à rede (ver §7).
- O que falta para operar de verdade está listado em §10 (implementar
  `fetchImpl` mTLS com o PFX do cofre + assinatura XMLDSig real + homologar).

## 1. Arquitetura em camadas

```
┌─ Renderer (Next.js) ─────────────────────────────┐
│ src/app/nfse/* · src/components/nfse/*           │  UI, cálculos locais
│ src/lib/nfse-queries.ts (React Query)            │  (shared/nfse-tributos)
└──────────────┬──────────────────────────────────┘
               │ window.aurumBitPortal.nfse.*  (preload)
┌─ Preload ────▼──────────────────────────────────┐
│ electron/preload/index.ts (~linhas 280–310)     │  contextBridge, sem lógica
└──────────────┬──────────────────────────────────┘
               │ IPC ('nfse:*')  — shared/contracts.ts:307–351
┌─ Main ───────▼──────────────────────────────────┐
│ electron/main/nfse/handlers.ts                   │  validação zod + gates
│  application/emission-service.ts                 │  orquestra o fluxo (§4)
│  domain/*.ts (schemas, valores, mandato, série)  │  regras fail-closed
│  infrastructure/sefin-adapter.ts  ◄── PONTO DE   │  HTTP(S) com o portal
│  infrastructure/vault-signer.ts   ◄── CONTATO   │  assinatura XMLDSig
│  infrastructure/dps-builder.ts                   │  monta o XML do DPS
│  infrastructure/canonical-file-store.ts         │  acervo DEPARTAMENTOS/
│  infrastructure/danfse-renderer.ts (stub)       │  PDF (placeholder hoje)
│  application/status-worker.ts                    │  polling de status (45s)
└──────────────────────────────────────────────────┘
```

O renderer **nunca** fala com o portal. Todo tráfego externo nasce no
processo main, atrás de: módulo habilitado (`nfseModuleEnabled`), cofre
desbloqueado, mandato vigente, certificado com lease e sequência de DPS.

## 2. Ambientes e URLs base

Fonte: `electron/main/nfse/infrastructure/sefin-adapter.ts:3-12`.

| Ambiente (`SefinAmbiente`) | SEFIN (DPS/NFS-e) | ADN (documentos auxiliares) | Uso no código |
|---|---|---|---|
| `homologacao` | `https://sefin.producaorestrita.nfse.gov.br` | `https://adn.producaorestrita.nfse.gov.br` | Padrão de **todos** os fluxos (emissão, eventos, worker) |
| `producao` | `https://sefin.nfse.gov.br` | `https://adn.nfse.gov.br` | Aceito pelo adapter, mas **bloqueado na prática** (§7) |

Notas:

- A emissão usa `meta.ambiente` vindo do formulário (`homologacao` é o
  default da UI). `SefinNacionalAdapter.emitirDps` valida o valor e rejeita
  qualquer outra string (`sefin-adapter.ts:120`).
- `consultarStatus / consultarDps / cancelar / registrarEvento` e o
  `status-worker` usam `'homologacao'` fixo (ver §5 e §8).

## 3. Como cada chamada chega ao portal (transporte)

Toda chamada passa por `SefinNacionalAdapter.request()` (`sefin-adapter.ts:68-116`):

1. Monta `baseUrl + path` do ambiente (`sefin-adapter.ts:70`).
2. Headers: sempre `Content-Type: application/xml`; `Idempotency-Key`
   quando a operação tem chave de idempotência; `X-Cert-Thumbprint` com o
   thumbprint do certificado assinante (rastreabilidade, nunca segredo).
3. **Sem `fetchImpl` injetado** → retorna resposta simulada determinística:
   `seed = sha256(method:path:body)[0..12]`, `status 201` com
   `protocolo: SIM-PROT-<seed>` e `chaveAcesso: SIM-CHAVE-<seed>…` para POST,
   `status 200` para GET — sempre com `raw.simulado: true` e a `url` que
   *seria* chamada (`sefin-adapter.ts:75-89`).
4. **Com `fetchImpl`** → `fetch(url, { method, headers, body, signal })`
   com timeout de 15 s (AbortController), lê o corpo como texto, tenta
   `JSON.parse` (cai para texto puro/XML), e extrai `protocolo`/`chaveAcesso`
   do JSON quando presentes (`sefin-adapter.ts:90-115`).
5. `ensureTransport()` (`sefin-adapter.ts:60-66`): se `ambiente === 'producao'`
   e não há `fetchImpl`, lança `UNAVAILABLE` antes de qualquer I/O.

> Hoje **nenhum chamador** passa `fetchImpl`
> (`grep createGateway(` → 8 ocorrências, todas sem o 2º argumento).
> Consequência: 100% das respostas atuais são simuladas. A interface já está
> pronta para o transporte real — falta só injetá-lo (ver §10).

## 4. Fluxo de emissão ponta a ponta

Fonte principal: `electron/main/nfse/application/emission-service.ts`
(`emitir()`), acionado pelo IPC `nfse:emitir` (`handlers.ts`).

| # | Etapa | Onde | Observação |
|---|---|---|---|
| 1 | UI monta o rascunho (tomador, serviço, valores, retenções, IBS/CBS, certificado) | `src/app/nfse/emitir/page.tsx` (`buildPayload`) | Cálculos locais via `shared/nfse-tributos`; sistemática herdada do cadastro |
| 2 | `preload.nfse.emitir(input)` → IPC `nfse:emitir` | `electron/preload/index.ts:281`, `shared/contracts.ts:336` | `input` inclui `idempotencyKey` (UUID gerado na UI) |
| 3 | Gates: módulo ativo, cofre desbloqueado | `handlers.ts:assertEnabled`, `emission-service.ts:50-51` | Fail-closed antes de qualquer I/O |
| 4 | Validação do contrato (`emitirSchema`), competência × `dhEmi`, cliente habilitado, perfil pertence ao cliente, versão vigente | `emission-service.ts:44-70`, `domain/emitir-schema.ts`, `domain/competencia-policy.ts` | `dhEmi` futura > 5 min é rejeitada |
| 5 | Enquadramento fiscal (cTribNac/NBS/CST/cClassTrib/cIndOp × regime), valores (vBC/vISS, base IBS/CBS **sem ISS**), obra 07.x | `domain/fiscal-values-policy.ts` | Retenções (% sobre o bruto) calculadas aqui e gravadas no snapshot |
| 5b | Série da DPS validada na faixa do canal (API: 00001–49999) | `domain/numbering-policy.ts` + `shared/nfse-series.ts` | Fora da faixa → rejeição E0010 antes da rede. Faixas: API 00001–49999, móvel 50000–69999, web 70000–79999, transcrição 80000–89999 (Anexo I v1.01; FAQ v1.3 tema 18) |
| 6 | Mandato vigente **antes** de consumir número de DPS | `domain/mandate-policy.ts`, `emission-service.ts:103-109` | Sem mandato: `FORBIDDEN`, sequência intacta |
| 7 | Idempotência: mesma chave com job `done` retorna o resultado anterior sem alocar novo número | `db/repositories/nfse-jobs.ts`, `emission-service.ts:111-123` | Job `running` concorrente → `CONFLICT` |
| 8 | Lease do certificado + alocação do `nDPS` por (cliente, série, ambiente, leiaute) | `db/repositories/nfse-leases.ts`, `nfs
...[truncated 6154 chars]
