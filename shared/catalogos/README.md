# Catálogo fiscal NFS-e

Arquivos de dados usados pelo módulo de emissão de NFS-e. São **dados estáticos
versionados no repositório**, não baixados em runtime.

## Arquivos

| Arquivo | Conteúdo |
| --- | --- |
| `nfse-ctribnac.json` | 338 códigos de tributação nacional (`cTribNac`) da NFS-e Nacional, com descrição oficial. Formato `{ "010101": "Análise e desenvolvimento de sistemas." }`. |
| `nfse-lc116.json` | Lista da LC 116/2003 agrupada por item/subitem, com os desdobramentos nacionais (`cTribNac`) de cada subitem. |
| `nfse-nbs.json` | Árvore completa da NBS 2.0 (2.414 níveis: seção, capítulo, posição, subposição, item e subitem), com código, descrição e chave. |
| `nfse-nbs-subitens.json` | 892 subitens NBS 2.0 de 9 dígitos, usados na sugestão do campo NBS. |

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

## Regra de formação do cTribNac

`cTribNac` = **item (2) + subitem (2) + desdobro nacional (2)**. Exemplo:
`01.01.01` = item 1, subitem 1.01, desdobro 01. No XML da DPS vai sem pontos
(`010101`). A interface aceita e auto-formata no padrão `00.00.00`.

Os itens `07.xx` são de **construção civil** e habilitam os campos dinâmicos de
obra (CNO/CEI, inscrição imobiliária e endereço completo da obra).

## Atualização

Ao atualizar o catálogo, preserve o formato e rode os testes. O arquivo é
importado por `shared/nfse-catalogo.ts` e usado nos comboboxes de sugestão.
