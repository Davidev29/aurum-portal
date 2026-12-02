# ADR 0011 — Módulo NFS-e no Main, local-only; renderer só IPC

- **Status:** Aceito
- **Data:** 02/dez/2026
- **Decisores:** Equipe AurumBit Portal
- **Relacionados:** ADR 0001 (local-only), 0002 (export estático), 0004/0005 (cofre)

## Contexto

A emissão de NFS-e exige mTLS com certificado ICP-Brasil, assinatura XMLDSig da DPS,
validação XSD e escrita canônica de PDF/XML. O renderer roda em contexto estático
Next.js (export estático) e não pode acessar `fs`, `path`, rede ou certificado.

## Decisão

1. O módulo NFS-e é implementado no **processo principal do Electron**, local-only,
   sem novo servidor, sem proxy TLS de certificado e sem Node no renderer (ADR 0001/0002).
2. O renderer apenas chama `nfse:*` via IPC validado com Zod e recebe eventos de
   progresso. Nenhuma chave privada, senha, PFX, XML cru ou caminho absoluto volta ao
   renderer.
3. A camada de aplicação (`electron/main/nfse/application`), domínio
   (`electron/main/nfse/domain`) e infraestrutura (`electron/main/nfse/infrastructure`)
   vivem no Main; UI em `src/app/nfse` e `src/components/nfse`.
4. Reaproveitar `resolveVerified`, `assertNoReparsePoints`, `writeUniqueFile` e o
   padrão de `document_jobs` (ADR 0009).

## Consequências

- Positiva: reuso da infraestrutura madura; isolamento de segredo preservado.
- Negativa: todo fluxo fiscal passa pelo IPC; latência adicional, mitigada por eventos
  de progresso e queries React Query.
