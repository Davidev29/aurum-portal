# Verificação ponta a ponta — Módulo NFS-e (agente orquestrador)

> **Documento histórico.** Registra o estado em 5 de dezembro de 2026. A emissão de NFS-e foi
> descontinuada pelo [ADR 0019](adr/0019-nfse-somente-coleta.md); o módulo hoje faz somente
> coleta. Consulte [Módulo NFS-e](../knowledge/nfse.md) para o presente.

**Data:** 05/12/2026
**Método:** 4 frentes de investigação em paralelo (emissão+perfil, captura de documentos, monitoramento diário, testes/conformidade), leitura de código e execução da suíte.
**Resultado da suíte:** typecheck 0 erros · lint 0 erros (53 avisos) · vitest 108 arquivos / 1121 testes passando · playwright E2E 2/2 passando.

---

## 1. Fluxo de emissão e perfil de serviço

**O que funciona:** perfil → versão por competência → aplicação no formulário de emissão; validação cruzada CST×cClassTrib; NBS/cTribNac/cIndOp com sugestão; ISS entre 2% e 5%; obra para construção civil; idempotência de reenvio.

**Riscos encontrados e corrigidos nesta sessão:**
- `aplicarPerfil` não desligava ISS retido quando o perfil dizia `false` → **corrigido** (agora respeita true/false/null).
- `aplicarPerfil` não limpava campos de obra ao trocar para perfil sem obra → **corrigido** (limpa e volta para "padrão").
- `buildPayload` destruía letras de CNPJ alfanumérico → **corrigido** (mantém A-Z0-9).
- Prévia fiscal rejeitava dados corretos por regex com barra duplicada → **corrigido** (4 ocorrências).
- Manifest de catálogos inconsistente (lc116 0 vs 201, nbs.json não listado) → **corrigido**.

**Riscos remanescentes (não corrigidos, médio risco):**
- Versionamento sem fechamento de vigência (`validTo` permanece null) e sem transação entre update e createVersion.
- `cTribMun` texto livre sem validação.
- `cTribNac`/`NBS` não conferidos contra catálogo no backend (apenas tamanho).
- Regimes lucro/imune sem regras específicas; imune com ISS 2-5% pode ser incompatível com isenção total.
- Lista de perfis não traz versão (select nunca mostra "vX").

## 2. Captura de documentos fiscais (coleta)

**O que funciona:** busca automatizada (simulada/real), importação de XML/PDF, acervo separado Entradas/Saídas, hash SHA-256, paths canônicos, DANFSe auxiliar.

**Riscos remanescentes:**
- Busca em modo simulado retorna 0 notas; endpoint `/SefinNacional/tomadas` não confirmado na documentação oficial.
- Importação de PDF vira "rascunho não fiscal" com dados nulos; deduplicação frágil.
- Sem validação XSD/assinatura no XML importado.
- `filesRoot` ausente → documento "coletado" sem arquivo.
- Sem realocação de coletas entre clientes; exclusão de cliente apaga acervo (cascade).

**Estrutura de pastas (canônica):**
```
<filesRoot>\<Cliente>\DEPARTAMENTOS\FISCAL\NFS-e\{Entradas|Saidas}\AAAA\MM.AAAA\NFS-E N° <numero>.{xml|pdf}
```

## 3. Monitoramento diário

**O que funciona:** worker a cada 45s, single-flight, consulta status, marca rejeitada/cancelada/autorizada, resolve cert por nota, skip de chaves simuladas.

**Corrigido nesta sessão:**
- Fiação do worker em `index.ts` não passava `vault` → **corrigido** (agora passa vault + certificateId null resolvido por nota).

**Riscos remanescentes:**
- Não monitora notas coletadas (Entradas) nem substituições/manifestações automaticamente.
- Substituição com `seq = 1` hardcoded (bug UNIQUE na segunda substituição).
- Cancelamento/substituição/manifestação não persistem na base (handlers só chamam gateway).
- Sem consulta de eventos ADN por chave.
- Sem sincronização NSU (sem chamador do `sincronizarComPortal`).
- Auditoria NFS-e usa `appendAuditEvent` legado (fora da hash-chain); `verifyChain` não bloqueante.
- DANFSe: QR codifica chave bruta (não URL), tomador = prestador (bug de extração), sem IBSCBS destacado.
- Cobertura de testes ausente para todo o monitoramento.

## 4. Testes e conformidade

**O que funciona:** 108 arquivos / 1121 testes passando; typecheck e lint limpos; E2E visual 2/2.

**Gaps críticos (não corrigidos):**
1. XSD real não validado (placeholder fail-closed) + ausência de golden XML por regime → conformidade oficial não comprovada.
2. Idempotência/crash/lease não testados como fluxo → risco de duplicidade.
3. Concorrência/duplo clique (fila + lease de certificado) sem testes.
4. Status worker sem testes.
5. Handlers (40 canais) quase não testados.
6. Múltiplos regimes (MEI, lucro, imune, exterior, obra, substituição) não exercitados.

## 5. Resumo das correções aplicadas nesta sessão

| # | Correção | Arquivo |
|---|---|---|
| 1 | Habilitação NFS-e não exigia aprovador (bloqueio) | `handlers.ts` |
| 2 | Pré-requisitos (certificado + dados fiscais) na tela de cadastro | `client-form.tsx` |
| 3 | Botão importar/vincular certificado no cadastro | `client-form.tsx` |
| 4 | Remoção da estrutura de procuração (opção B: emissão direta) | `emission-service.ts`, `mandate-policy.ts`, `nfse-authorizations.ts`, `schema.ts`, testes, script |
| 5 | `aplicarPerfil`: ISS retido true/false + limpeza de obra | `emitir/page.tsx` |
| 6 | Preview fiscal regex corrigida (4 ocorrências) | `emitir/page.tsx` |
| 7 | CNPJ alfanumérico não perde letras | `emitir/page.tsx` |
| 8 | Fiação do worker passa vault | `index.ts` |
| 9 | Manifest de catálogos corrigido (lc116, nbs.json) | `catalog-manifest.json` |

## 6. Próximos passos (por prioridade)

1. **XSD real + golden XML por regime** (crítico para conformidade).
2. **Idempotência/crash/lease + concorrência** (crítico para evitar duplicidade).
3. **Handlers + status worker com testes** (alto).
4. **Cancelamento/substituição/manifestação persistindo na base** (alto).
5. **Monitoramento de coletas + NSU** (alto).
6. **Envio real ao governo** (ligar mTLS + XSD no pacote instalado).
7. **Tela de emissão** (ambiente + certificado + selo coerente).
8. **Percentual ISS vindo do governo** (parametrização).
9. **Coleta** (endpoint oficial, validação XML, edição de dados).

**Critério de pronto:** nota emitida em ambiente real com chave devolvida pelo governo, documento conferido contra XSD, percentual com fonte, arquivo guardado, situação atualizada na consulta e acervo organizado.
