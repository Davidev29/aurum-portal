# Avaliação crítica — Módulo NFS-e (emissão, homologação e Entradas)

> **Documento histórico.** Registra o estado em 6 de dezembro de 2026. A emissão de NFS-e foi
> descontinuada pelo [ADR 0019](adr/0019-nfse-somente-coleta.md); o módulo hoje faz somente
> coleta. Consulte [Módulo NFS-e](../knowledge/nfse.md) para o presente.

**Data:** 06/12/2026
**Escopo:** emissão de NFS-e, gate de homologação, coleta de notas tomadas (Entradas) e pré-requisitos de habilitação.
**Método:** leitura do código em execução, correlação com os relatórios anteriores (`relatorio-causas-raiz-nfse-2026-12-05.md`, `relatorio-triagem-agentica-nfse-2026-12-05.md`), execução de typecheck/lint/suite completa e testes de regressão escritos para cada causa.

---

## 1. Veredito

Três defeitos de código impediam o fluxo, independentemente de rede ou certificado:

1. **Habilitação da empresa bloqueada por regex com barra duplicada** — a empresa com cMun e UF corretos era tratada como "campos não preenchidos" no cadastro e no IPC.
2. **Gate de homologação impossível de fechar** — "Atualizar checks" rebaixava evidência manual aprovada; `get` e `evaluate` divergiam sobre WARN; badge do emissor dizia `SIMULADO` fixo e `nfse:status` podia anunciar "produção real" com transporte desligado.
3. **Coleta de Entradas apontava para endpoint inexistente** (`/SefinNacional/tomadas`) e, com transporte simulado, devolvia zero notas sem dizer claramente que nada foi consultado.

Todos os três foram corrigidos. O que **ainda depende de ação externa** (certificado A1 real, mTLS habilitado e evidências oficiais de Produção Restrita) está listado na seção 5 — nenhuma correção de código pode substituir isso sem risco fiscal.

---

## 2. Causas raiz e correções

### 2.1 "Os campos não estão preenchidos" — regex `/\\D/` e `/^\\d{7}$/`

**Onde estava:** `electron/main/nfse/handlers.ts` (`nfse:clientsEnabled`) e `src/components/clients/client-form.tsx` (portão local do switch "Emissor nacional habilitado"). Introduzido em `9baf8ef`.

**Por que acontecia:** no código-fonte havia `replace(/\\D/g, '')` e `/^\\d{7}$/`. Como regex literal, `\\D` significa "barra invertida seguida de D", e `\\d` significa "barra invertida seguida de d" — nunca casa com dígitos. Consequência: `2304400` virava `2304400` (nada removido) e a validação falhava; a tela desabilitava o switch e exibia "Dados fiscais do prestador incompletos", e o IPC devolvia "preencha o código do município (IBGE) e a UF".

**Correção:** regra única em `shared/nfse-emissao.ts`:

```ts
export function normalizarCMun(v) { return String(v ?? '').replace(/\D/g, '') }
export function isPrestadorFiscalCompleto(cMun, uf) { ... }
```

Handles, cadastro e emissão (`emission-service.ts`) passaram a usar o mesmo helper, eliminando divergência futura.

**Regressão coberta:** `tests/unit/nfse-gate-e-coletas.test.ts` — habilita cliente com cMun preenchido e certificado válido; valida `0000000`/vazio rejeitados.

### 2.2 "Não está homologado" — gate que nunca fechava e selo enganoso

**Onde estava:** `electron/main/nfse/handlers.ts` (`nfse:homologacao:get/evaluate/setEvidence`), `src/components/nfse/fse-emitter-shell.tsx`, `nfse:status` e `nfse:diagnostico:get`.

**Achados:**
- `evaluate` reescrevia **todos** os itens a cada clicar em "Atualizar checks". Itens marcados manualmente como `pass` (por exemplo `contrato_swagger_congelado`) voltavam para `pendente`, e `emissao_pr_r1` voltava para `warn`. O gate nunca ficava pronto.
- `get` considerava `warn` como **não bloqueante**, enquanto `evaluate` considerava — telas diferentes, verdades diferentes.
- `setEvidence` aceitava `pass` sem nenhuma evidência, contrariando o texto da própria tela ("Sem evidência, item não conta como pronto").
- O badge lateral era literalmente fixo em `Homologação · SIMULADO`, mesmo com transporte real/produção ligados.
- `nfse:status` calculava `simulado = !realTransportEnabled && ambienteDefault !== 'producao'`: com produção ligada e transporte desligado, reportava `simulado:false` enquanto a emissão era fail-closed.

