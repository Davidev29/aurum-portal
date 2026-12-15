# Evidências do módulo DF-e

> **Documento histórico.** Índice de evidências registradas em 7 e 8 de dezembro de 2026. Não
> descreve necessariamente o comportamento atual; consulte
> [Módulo DF-e](../../../knowledge/modulo-dfe.md) para o presente.

## 1. Coleta real contra a SEFAZ

Arquivo: `consulta-real-sefaz.md`

- Certificado A1 PJ do CNPJ informado, exportado **temporariamente** do Windows Store apenas para o teste.
- mTLS aceito; envelope corrigido para `cUFAutor=35` e `tpAmb` coerente com o ambiente.
- Homologação: `cStat 137` (sem documentos).
- Produção: **`cStat 138`, 50 documentos localizados**, `ultNSU=...5102`, `maxNSU=...6146`, schemas `resNFe_v1.01.xsd`, `procNFe_v4.00.xsd`, `procEventoNFe_v1.00.xsd`.

> Nenhum PFX, senha ou XML real foi gravado no repositório. O arquivo temporário foi removido.

## 2. Fluxo de persistência / idempotência

Arquivos: `fluxo-simulado.json` e `fluxo-real.json`

- `fluxo-simulado.json`: execução completa do `syncCompany` com resposta SOAP simulada
  (resNFe de exemplo, **não é documento real**). Comprova:
  - resumo salvo como `RESUMO`;
  - `ultNSU` avançou de `0` para `1`;
  - reprocessamento do mesmo lote **não duplicou** (1 documento antes e depois);
  - XML gravado em disco com `hash` conferido;
  - nenhuma manifestação foi enviada.
- `fluxo-real.json`: execução subsequente em produção recebeu `cStat 656` (consumo indevido)
  e o módulo **não avançou o NSU**, confirmando o backoff. A consulta real bem-sucedida
  está documentada no item 1.

## 3. UI/UX — capturas do app desktop real

Pasta: `ui/`

| Arquivo | O que mostra |
|---|---|
| `01-central-nfse-intacta.png` | aba NFS-e original, inalterada |
| `02-aba-nfe-documentos.png` | aba NF-e com dois documentos (RESUMO e COMPLETO) |
| `03-aba-nfce-vazia.png` | aba NFC-e (empty state isolado) |
| `04-aba-cte-vazia.png` | aba CT-e (empty state isolado) |
| `05-aba-mdfe-vazia.png` | aba MDF-e (empty state isolado) |
| `06-detalhe-dfe.png` | estado após clique em “Ver” na aba NF-e |

Os documentos exibidos na UI são de **exemplo** (semeados apenas para a captura e removidos
do banco local depois). A tela é a do Electron real, com preload e IPC reais.

## 4. Como reproduzir

```powershell
$env:DFE_CERT_PATH='<pfx temporário>'
$env:DFE_CERT_PASS='<senha temporária>'
$env:NODE_OPTIONS='--use-system-ca'   # Node 26 + cadeia ICP-Brasil do Windows
$env:DFE_AMBIENTE='producao'
npx tsx scripts/verify-dfe-flow.ts
```

Para o modo sem rede:

```powershell
$env:DFE_SIMULADO='1'
npx tsx scripts/verify-dfe-flow.ts
```

O script salva o resumo em `docs/evidencias/dfe/` e nunca imprime senha, PFX, chave completa
ou XML.

## 5. Evidência pós-correção (cursor/log/direção) e critérios de aceite

Arquivo: `criterios-aceite-pos-correcao.md`

- Além dos campos legados acima, o script agora emite `empresas[0]` (instantâneo
  após a 1ª coleta): cursor por `(cnpj, ambiente)` com `pendente`, último log de
  coleta v36 (`cStat`, `origem`, `qtdEntradas`, `qtdSaidas`, `qtdQuarentena`),
  documentos locais por direção/modelo/status, `porSchema: "nao-persistido"`
  (schema XSD não é persistido em `dfe_documents`), quarentena aberta por
  `reasonCode`, amostras mascaradas de entrada/saída e as equações de checagem
  (`recebidos` × soma das direções locais; `pendente>0` destacado com alerta).
- Critérios de aceite, protocolo de prova antes/depois em empresa mista real,
  checklist QA-03/05/07/10 e a definição GO / GO COM RESSALVAS / NO-GO estão em
  `criterios-aceite-pos-correcao.md`. Recomendação atual: **NO-GO para produção
  real até executar o protocolo** (nesta fase o script foi validado só em
  sintaxe/transform, sem consulta à SEFAZ).
