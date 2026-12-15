# Catálogo fiscal NFS-e

Arquivos de dados do módulo NFS-e (catálogo fiscal e de localidades). São **dados estáticos
versionados no repositório**, não baixados em runtime.

## Arquivos

| Arquivo | Conteúdo |
| --- | --- |
| `nfse-ctribnac.json` | 338 códigos de tributação nacional (`cTribNac`) da NFS-e Nacional, com descrição oficial. Formato `{ "010101": "Análise e desenvolvimento de sistemas." }`. |
| `nfse-lc116.json` | Lista da LC 116/2003 agrupada por item/subitem, com os desdobramentos nacionais (`cTribNac`) de cada subitem. |
| `nfse-nbs.json` | Árvore completa da NBS 2.0 (2.414 níveis: seção, capítulo, posição, subposição, item e subitem), com código, descrição e chave. |
| `nfse-nbs-subitens.json` | 892 subitens NBS 2.0 de 9 dígitos, usados na sugestão do campo NBS. |
| `nfse-cst.json` | 18 CSTs do IBS/CBS (3 dígitos), com descrição, flags e lista de classes NFS-e (`classesNfse`). |
| `nfse-cclasstrib.json` | 73 cClassTrib do IBS/CBS com `IndNFSE=true` (recorte serviços NFS-e, 6 dígitos), com CST pai, redução e tipo de alíquota. |
| `nfse-cindop.json` | 39 indicadores da operação — cIndOp (6 dígitos, art. 11 LC 214/2025), com nome, dispositivo legal, local da operação/fornecimento e flag `servico` (23 serviços). |

## Fontes

- **LC 116/2003 (Planalto):** https://www.planalto.gov.br/ccivil_03/leis/lcp/lcp116.htm
  — lista de serviços anexa (itens 1 a 40 e 99).
- **Anexo B da NFS-e Nacional (cTribNac):** documentação técnica do Portal
  Nacional da NFS-e (`gov.br/nfse`), aba `LISTA.SERV.NAC.`.
- Compilação dos 338 códigos em JSON/CSV: repositório público
  `transformax2205-droid/codigo-tributacao-nacional-nfse` (CC BY 4.0),
  derivado do Anexo B e da LC 116/2003.
- **NBS 2.0:** relatório público do Power BI indicado pelo escritório
  (dataset `5f15701c-ae45-43f9-bcf0-33e4a152e920`, versão `NBS_2.00`).
  Extração feita a partir da entidade `NBS_Capitulo_a_Subitem_Expandida`;
  os textos foram reparados de CP437/CP850 para UTF-8 e os níveis
  normalizados em `chave`, `codigo`, `descricao` e `nivelDigitos`.
  O portal espera o código NBS com **9 dígitos sem pontos** (`101011100`);
  a interface exibe `1.0101.11.00` e envia os 9 dígitos.
- **IBS/CBS (LC 214/2025):** `docs/utils/classTrib.json` (18 CSTs, 173
  cClassTrib) e `docs/utils/indOper.json` (39 cIndOp, vigentes desde
  2025-11-17). Curadoria via `scripts/curar-ibs-cbs.py`:
  - `nfse-cst.json`: 18 CSTs com `temNfse`, `totalClasses` e `classesNfse`.
  - `nfse-cclasstrib.json`: só `IndNFSE=true` (73 códigos de serviço),
    sem inativos, ordenado, com `cst`, `descricaoCst`, `pRedIBS/CBS`,
    `tipoAliquota` e `link`. Regra: `codigo.slice(0,3) === cst`.
  - `nfse-cindop.json`: 39 operações com `servico: true` em 23 códigos
    (02 exame de imóvel, 03 pessoa, 04 evento, 05 bem móvel, 06/07
    transporte, 08 via, 09 telecom, 10 demais serviços). `01/11/12/13`
    (bens, energia, gás, dutos) ficam com `servico: false` para validação.
  - Payload sempre em dígitos: CST 3, cClassTrib 6, cIndOp 6.

## Regra de formação do cTribNac

`cTribNac` = **item (2) + subitem (2) + desdobro nacional (2)**. Exemplo:
`01.01.01` = item 1, subitem 1.01, desdobro 01. No payload fiscal vai sem pontos
(`010101`). A interface aceita e auto-formata no padrão `00.00.00`.

Os itens `07.xx` são de **construção civil** e habilitam os campos dinâmicos de
obra (CNO/CEI, inscrição imobiliária e endereço completo da obra).

## Atualização

Ao atualizar o catálogo, preserve o formato e rode os testes. Os arquivos são
importados por `shared/nfse-catalogo.ts` e consumidos pelo módulo NFS-e e pela
consulta de municípios.