**Correções:**
- `evaluate` preserva qualquer linha com evidência manual (`updated_by`, `evidence_ref`, `checked_at` ou `responsible`) e só recomputa itens automáticos.
- `get` e `evaluate` usam a mesma regra: `pendente`, `warn` e `fail` bloqueiam; `ready` exige todos `pass`.
- `setEvidence` exige referência/observação para marcar `pass`.
- `tomadas_nsu` passa a ter checagem automática: há notas `origem='api'` no acervo de Entradas → `pass`.
- Badge do emissor derivado de `nfse:status` (`Produção · REAL`, `Produção · SEM TRANSPORTE`, `Homologação · REAL`, `Homologação · SIMULADO`).
- `nfse:status`/`diagnóstico`: contrato de `simulado` preservado (em produção sem transporte é `fail-closed`, não simulado) e novo campo `producaoBloqueada` para o selo não anunciar "produção real".

**Regressão coberta:** `tests/unit/nfse-gate-e-coletas.test.ts` — evidência manual sobrevive ao evaluate; WARN bloqueia; PASS sem evidência é rejeitado.

### 2.3 Entradas não coletam — endpoint não confirmado

**Onde estava:** `electron/main/nfse/infrastructure/sefin-adapter.ts` (`consultarTomadas`), `electron/main/nfse/application/tomadas-service.ts`, `src/app/nfse/painel/page.tsx`.

**Achados:** o adapter consultava `GET /SefinNacional/tomadas?tomador=...`. Esse caminho não existe na documentação pública (ver `docs/estudos/nfse/04-apis-prod-restrita-producao.md`: gap P0). O contrato oficial de distribuição é o ADN Contribuintes, `GET /contribuintes/DFe/{NSU}?cnpjConsulta=...&lote=true`, com `LoteDFe[].ArquivoXml` em GZip+Base64. Além disso, com transporte simulado a busca devolvia `0` e a interface exibia "Busca concluída em modo simulado: 0 encontrada(s)" — o operador não sabia que **nenhuma consulta ao governo tinha acontecido**.

**Correções:**
- `consultarTomadas` passa a usar a rota oficial do ADN, com ambiente `adn.nfse.gov.br` / `adn.producaorestrita.nfse.gov.br`, `cnpjConsulta`, paginação por NSU, tratamento de `SEM_DADOS`/`E2220|E2230|E2240` como "sem documentos" (não erro) e conversão do XML gzipado para o acervo.
- `buscarTomadas` percorre páginas até esgotar o lote ou atingir `limite`, deduplicando por chave como antes.
- Novo parâmetro `nsu` no IPC/painel ("NSU inicial"); aviso explícito quando o transporte está desligado.

**Regressão coberta:** `tests/unit/nfse-gate-e-coletas.test.ts` — URL do ADN, decode do XML gzipado e paginação por NSU.

### 2.3.1 Flags "tudo ON", mas a coleta continuava simulada

Após o primeiro ciclo, o usuário mostrou as telas: módulo, transporte real e produção **ON**, certificado válido, badge "Produção · REAL", diagnóstico sem bloqueios — e ainda assim a busca de Entradas avisava que nada foi consultado. Causas:

- `buscarTomadas` passava `certificateId: input.certificateId ?? null`. A emissão resolve o certificado sozinha; a coleta **não**. Sem `certificateId`, `resolveRealTransportFetch` devolve `undefined` e o gateway opera simulado, mesmo com a flag ligada.
- A coleta fixava `ambiente = 'homologacao'`; com produção habilitada, consultava o ADN de Production Restrita errado.
- `nfse:diagnostico:get` calculava `hasPfx` com `pfxPath/pfxEncrypted` (colunas que não existem) → sempre `false`, escondendo a falta de material PFX.
- `nfse:diagnostico:testConnection` usava `gw.isSimulated?.()` (método inexistente) e caía no fallback da flag: com a flag ON e sem PFX, reportava "conectividade verificada" apesar de simulado.

