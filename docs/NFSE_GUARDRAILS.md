# Guardrails — Módulo NFS-e (somente coleta)

> **Status:** vivo · **Última revisão:** 15/12/2026 · **Fonte de verdade:**
> `electron/main/nfse/`

Invariantes da coleta de NFS-e e os testes que as protegem, definidos após o fim
da emissão ([ADR 0019](adr/0019-nfse-somente-coleta.md)).

## 1. Regras de ouro (não quebrar)

1. **Nunca fabricar dado fiscal.** Sem XML do portal não há nota; sem PDF, o par fecha com
   DANFSe auxiliar ou fica incompleto. Chave fictícia nunca. **Evento, DPS e resumo não são
   nota**: só raiz `NFSe`/`CompNfse` com `infNFSe` entra no acervo, e a chave vem do
   `infNFSe/@Id` (50 alfanuméricos), nunca de campo aninhado.
2. **Modo simulado nunca se confunde com real:** resposta simulada carrega
   `raw.simulado = true` e a busca retorna lista vazia quando não há transporte real.
3. **Produção é fail-closed em duas travas:** `nfseProductionEnabled` **e**
   `nfseRealTransportEnabled`; sem PFX válido a coleta em transporte real falha com
   mensagem clara. Desde 09/dez/2026 as duas vêm ligadas por padrão (kill-switch em
   `/nfse/integracao`), sem afrouxar a regra: desligadas, o comportamento fail-closed
   anterior continua idêntico.
4. **Dono único do cursor:** só `buscarTomadas()` grava `nfse_nsu_control`. Worker e
   gatilho manual compartilham `coleta-lock.ts` (uma consulta por empresa/ambiente).
5. **Cursor nunca regride** e só avança **depois** de persistir a página. Página truncada
   avança apenas pelo maior NSU consumido.
6. **Acervo canônico:** XML/PDF classificados em `ENTRADA`/`SAIDA`, nunca sobrescreve
   (`writeUniqueFile`), SHA-256 persistido. Layouts legados continuam legíveis.
7. **Direção só com evidência:** `entrada`/`saida` só quando o XML prova a participação;
   caso contrário `indefinida` (nunca inventa).
8. **Chave NFS-e é alfanumérica (50 posições):** nunca aplicar `.replace(/\D/g, '')` à
    chave de acesso; o documento do cliente (CNPJ/CPF) é que é normalizado para consulta.
9. **Sem PII em log/auditoria:** chaves de acesso via hash; PFX/senha/PEM/XML cru nunca
    vazam para log, auditoria ou UI.
10. **PDF oficial primeiro:** DANFSe do ADN quando disponível; auxiliar local (NT 008) como
    fallback; `pdf_origem` registra a origem. **Nunca** gerar um "DANFSe" a partir de XML que
    não é NFS-e (o antigo fallback que imprimia o XML cru foi removido): o renderer é
    fail-closed e o PDF auxiliar só existe para NFS-e renderizável.
11. **Dados tributários do prestador não fazem parte do produto:** `nfse_tax_settings` foi
    removido (D3). A coleta nunca depende de dados fiscais do cadastro.
12. **Evento nunca é nota:** `<evento>`/`procEventoNFSe` fica em `nfse_events` e só atualiza a
    `situacao` da nota-pai (`101101`/`105104`/`305101` = cancelada; `105102` = substituída;
    demais = informativos). A situação é lida do Id `EVT` + allowlist de `tpEvento`; nunca do
    texto `xDesc`. Regra `101103`/`105105` NÃO cancelam, apesar da descrição.
13. **Listagem com defesa própria:** `nfse_collected_notes.tipo_documento` filtra evento/outro
    da lista e dos contadores nas DUAS pontas (Main e helpers do renderer). Linha legada
    (`NULL`) e `indeterminado` continuam visíveis; nada é escondido por heurística.
14. **Estado terminal não regride:** `cancelada`/`substituida` nunca volta a `coletada` por
    re-coleta da nota.
15. **Evento pendente não se perde:** sem nota-pai o evento fica `pendente` (com XML no
    acervo) e é reaplicado quando a nota chegar, for re-coletada ou reimportada. A
    reconciliação é idempotente (dedupe pelo Id do evento) e roda na ronda e ao fim da coleta.
16. **O status mostrado é o status absorvido:** a nota exibe a `situacao` final da máquina de
    estados (`domain/status-nfse.ts`), atualizada por evento, nunca um "Indefinida" genérico.

## 2. Arquivos protegidos (não alterar sem testes)

- `electron/main/nfse/application/tomadas-service.ts` — orquestração da coleta.
- `electron/main/nfse/application/coleta-worker.ts` e `coleta-lock.ts` — Worker e lock.
- `electron/main/nfse/infrastructure/sefin-adapter.ts` — rota ADN e transporte; não
  inventar chaves/notas em modo simulado.
- `electron/main/nfse/infrastructure/nfse-nsu-control.ts` — cursor/backoff.
- `electron/main/nfse/infrastructure/canonical-file-store.ts` — acervo; nunca sobrescreve.
- `electron/main/nfse/domain/direcao-policy.ts` e `domain/documento-nfse.ts` — classificação
  de direção e de tipo de documento.
- `electron/main/nfse/domain/status-nfse.ts` e `application/eventos-nfse.ts` — máquina de
  estados e absorção de eventos.
- `electron/main/nfse/infrastructure/mtls-transport.ts` e `xml-dsig.ts` (`pfxToPem`) —
  compartilhados com o módulo DF-e; não remover junto com NFS-e.
- `electron/main/db/repositories/nfse-collected-notes.ts` e `nfse-events.ts`.

## 3. Testes de proteção (executar antes de merge)

```powershell
npm run typecheck
npx vitest run tests/unit/nfse-tomadas.test.ts tests/unit/nfse-tomadas-cursor.test.ts `
  tests/unit/nfse-gate-e-coletas.test.ts tests/unit/nfse-coleta-worker.test.ts `
  tests/unit/nfse-canonical-acervo-guardrail.test.ts tests/unit/nfse-legado-migration.test.ts `
  tests/unit/nfse-documento-nfse.test.ts tests/unit/nfse-eventos-coleta.test.ts `
  tests/unit/fiscal-coletas.test.ts
```

E o gate completo da suíte: `npm run verify`.

## 4. Checklist antes de alterar o módulo NFS-e

- [ ] Rodou `npm run typecheck` (0 erros)?
- [ ] Rodou os testes de coleta acima (todos verdes)?
- [ ] Se alterou o cursor, a regra “nunca regride / só avança após persistir” continua?
- [ ] Se alterou o Worker, o lock continua único com o gatilho manual?
- [ ] Se alterou o acervo, continua sem sobrescrever com hash persistido?
- [ ] Não confundiu modo simulado com real (sem chave fictícia)?
- [ ] Não removeu infraestrutura compartilhada com o DF-e (mTLS, `pfxToPem`)?
- [ ] Chave alfanumérica preservada (sem `\D`)?
