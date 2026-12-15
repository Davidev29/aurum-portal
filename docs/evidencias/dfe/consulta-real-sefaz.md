# Evidência — consulta real ao NFeDistribuicaoDFe (produção)

> **Documento histórico.** Evidência da consulta real de 7 de dezembro de 2026. Não descreve
> necessariamente o comportamento atual; consulte
> [Módulo DF-e](../../../knowledge/modulo-dfe.md) para o presente.

Data: 2026-12-07 (execução local, horário UTC)

Certificado: A1 PJ vinculado ao CNPJ 20426311000124, exportado temporariamente do repositório
de certificados do Windows apenas para o teste (PFX apagado ao final). Nenhuma senha, PFX ou
XML de cliente foi gravado no repositório.

## Transporte

- `createMtlsFetch` (TLS 1.2+, mTLS) com PFX do Windows Store.
- Handshake TLS e autenticação mTLS aceitos pela SEFAZ.
- `NODE_OPTIONS=--use-system-ca` necessário no Node 26 para usar a cadeia ICP-Brasil do Windows.

## Validação do envelope

| Tentativa | Ajuste | Resultado |
|---|---|---|
| 1 | `cUFAutor=91`, `tpAmb=1` (homologação) | cStat 215 — falha de esquema |
| 2 | `cUFAutor=35`, `tpAmb=1` (homologação) | cStat 252 — ambiente divergente |
| 3 | `cUFAutor=35`, `tpAmb=2` (homologação) | **cStat 137 — nenhum documento localizado** |
| 4 | `cUFAutor=35`, `tpAmb=1` (produção) | **cStat 138 — 50 documentos localizados** |

## Resultado da consulta real em produção

```json
{
  "ambiente": "producao",
  "cnpj": "20426311000124",
  "ultNsuEnviado": "000000000000000",
  "cStat": "138",
  "xMotivo": "Documento(s) localizado(s)",
  "ultNsuRetornado": "000000000005102",
  "maxNsu": "000000000006146",
  "qtdDocumentos": 50,
  "schemas": [
    "resNFe_v1.01.xsd",
    "procNFe_v4.00.xsd",
    "procEventoNFe_v1.00.xsd"
  ],
  "nsus": [
    "000000000005053",
    "000000000005054",
    "000000000005055"
  ],
  "duracaoMs": 945
}
```

## Observação sobre 656

Consultas subsequentes em sequência rápida receberam cStat 656 (consumo indevido), confirmando
que o controle de backoff do módulo é necessário. Nenhum NSU foi avançado nesses ciclos.

O script `scripts/verify-dfe-flow.ts` reproduz o teste com `DFE_CERT_PATH`/`DFE_CERT_PASS`
por variáveis de ambiente e salva o resumo em `docs/evidencias/dfe/fluxo-real.json`.