**Correção:** resolução automática do certificado válido com PFX (com erro claro quando a flag está ligada e não há PFX), ambiente padrão derivado das flags, `hasRealTransportMaterial()` no diagnóstico/teste de conexão, novo bloqueio `CERT_PFX_MISSING` e campos `transport.prontoParaMtls`/`materialDisponivel` exibidos na tela. O resultado da busca agora informa certificado e ambiente usados.

**Regressão coberta:** 4 testes novos (resolução automática, falha sem PFX, bloqueio no diagnóstico, ambiente produção).

### 2.3.2 Reimportar o PFX dizia "duplicado" e nunca corrigia o material

Ao tentar importar novamente o mesmo `.pfx`, o assistente reportava **"Duplicado — Certificado já importado; vínculo ao cliente atualizado"**, enquanto a coleta continuava acusando ausência de PFX. Motivo: `findCertificateByThumbprint` encontrava o registro (provavelmente criado antes como certificado do Windows, sem `pfxEnc`), `saveParsed` devolvia `status: 'duplicate'` e **nunca** gravava o material cifrado; `createPfxCertificate` também apenas lançava `CONFLICT`.

**Correção:** nova função `upgradePfxCertificate` promove o registro existente para `source = 'pfx'`, grava `pfxEnc`/`pfxPasswordEnc` no cofre com o **mesmo id**, preserva vínculos/herança e audita `certificate.material_upgraded`. O assistente agora reporta **"Material PFX atualizado no cofre para o certificado já cadastrado"** com status de sucesso, em vez de duplicado.

**Regressão coberta:** 2 testes (promoção do certificado Windows e reimportação pelo mesmo thumbprint sem `CONFLICT`).

### 2.3.4 PDF do sistema: padrão nacional gerado localmente (NT 008)

A API oficial de geração do DANFSe (`adn.nfse.gov.br/danfse/{chave}`) foi **suspensa em 01/07/2026** (NT 008/2026): o DANFSe passa a ser responsabilidade do emissor. O renderer anterior produzia um PDF "em branco" com poucas informações; a visualização no sistema mostrava isso.

**Correção:** `renderDanfsePdf` foi reescrito para gerar o **DANFSe no layout padrão nacional** (A4, cabeçalho, chave de acesso, QR Code de consulta pública, emitente/tomador, serviço, valores, IBS/CBS, protocolo/situação e carimbo de homologação), extraído do XML autorizado. O PDF oficial do ADN continua sendo tentado quando disponível; na indisponibilidade (esperada), o documento local é o padrão.

### 2.3.3 ADN devolve entradas E saídas — era preciso classificar

A distribuição do ADN entrega **todos** os documentos em que o contribuinte aparece como emitente, tomador ou intermediário. O sistema guardava tudo como "tomada/entrada" e arquivava tudo em `Entradas`. Além disso, quando o lote vinha só com XML, o PDF era o **DANFSe auxiliar gerado localmente**, não o DANFSe padrão nacional do ADN.

**Correção:**
- Novo domínio `direcao-policy.ts`: compara os documentos de `<prest>`/`<toma>` do XML com o documento do cliente; só afirma `entrada`/`saida` com evidência, senão `indefinida` (nunca inventa).
- Migração v30 adiciona `direcao` e `pdf_origem` a `nfse_collected_notes` e reclassifica o acervo anterior pelo `emitente_documento`.
- Arquivamento usa `Entradas` ou `Saidas` conforme a direção;não apenas para notas novas, mas **realoca** registros antigos que estavam no segmento errado ao reprocessar o NSU.
- PDF: passa a buscar o **DANFSe oficial** do ADN (`obterDocumento(chave,'pdf')`); o auxiliar local só entra se o oficial falhar, e fica marcado como `auxiliar`.
- Tela de coletas: filtros **Todas / Entradas / Saídas**, coluna "Direção" com badge, contadores separados e botão **Visualizar** (PDF via iframe ou XML em texto) usando `files:explorer:read` auditado.

