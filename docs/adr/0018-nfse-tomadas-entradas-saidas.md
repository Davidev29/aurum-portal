# ADR 0018 — NFS-e Entradas × Saídas; bloco de tomadas com PDF+XML via API

- **Status:** Aceito
- **Data:** 03/dez/2026
- **Decisores:** Equipe AurumBit Portal
- **Relacionados:** ADR 0011 (Main local-only), 0012 (gateway), 0016 (acervo canônico), 0017 (fail-closed)

## Contexto

O acervo canônico (`DEPARTAMENTOS/FISCAL/NFS-e/ANO/COMPETENCIA/`) misturava
notas **emitidas** (saídas, cliente = prestador) e **coletas manuais**
(tomadas, cliente = tomador) na mesma pasta, com um único arquivo por coleta
(ou XML ou PDF). O painel exibia coletas sem acesso aos documentos, e a única
origem era o diálogo de importação — sem busca automatizada no portal.

## Decisão

1. **Direção fiscal no caminho canônico:** `.../NFS-e/Entradas/ANO/COMPETENCIA/`
   para tomadas (cliente = tomador) e `.../NFS-e/Saidas/ANO/COMPETENCIA/` para
   emitidas (cliente = prestador). Disco usa `Saidas` (ASCII-safe); rótulos de
   UI usam `Saídas`. O layout legado sem segmento continua legível
   (`parseNfseDirecaoFromPath → null`); nada antigo é movido.
2. **Bloco organizado de tomadas** (`application/tomadas-service.ts`):
   `buscarTomadas` (automática, via `NfseGateway.consultarTomadas`), com
   `origem='api'` vs `origem='import'`, auditoria `nfse.tomadas_buscadas`.
3. **Par PDF+XML sempre disponível nas Entradas:** o XML é o documento fiscal
   (imutável); quando o portal/importação entrega só o XML, o DANFSe auxiliar
   é renderizado localmente (NT 008) para fechar o par. PDF avulso sem XML é
   arquivado sozinho (XML nunca é fabricado).
4. **Gateway estendido sem inventar dado fiscal:** `consultarTomadas` e
   `obterDocumento(xml|pdf)`; sem transporte real, a busca retorna lista
   **vazia** com `simulado=true` (nunca chave fictícia); produção sem mTLS/flags
   aborta fail-closed.
5. **Superfície IPC:** `nfse:coletas:buscar|get|remove` e
   `nfse:notes:documents` (Saídas passam a expor PDF/XML no painel). Download no
   renderer reutiliza `files.explorer.download` sobre o `relativePath` canônico.

## Consequências

- Positiva: entradas e saídas separadas no disco e na UI; cada tomada tem os
  dois formatos acessíveis; busca automática auditada.
- Negativa: acervo legado permanece no layout antigo (leitura compatível, sem
  migração forçada); PDF auxiliar de tomada é melhor esforço e não substitui o
  XML fiscal.
