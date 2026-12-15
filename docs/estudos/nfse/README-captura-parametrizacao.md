# Captura do Swagger/OpenAPI da API de Parametrização Municipal

> **Documento histórico.** Registro de apoio do estudo de parametrização municipal da NFS-e (sem
> data registrada no texto). A emissão de NFS-e foi descontinuada e removida do código
> ([ADR 0019](../../adr/0019-nfse-somente-coleta.md)); hoje o módulo NFS-e faz somente coleta de
> documentos do ADN Contribuintes. Consulte [Módulo NFS-e](../../../knowledge/nfse.md) para o
> presente.

## URLs do Swagger por ambiente

| Ambiente | Swagger UI | Base da API |
|---|---|---|
| Produção Restrita (homologação) | https://adn.producaorestrita.nfse.gov.br/parametrizacao/docs/index.html | https://adn.producaorestrita.nfse.gov.br |
| Produção | https://adn.nfse.gov.br/parametrizacao/docs/index.html | https://adn.nfse.gov.br |

## Método 1 — Script automatizado (recomendado)

```powershell
# Ambos os ambientes:
npx tsx scripts/nfse/capture-parametrizacao-openapi.ts

# Apenas um ambiente:
npx tsx scripts/nfse/capture-parametrizacao-openapi.ts --env producao
npx tsx scripts/nfse/capture-parametrizacao-openapi.ts --env homologacao
```

O script tenta os endpoints candidatos (`/parametrizacao/v3/api-docs`, `/parametrizacao/swagger.json`, `/parametrizacao/openapi.json`, etc.) e salva em
`docs/estudos/nfse/artefatos-oficiais/<data>/parametrizacao-<ambiente>-openapi-<data>.json` + `.sha256`.

Se o endpoint exigir mTLS, exporte as variáveis antes:
```powershell
$env:NFSE_PROBE_PFX_PATH="C:\caminho\teste.pfx"
$env:NFSE_PROBE_PFX_PASSWORD="senha-do-teste"
```

## Método 2 — Manual via navegador

1. Abra o Swagger UI do ambiente desejado.
2. No topo da página, clique em **"Download"** ou acesse diretamente:
   - `https://<host>/parametrizacao/v3/api-docs`
   - `https://<host>/parametrizacao/swagger.json`
   - `https://<host>/parametrizacao/openapi.json`
3. Salve o JSON em `docs/estudos/nfse/artefatos-oficiais/<data>/parametrizacao-<ambiente>-openapi-<data>.json`.
4. Calcule o SHA-256:
   ```powershell
   (Get-FileHash -Algorithm SHA256 "docs/estudos/nfse/artefatos-oficiais/<data>/parametrizacao-<ambiente>-openapi-<data>.json").Hash
   ```
5. Salve o hash em um arquivo `.sha256` ao lado.

## Método 3 — Via curl com mTLS (se o spec exigir certificado)

```powershell
curl --cert C:\caminho\teste.pfx:senha --cacert cadeia.pem `
  -o docs/estudos/nfse/artefatos-oficiais/<data>/parametrizacao-homologacao-openapi-<data>.json `
  https://adn.producaorestrita.nfse.gov.br/parametrizacao/v3/api-docs
```

## O que fazer após capturar

1. Conferir se os endpoints do manual (a–l) estão presentes no spec:
   - `/parametrizacao/{codigoMunicipio}/convenio`
   - `/parametrizacao/{codigoMunicipio}/{codigoServico}/{competencia}/aliquota`
   - `/parametrizacao/{codigoMunicipio}/{competencia}/servicos`
   - `/parametrizacao/{codigoMunicipio}/{competencia}/retencoes`
   - `/parametrizacao/{codigoMunicipio}/{competencia}/retencoes/excecoes`
   - `/parametrizacao/{codigoMunicipio}/{codigoServico}/{competencia}/regimes_especiais`
   - `/parametrizacao/{codigoMunicipio}/{numeroBeneficio}/{competencia}/beneficio`
2. Registrar o SHA-256 no `catalog-manifest.json` (a criar) com `{ arquivo, versao, vigenciaInicio, fonte, sha256 }`.
3. Atualizar `parametrizacao-adapter.ts` se os paths/schemas diferirem do manual.
4. Criar testes de contrato (golden) em `tests/unit/nfse-parametrizacao.test.ts`.

## Observações

- A API de Parametrização é hospedada no **ADN** (não no SEFIN).
- Autenticação das chamadas à API: mTLS com certificado ICP-Brasil.
- O Swagger UI em si pode ser público; se não for, use mTLS (Método 3).
- Se o spec não for encontrado, tente também `/parametrizacao/docs` ou `/parametrizacao/api-docs`.
- Nem todos os municípios são conveniados — a consulta `convenio` retorna `aderenteAmbienteNacional`.