**Regressão coberta:** 5 testes (classificação entrada/saída/indefinida, arquivamento em pastas distintas com DANFSe oficial, realocação de registro antigo).

**Verificação em navegador:** badges de entrada/saída, filtro por direção e diálogo de prévia funcionando sem `pageerror`.

### 2.4 A configuração de transporte real existia, mas estava inalcançável

Após a entrega, o usuário relatou que não encontrava a opção de habilitar o transporte real. Confirmado: a tela `src/app/nfse/integracao/page.tsx` tem o switch "Transporte real mTLS", mas:

- `src/components/nfse/fse-emitter-shell.tsx` **não** listava `integracao`, `homologacao`, `diagnostico` nem `param-municipal` na barra lateral;
- `src/app/nfse/layout.tsx` reconhecia esses `view`s, mas no `else` final renderizava o **painel** em vez da página correspondente. Mesmo abrindo a URL direta, aparecia a tela errada. A única forma de chegar lá era um campo escondido dentro de "Configurações NFS-e → Integração".

**Correção:** os quatro views passaram a ter item na barra lateral (sob "Configurações") e o layout renderiza a página correta para cada um. Além disso, o cartão superior da sidebar exibe o atalho **"Configurar transporte real"** sempre que o transporte estiver simulado ou a produção bloqueada — o caminho fica visível sem precisar rolar a navegação.

**Verificação em navegador:** com o renderer Next e o stub do spec visual, a página `/nfse/integracao?...&view=integracao` exibe "Integração e governança" e o switch, e o atalho do cartão leva a ela sem `pageerror`.

### 2.5 Correções de usabilidade na emissão (erros "campos não preenchidos")

- `local da prestação` agora é pré-preenchido com o cMun cadastrado (quando o operador não informou), em vez de travar a emissão com mensagem genérica.
- `idempotencyKey` passa a ser estável por intenção (`useRef`) e renovada só após emissão bem-sucedida/reprocessamento — antes cada clique gerava uma chave nova, abrindo porta a duplicidade.
- Prévia passa a validar CST/cClassTrib/cIndOp, alíquota ISS e local de prestação com mensagens específicas.
- Erro de `emitir` lista exatamente quais campos faltam, sem citar "certificado" (que não é campo do formulário).

---

## 3. Verificação

| Verificação | Resultado |
|---|---|
| `npm run typecheck` (renderer + main) | OK, 0 erros |
| `npm run lint` | 0 erros (55 avisos preexistentes de `any`/hooks) |
| `npm test` | **114 arquivos / 1169 testes passando** (antes: 113/1157) |
| Testes novos `nfse-gate-e-coletas.test.ts` | 12/12 |
| `npm run build` após as correções | OK (Next 27/27 páginas + tsup) |
| Golden XSD (9 cenários) | continua verde |
| Navegador (Playwright, stub visual) | atalho e switch de transporte visíveis, sem `pageerror` |

---

## 4. Arquivos alterados

- `shared/nfse-emissao.ts` — helper compartilhado de pré-requisito fiscal.
- `electron/main/nfse/handlers.ts` — habilitação, homologação, status/diagnóstico, `coletas.buscar`.
- `electron/main/nfse/application/emission-service.ts` — usa o helper comum.
- `electron/main/db/repositories/certificates.ts` — `upgradePfxCertificate` (promove certificado duplicado com PFX).
- `electron/main/certificates/service.ts` — reimportação atualiza material em vez de reportar duplicado.
- `electron/main/nfse/infrastructure/sefin-adapter.ts` — ADN Contribuintes/NSU.
- `electron/main/nfse/application/tomadas-service.ts` — paginação NSU.
- `src/components/clients/client-form.tsx` — gate do cadastro usa o helper.
- `src/components/nfse/fse-emitter-shell.tsx` — badge dinâmico, atalho de transporte e itens de navegação.
- `src/app/nfse/layout.tsx` — renderiza páginas de diagnóstico/homologação/integração/parâmetros (antes caía no painel).
- `src/app/nfse/painel/page.tsx` — NSU inicial e aviso de transporte.
- `src/app/nfse/emitir/page.tsx` — locPrestacao, idempotência e mensagens.
- `src/lib/nfse-queries.ts` — tipo do `coletas.buscar` aceita `nsu`.
- `tests/unit/nfse-gate-e-coletas.test.ts` — regressões.

