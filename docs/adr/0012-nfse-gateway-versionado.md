# ADR 0012 — Porta `NfseGateway` com adaptadores (Sefin Nacional / municipal), leiaute versionado

- **Status:** Aceita; arquitetura de emissão superada em parte pelo [ADR 0019](0019-nfse-somente-coleta.md) (coleta)
- **Data:** 02/dez/2026
- **Decisores:** Equipe AurumBit Portal
- **Relacionados:** ADR 0011, P0-1a (matriz de versões)

## Contexto

A API oficial (Sefin Nacional) usa DPS + mTLS + XMLDSig; municípios conveniados
podem usar webservice próprio. O leiaute evolui (v1.01, NT 009, NT 010, CNPJ
alfanumérico, Ato Conjunto 7/2026). O adaptador precisa suportar leitura
retrocompatível e envio de eventos no leiaute vigente (FAL-007).

## Decisão

1. Definir porta `NfseGateway` em `electron/main/nfse/domain/ports.ts` com métodos
   `emitir(dps)`, `consultarNfse(chave)`, `consultarDps(id)`, `registrarEvento(...)`.
2. Implementações: `SefinNacionalAdapter` (oficial) e `SefinMunicipalAdapter` (opcional,
   selecionado por cliente).
3. Todo job e toda nota carregam `leiauteVersion`, `ntVersion`, `catalogVersion` e
   `xsdPackageHash`; o snapshot da nota congela esses valores.
4. Gateway expõe `suporta(leiauteVersion, ntVersion)`; adaptador mantém leitura
   retrocompatível (XML antigo) e envio de eventos no leiaute vigente.
5. Matriz de versões e gatilhos (P0-1a) publicada em `docs/adr/`; validador local
   troca de XSD por competência sem editar código.
6. Regra de chave de acesso do Release 3 (serie da DPS + 4 caracteres alfanuméricos)
   isolada em política.

## Consequências

- Positiva: desacopla domínio da API; permite homologação incremental.
- Negativa: complexidade de versionamento; exige testes FAL-007.