---

## 5. O que ainda é necessário para homologação (fora do código)

Estes pontos **não** foram "resolvidos" porque dependem de certificado/credenciais e evidência oficial; tentar simulá-los criaria prova fiscal falsa:

1. **Certificado A1 real** importado com senha, vinculado à empresa e dentro do prazo de validade.
2. **Transporte real (`nfseRealTransportEnabled`)** habilitado nas configurações; a flag sozinha não basta — é preciso o PFX do certificado aberto no cofre. Sem material, o gateway segue simulado/fail-closed e agora o diagnóstico mostra o bloqueio `CERT_PFX_MISSING`.
3. **Emissão de R$ 1,00 em Produção Restrita** com protocolo/chave devolvidos pelo SEFIN e registrada como evidência (`emissao_pr_r1`).
4. **Swagger/XSD oficiais congelados** por ambiente (URL, data, SHA-256) — item `contrato_swagger_congelado`.
5. **DANFSe oficial** via API/URL pública (hoje o PDF é auxiliar gerado localmente).
6. **Cancelamento/substituição em PR** com evento aceito.
7. **Pasta de arquivos (`filesRoot`)** configurada: sem ela o XML/PDF fica apenas no banco, sem prova física no acervo.
8. O endpoint ADN foi implementado conforme o manual v1.1 (03/11/2026) e Swagger público; a última confirmação com certificado real em PR ainda é necessária antes do piloto.

**Critério de pronto inalterado:** nota emitida pela tela em ambiente real, com chave devolvida pelo governo, sem marca de simulação, XSD conferido, arquivo guardado e situação atualizada na consulta.


---

## 7. Histórico de commits (NFS-e)

| Commit | Descrição |
|---|---|
| `64a5f78` | fix: avaliação completa — habilitação, homologação, coleta ADN, direção, PFX e UI |
| `a0d2d02` | docs: relatório de avaliação e acertos recentes |
| `3427a60` | fix: DANFSe no layout padrão nacional (NT 008) gerado localmente |
| `b8ab571` | fix: regenerar PDF (NT 008) sob demanda na visualização |
| `bd96356` | fix: DANFSe v2.0 idêntico ao portal (NT 008) via renderer vendored + PDF oficial preservado na visualização |

## 8. DANFSe v2.0 — padrão nacional (NT 008/2026)

A API oficial de geração do DANFSe (`adn.nfse.gov.br/danfse/{chave}`) foi suspensa em 01/07/2026 (NT 008/2026); a partir dessa data o DANFSe passa a ser responsabilidade do emissor. O sistema agora gera localmente o documento no **layout padrão nacional**, idêntico ao do portal:

- **Renderer vendored**: `electron/main/nfse/infrastructure/danfse-nacional/` (implementação de referência `ebnack/NFSe-danfse-nacional-node`, MIT, conferida contra PDFs baixados do portal — "idêntico, palavra por palavra"). Inclui cabeçalho com logomarca oficial (embutida em base64), chave de acesso (50 posições), QR Code de consulta pública, blocos de grade (emitente, tomador, destinatário, intermediário, ISSQN, tributação federal, IBS/CBS, valor total), serviço prestado, informações complementares, total dos tributos, canhoto e marca d'água para notas canceladas/substituídas/homologação.
- **Emissão**: após `emitirDps`, o XML oficial da NFS-e (`nfseXmlGZipB64` devolvido pelo portal) é decodificado e arquivado, e o PDF é gerado a partir dele.
- **Coleta (Entradas)**: tenta o PDF oficial do ADN (`obterDocumento`); na indisponibilidade (esperada hoje) cai no renderer local. `pdfOrigem` distingue `oficial` (portal) de `auxiliar` (local).
- **Visualização**: PDFs oficiais são exibidos como estão; PDFs auxiliares antigos ("em branco") são regenerados com o renderer atual via `nfse:coletas:regenerarPdf`.
- **Testes**: `tests/unit/nfse-emissao-integridade.test.ts` e `tests/unit/nfse-gate-e-coletas.test.ts` (114 arquivos / 1174 testes passando); typecheck e lint limpos; build OK.
