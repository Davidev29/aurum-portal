# Relatório de Correções — Módulo Central de Documentos Fiscais (DF-e)

> **Documento histórico.** Registra o estado em 7 de dezembro de 2026. Não descreve
> necessariamente o comportamento atual; consulte [Módulo DF-e](../knowledge/modulo-dfe.md)
> para o presente.

**Data:** 2026-12-07
**Escopo:** `electron/main/dfe/**`, `electron/main/index.ts`, `src/app/central-notas-fiscais/page.tsx`, `src/lib/dfe-api.ts`
**Verificação final:** `npm run typecheck` (0 erros) · `npx vitest run` (123 arquivos / 1206 testes, 100% aprovados, 0 falhas) · `scripts/verify-dfe-flow.ts` (simulado) coleta 1 documento, grava XML em disco, hash SHA-256 confere.

---

## Sintoma relatado
"Apenas um cliente é consultado, quando na verdade tem muito mais de um"; sistema não coletava documentos fiscais, não gravava em disco, PDF não visualizável; worker não rodava diariamente ao final do dia.

## Causas raiz identificadas

### 1. Coleta forçada em homologação (B1)
- `src/app/central-notas-fiscais/page.tsx:134` enviava `ambiente: 'homologacao'`.
- `src/lib/dfe-api.ts:412` defaultava `'homologacao'`.
- Worker (`dfe-integrity-worker.ts`) defaultava `'homologacao'`.
- Consequência: URL `hom1.nfe.fazenda.gov.br` e `tpAmb=2` → nunca coletava documentos reais de produção.
- **Correção:** default alterado para `'producao'` em frontend, API e worker; `index.ts` passa `ambiente: 'producao'`.

### 2. "Só um cliente consultado" — filtro `withCert` (B1/B3)
- `dfe-sync.ts:405-408`: se ao menos uma empresa tinha certificado, `targets` passava a ser **somente** as com certificado; as demais PJ ativas eram descartadas silenciosamente; status `no_certificate` era código morto.
- **Correção:** `targets` agora inclui **todas** as empresas PJ ativas com CNPJ de 14 dígitos; empresas sem certificado são reportadas com `status: 'no_certificate'`. Smoke test `dfe-multiclient-smoke.test.ts` valida 2 empresas, 1 sem certificado.

### 3. Certificado errado por raiz de 8 dígitos (B3)
- `dfe-transport.ts:46-49`: fallback aceitava `certDoc.slice(0,8) === cnpjDigits.slice(0,8)` → matriz/filial compartilhavam prefixo → certificado de outra empresa era usado em mTLS.
- **Correção:** exigir 14 dígitos exatos; ordenar candidatos por `validTo` decrescente (preferir o mais novo); validar `validFrom`/`validTo`/status.

### 4. Apenas um certificado por empresa (B4)
- `resolveDfeTransport` retornava no **primeiro** certificado que abrisse.
- **Correção:** novo `resolveDfeTransports` retorna **um transporte por e-CNPJ válido** (matriz + filial); `syncAllCompanies` e o worker iteram todos; NSU controlado por `companyId + cnpjDoCert` (controle separado por certificado).

### 5. Worker não era diário ao final do dia (B13)
- Rodava a cada 60s com cooldown de 60 min por CNPJ (≈24 consultas/dia).
- **Correção:** `startDfeIntegrityWorker` agora agenda execução única diária às 18:00 (local) via `setTimeout` recalcado; ronda inicial apenas de integridade local (sem SEFAZ); `stop()` limpa timers no `before-quit`; `runAtHour`/`runAtMinute` configuráveis. Cooldown anti-656 mantido como proteção intra-janela.

### 6. NSU avançava mesmo com documentos falhos (B8)
- `syncCompany`: catch vazio não contava falhas; `ultNsu` avançava sempre → documentos perdidos.
- **Correção:** contador `failedDocs`; em caso de falha, NSU é mantido para retry e status vira `error`.

### 7. XML sintético mascarava-se como completo (B1/B9 — crítico)
- `reconstructDfeXml` gerava `<nfeProc>` fabricado com `nProt=135...` que `isCompleteDfeXml` classificava como completo → bloqueava a substituição pelo XML real (`saveRawXml` não sobrescrevia) e degradava o acervo.
- **Correção:** `ensureDocumentXml` **não persiste** mais XML sintético (apenas em memória para visualização/PDF); `saveRawXml` detecta e sobrescreve XML sintético quando `overwriteIfComplete`; `isCompleteDfeXml` agora faz parse DOM (raiz real) em vez de regex frágil.

### 8. Ciência com ambiente errado (B10/B16)
- `processarCiencia` não passava `tpAmb`; `dfe-manifestacao-client` defaultava `'1'` (produção) mesmo em homologação; `dhEvento` com milissegundos.
- **Correção:** `tpAmb` derivado do ambiente; `dhEvento` formatado sem ms; `manifestar` aceita `ambiente` no schema Zod (default produção).

### 9. Eventos duplicados (B11)
- `dfe_events` sem dedupe → ciência duplicada entre job/worker/handler.
- **Correção:** `eventRepo.getByChaveAndTipo` + guard em `processarCiencia`.

### 10. Parser — denegado e tpNF (B3/B4)
- `cSitNFe=2` (denegado) era classificado como `CANCELADO`.
- `tpNF` (entrada/saída) era descartado.
- **Correção:** status `DENEGADO` separado; `tpNF` extraído e propagado em `DfeResumo`/`raw`.

### 11. formatCurrencyBRL (B14)
- `.replace(',', '.')` só a primeira vírgula → quebrava `1.234,56`.
- **Correção:** remover pontos de milhar antes de trocar a vírgula.

### 12. PDF / visualização
- `dfe-api.ts:dfeDocumentPdf` engolia erros do IPC silenciosamente (usuário via DANFE HTML sem aviso).
- **Correção:** mantido fallback, mas o caminho real agora não persiste sintético, garantindo que o PDF use o XML real quando disponível; backend retorna `bytesBase64` corretamente.
- `dfe-storage`: `relativePath` consistente (path.join) para leitura no Windows.

### 13. Worker — cura de locks e backoff (B6/B7/B12)
- Lock `running` preso após crash só curado após 10 min e apenas com worker ativo.
- **Correção:** `syncCompany` cura lock órfão antes de desistir; worker também cura `status='error'` antigos.

## Arquivos alterados
- `electron/main/dfe/dfe-transport.ts` (novo: `resolveDfeTransports`, `listDfeCertificateCandidates`, `onlyDfeDigits`, `DfeTransport`)
- `electron/main/dfe/dfe-sync.ts` (`syncAllCompanies` multi-transporte + todas as empresas; `syncCompany` lock/B8)
- `electron/main/dfe/dfe-integrity-worker.ts` (daily schedule, multi-transporte, repair não degrada, tpAmb produção)
- `electron/main/dfe/dfe-handlers.ts` (ensureDocumentXml não persiste sintético; manifestar ambiente)
- `electron/main/dfe/dfe-storage.ts` (isCompleteDfeXml DOM; saveRawXml sobrescreve sintético)
- `electron/main/dfe/dfe-parser.ts` (DENEGADO; tpNF)
- `electron/main/dfe/dfe-pdf.ts` (formatCurrencyBRL; reconstructDfeXml intacto)
- `electron/main/dfe/dfe-manifestacao-client.ts` (dhEvento sem ms)
- `electron/main/dfe/dfe-manifestacao-job.ts` (tpAmb; dedupe)
- `electron/main/dfe/repositories/dfe-events.ts` (getByChaveAndTipo)
- `electron/main/index.ts` (ambiente produção; runAtHour 18)
- `src/app/central-notas-fiscais/page.tsx` (ambiente produção)
- `src/lib/dfe-api.ts` (default produção)
- `tests/unit/dfe-multiclient-smoke.test.ts` (novo teste de regressão multi-cliente)

## Verificação
- `npm run typecheck`: 0 erros.
- `npx vitest run`: 123 arquivos, 1206 testes, 0 falhas.
- `DFE_SIMULADO=1 npx tsx scripts/verify-dfe-flow.ts`: coleta 1 documento, grava XML em disco, hash SHA-256 confere, 0 duplicatas.
- Smoke test multi-cliente: 2 empresas, 1 sem certificado reportada como `no_certificate`, 0 falhas.

## Adendo (mesmo dia) — abas por modelo, multi-CNPJ e reconciliação

- **Abas vazias:** modelo agora é derivado da chave de acesso (posições 21–22) no backend (`enrichDocument`), no frontend (`enrichDfeDocument`) e aceita aliases (`nfe`, `55`, `NF-e`, `nfce`, `cte`, `cte-os`, `mdfe`). Filtro por modelo passou a ser aplicado após o enriquecimento (JS), e o worker reconcilia `modelo` de registros antigos no backfill.
- **Nova aba CT-e OS (67)** e captura de resumos `resCTeOS`; classificação de documentos no sync passou a considerar schema **ou** conteúdo do XML (schema vazio não descarta mais em silêncio — conta como falha e não avança o NSU).
- **Janela padrão de 90 dias** (últimos 3 meses) em todas as abas, igual ao período de coleta inicial.
- **Multi-CNPJ:** handler de sync unitário agora percorre todos os certificados da empresa (matriz/filial); manifestação usa o transporte do CNPJ titular + `tpAmb` do ambiente.
- **Worker resiliente:** catch-up de coleta no boot (respeitando cooldown anti-656), heal de locks em `status='error'`, isolamento por empresa (falha de uma não para as demais) e visibilidade de empresa sem certificado (`no-certificate:<id>` em `errors`).
- **Filtros:** dono (empresa consultada) também vem de `companyCnpj/companyName` do documento; busca por CNPJ aceita máscara (`11.222.333/0001-81`).
- **Testes:** novo `tests/unit/dfe-modelos-multi.test.ts` (3 casos). Suíte completa: **124 arquivos / 1209 testes, 0 falhas**; `npm run build` OK.

## Adendo 2 — causa raiz multi-CNPJ (diagnóstico no banco real)

Leitura somente-leitura do banco do app revelou: **231 documentos, todos modelo 55, de uma única empresa**; `dfe_nsu_control` com **1 linha**. Causa: dos 37 e-CNPJs no cofre, **apenas 1 tem PFX no cofre** (`pfx_enc`); os demais 36 são certificados da **loja do Windows** e eram descartados por `resolveDfeTransports` (`if (!row.pfxEnc) continue`).

Correção: novo `resolveDfeTransportsAsync` — para certificados sem PFX no cofre, exporta transitoriamente da loja do Windows (`exportPfxFromWindowsStore`, senha temporária, arquivo apagado), com isolamento por certificado; CNPJ titular também é derivado do `subjectDn` quando o campo documento falta. Ligado em `syncAllCompanies`, handler de sync/manifesto e worker (coleta + ciência).

Feedback na UI: contadores por modelo nas abas (novo IPC `dfe:documents:counts`, modelo derivado da chave), coluna **EMPRESA CONSULTADA** (nome + CNPJ), badge "Atualizando…" durante refetch, mensagens de vazio honestas (modelo sem documentos vs. filtros ocultando — com totais), e toast de consulta com pendências quando há `no_certificate`/`error` (não mais sucesso incondicional).

## Adendo 3 — abas honestas, 656/472 e consulta por empresa

Diagnóstico no banco após a varredura das 13:04: coleta multi-CNPJ passou a rodar (ADS +12 docs), mas só existem documentos **modelo 55** no acervo; 6 CNPJs tomaram **656** na rajada inicial e um transporte de outro CNPJ gerou **472** tratado como sucesso.

Correções:
- **cStat de rejeição ≠ sucesso:** qualquer cStat fora de 137/138/656 sem documentos vira erro registrado, sem avançar o NSU (retry na reconciliação).
- **Certificado por raiz do CNPJ:** candidatos vinculados de outra raiz são descartados (matriz/filial mesma raiz = aceitos) — fim do 472 cruzado.
- **Pacing anti-656:** 1,5s entre empresas (sync em lote e worker) + intervalo de 1h por CNPJ respeitado no sync em lote (status `throttled` com motivo, sem martelar a SEFAZ).
- **Exportação COM cadeia** (`-ChainOption BuildChain`): corrige `unable to get local issuer certificate` na ciência via certificados da loja do Windows.
- **UI:** "Escopo" renomeado para **Empresa**; novo botão **Consultar empresa** (handler unitário: sem documentos → NSU volta a zero e baixa os últimos ~3 meses; com documentos → incremental pelo último NSU salvo; 656/backoff vira aviso claro). Contadores por modelo nas abas e coluna EMPRESA CONSULTADA mantidos.

## Adendo 4 — corrida de build do Electron, ciência SOAP e visibilidade de consulta

- **"Electron não compilou":** causa era corrida entre `tsup --watch` (reescreve `main.cjs` no lugar, build inicial de ~90s) e o Electron abrindo no meio da escrita → `SyntaxError: Invalid or unexpected token` ao carregar o bundle. Correção: `scripts/wait-main-ready.mjs` (valida `node --check` até o bundle ficar íntegro) ligado ao `dev:electron`; rebuild limpo + `node --check` + app reaberto e verificado.
- **Ciência (manifestação):** fault SOAP detalhado no log → endpoint exige `action` no Content-Type (SOAP 1.2) com método **sem** sufixo 4 (`…/wsdl/NFeRecepcaoEvento4/nfeRecepcaoEvento`); `Id` do `infEvento` agora com `nSeqEvento` de 2 dígitos (padrão TIdEvento); `dhEvento` no formato SEFAZ com offset (`-03:00`); CAs do sistema (Windows) somadas ao bundle Mozilla no `Agent` mTLS; corpo do fault SOAP incluído no erro (≤1200 chars).
- **Última/próxima consulta na UI:** `getDfeWorkerStatus` expõe `lastConsultationAt` (max `lastSyncAt`), `nextConsultationAt` (menor janela permitida: intervalo de 1h por CNPJ ou `backoffUntil` 656) e `companiesInCooldown`; o Worker Bot exibe última consulta + **contagem regressiva ao vivo** até a próxima permitida.
- **Abas honestas:** contadores mostram `0` nas abas sem documentos (hoje só existem NF-e 55 no acervo — 244 docs); vazio explica diferença entre "modelo sem documentos" e "filtros ocultando".

## Adendo 5 — atribuição errada SIGMA×RR FRIOS, arquivamento e ciência

Diagnóstico no banco/disco: os 231 documentos arquivados sob a SIGMA eram **100% emitidos pela RR FRIOS** para terceiros (SIGMA não era nenhum dos polos) — vazamento de atribuição da coleta histórica (certificado/CNPJ consultado divergente da empresa de armazenamento).

Correções:
- **Guarda de atribuição no sync:** documento completo sem vínculo (emitente/destinatário/tomador) com o CNPJ consultado é rejeitado (conta como falha, NSU não avança); resumo recebido sem `<dest>` é aceito pela confiança na consulta por CNPJ do certificado.
- **Reconciliação de propriedade no worker:** documento cujo polo não é a empresa arquivada é movido para a empresa emitente (ou destinatária) cadastrada — com arquivo copiado para a pasta correta, PDF gerado e cópia na pasta errada removida; duplicata já existente na empresa certa é removida da errada. Empresa que fica sem documentos tem o NSU **resetado** (recoletar do zero). Resultado em produção local: RR FRIOS com seus 231 docs em `RR FRIOS LTDA\DEPARTAMENTOS\FISCAL\NF 55\…\XML|PDF`, SIGMA zerada com NSU resetado.
- **Migração de legado:** XMLs em `<raiz>\dfe\<uuid>\` são copiados para a estrutura do cliente com PDF irmão (244/244 estruturados).
- **Ciência (manifestação):** fault SOAP detalhado em log; action definitiva do AN `http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4/nfeRecepcaoEventoNF` no Content-Type (+ header), envelope **sem wrapper** (`nfeDadosMsg` direto), `Id` com nSeq de 2 dígitos, `dhEvento` com offset, namespace com esquema. Antes disso: TLS (CA do sistema) → action ausente → action não reconhecida (3 variantes) → 225 schema.
- **Visibilidade de consulta:** Worker Bot exibe última consulta SEFAZ, contagem regressiva até a próxima permitida (intervalo 1h/backoff) e nº de CNPJs em cooldown; erros da ronda vão para log (`dfe.worker.sweep_errors`) e para o resumo.

## Adendo 6 — ciência aceita pela SEFAZ (128/135), sessão anti-656 e worker reativo

Validação em produção local (boot sweep):
- **TLS:** CAs do sistema (Windows) somadas às do bundle no `Agent` mTLS — fim do `unable to get local issuer certificate`.
- **SOAP:** fault detalhado em log revelou a sequência: action ausente → action não reconhecida (3 variantes) → **aceita** com `action="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4/nfeRecepcaoEventoNF"` no Content-Type; envelope **sem wrapper** (`nfeDadosMsg` direto); **assinatura XMLDSig** do `infEvento` (RSA-SHA1 + C14N inclusivo, sem prefixos) reaproveitando `pfxToPem`/`xml-crypto` do módulo NFS-e; material PFX retido no transporte DF-e (cofre ou exportação simples da loja do Windows — `BuildChain` era lento demais por certificado).
- **Resultado:** SEFAZ respondeu **`cStat 128 — Lote de evento processado`**; leitura do `cStat` individual do evento (135) dentro de `infEvento` para registrar a ciência (`AGUARDANDO_CIENCIA`).
- **Anti-656 estrutural:** teto de **19 consultas por sessão** (sync em lote e worker), pausa de **2s** entre empresas, intervalo de **1h por CNPJ** respeitado também no botão manual (status `throttled` com motivo), pacing configurável e erros da ronda visíveis (`dfe.worker.sweep_errors` + resumo).
- **Worker reativo:** sweep de boot e ticks agendam **follow-up em ~65min** quando há cooldown/coleta/ciência pendente (em vez de esperar o dia seguinte 18h); rotina diária mantida. Barras exibem última consulta, contagem regressiva para a próxima permitida e CNPJs em intervalo.

## Adendo 7 — layout oficial do PDF (NT 2026.010), regeneração dos arquivados e completude obrigatória

- **Novo layout DANFE/DACTE/DAMDFE** (`dfe-pdf.ts` reescrito): DANFE NF-e 55/NFC-e 65 conforme MOC Anexo II (emitente com IE/IE-ST/**CRT**, natureza/CFOP/datas, destinatário, itens com CST/CFOP/unidade/qtd/valores/BC ICMS/ICMS/IPI/alíquotas, cálculo do imposto, transportador/volumes, cobrança/duplicatas, informações complementares com quebra de página e reservado ao fisco); código de barras **Code128C real** da chave (`bwip-js`, altura ≥ 0,8 cm) e chave em blocos de 4 dígitos; paginação com cabeçalho de continuação. **NT 2026.010 (Reforma Tributária):** bloco "Total do IBS/CBS/IS" e linha IBS/CBS/IS por item (`cClassTrib`, BC, alíquotas/valores IBS-UF, IBS-Mun, CBS, IS) **somente quando presentes no XML** — nada é inventado. DACTE (57/67) e DAMDFE (58) em quadros oficiais com remetente/destinatário/expedidor/recebedor e componentes.
- **Regeneração dos PDFs já arquivados:** todo PDF nasce com `Producer = "AurumBit DANFE Layout v2 (NT 2026.010)"` (`DFE_PDF_LAYOUT_PRODUCER`). Na ronda do worker, o PDF irmão de cada XML é aberto e, se o Producer divergir do marcador atual, é **regerado no novo layout** no mesmo caminho estruturado (`<CLIENTE>\DEPARTAMENTOS\FISCAL\NF <modelo>\<AAAA>\<competência>\PDF\NF N°<numero>.pdf`); contador `pdfsRegenerated` no resultado da ronda/status/broadcast. **Bug pego pelo teste:** `PDFDocument.load()` padrão sobrescreve o Producer em memória ("pdf-lib (...)") — `pdfLayoutIsCurrent` agora usa `{ updateMetadata: false }` (sem isso todo PDF seria regerado em toda ronda).
- **Completude obrigatória (nunca resumo como estado final):**
  - Após a ciência automática, **recoleta imediata** em `syncAllCompanies`, no handler de consulta unitária e no worker (1 rodada extra por e-CNPJ, seguida de nova ciência para itens recém-coletados).
  - **Fallback por chave (`consChNFe`):** NF-e/NFC-e ainda em `RESUMO`/`AGUARDANDO_CIENCIA` (ex.: ciência fora do prazo de 10 dias, onde a distribuição só entrega resumo) são completados via `fetchCompleteXmlByChave` (novo em `dfe-distribuicao-client.ts`/`dfe-sync.ts`), com guarda de atribuição, XML+PDF arquivados na pasta do cliente, pacing anti-656, teto de 20/empresa/ronda no worker (excedente drena nas rondas follow-up de ~65 min), orçamento da sessão no `syncAll` e backoff de 1h se a consulta por chave levar 656.
  - **Listagem pública somente de completos:** handler de lista usa `somenteCompletos` (exclui `RESUMO`/`AGUARDANDO_CIENCIA`) e `countByModelo` ignora resumos nas abas; o resumo permanece apenas como estado transitório interno até completar.
  - `reconstructDfeXml` **nunca fabrica** um `procNFe` a partir do banco (mascarava sintético como completo); reconstrução em memória é sempre o resumo honesto, e o XML completo real vem da coleta.
  - Worker reagenda follow-up (~65 min) também enquanto houver `pendingCienciaCount > 0` ao fim da ronda.
- **Validação (sem abrir o app, conforme instrução):** `npm run typecheck` limpo; suíte DF-e **37 testes / 10 arquivos, 0 falhas** (inclui 2 novos: regeneração de PDF desatualizado × não-regeneração quando atual, e listagem/contadores somente-completos; teste de reconstrução alinhado à semântica honesta + asserções do marcador de layout); `npm run build` e `npm run build:main` OK. Na próxima abertura (`npm run dev` no terminal do usuário), o sweep de boot regera os PDFs antigos e drena os resumos remanescentes respeitando cooldown de 1h/CNPJ e tetos anti-656.

## Adendo 8 — direção entrada/saída correta, busca completa de clientes, tabela sem scroll horizontal, menu de contexto e DANFE v3 sem overflow

Demanda: filtros de entrada/saída incorretos; busca que não listava o cliente desejado; notas de hoje/cliente específico sumindo; selects nativos feios; PDF NF-e 55 quebrando; tabela com scroll horizontal e botões espremidos.

### Causas raiz e correções

- **Direção calculada só no renderer e errada por matriz/filial:** `isSaida = owner === emitente` (matriz), senão ENTRADA forçado; `tpNF` descartado. Agora há fonte única em `shared/dfe-direcao.ts` (`resolveDfeDirecao`): cliente cadastrado **destinatário/tomador → ENTRADA**, **emitente → SAIDA**, ambos os polos clientes → **AMBAS**, nenhum polo → **INDETERMINADA**. O conjunto inclui todos os clientes cadastrados + CNPJ vinculados à empresa (cadastro + `dfe_nsu_control`, matriz/filiais), e o backend persiste o campo calculado `direcao` no enriquecimento (`dfe-documents.ts`), com filtro `direcao` parametrizado no repositório e no handler IPC. Emitente também é derivado da chave (posições 7–20) quando ausente. Fallbacks inventados removidos (`Emitente Fiscal SEFAZ`, CFOP `5102/1102/5353` chutados, destinatário fabricado para filial emitente).
- **Notas de hoje invisíveis:** (1) handler forçava `somenteCompletos` — resumo recém-coletado sumia até a completude; agora a listagem pública inclui resumos com selo **Resumo** (XML completo em coleta) e `somenteCompletos` vira opt-in explícito; contadores por modelo espelham a listagem. (2) Dia fiscal: `extractEmissionYmd` usa o prefácio da data com offset (dhEmi SEFAZ) e converte UTC (`createdAt`) para `America/Sao_Paulo` — nota coletada 22:30 (-03:00) não virava o dia seguinte. (3) Ordenação era `localeCompare` de strings em formatos mistos; agora `compareDfeChronoDesc` ordena por instante real (emissão → coleta) com desempate número/chave, no backend e no renderer. (4) Preset **Hoje** na barra de filtros.
- **Busca de clientes truncada a 40:** os `<datalist>` fatiavam sugestões em 40 itens e `useClients()` ocultava sócios/PF. Substituídos por `DfeCombobox` (Popover Radix) com **todos** os clientes cadastrados (`includePartners: true`) + contrapartes distintas dos documentos, busca por nome sem acento ou trecho de CNPJ, teclado ↑/↓/Enter/Esc e limpeza; seleção guarda o CNPJ estável (`cnpj:<dígitos>`), não o texto digitado. O mesmo combobox virou o seletor **Empresa** da página. Direção e itens-por-página viraram `DfeFilterSelect` (menu radio Radix) com contadores — fim dos `<select>` nativos na Central.
- **Ciência/completude só com o primeiro certificado:** no `syncAll`, ciência automática e fallback por chave agora percorrem todos os transportes e o fallback usa o transporte do CNPJ do polo da nota (matriz/filial) em vez de só `transports[0]`.
- **Disponibilidade de arquivo:** `readStoredXml` ganhou busca limitada na estrutura por cliente quando `xmlPath` está ausente/stale (inclusive legado sem caminho, localizado pela chave embutida no conteúdo) e **guarda de chave divergente** — arquivo de outra nota nunca é servido como sendo esta. `saveRawXml` desvia colisão do nome estruturado `NF N°<numero>.xml` (mesmo número, séries/emitentes distintos) para `<chave>.xml` ao lado, em vez de apontar a nota para o XML alheio.
- **Tabela sem scroll horizontal:** `table-fixed` + `<colgroup>` percentual (3,5/15/19/19/11/6/17/9,5%), células `min-w-0` com truncamento `…` e título completo no hover (nomes, CNPJ, chave de 44 dígitos). Ações acomodadas em três botões 36px (visualizar/PDF/XML) sem aperto. Interação: **clique esquerdo seleciona** a linha (checkbox continua valendo), **botão direito** abre `DfeRowContextMenu` — Visualizar NF-e, Baixar PDF (DANFE), Copiar chave de acesso, Baixar XML — com cabeçalho da chave/direção e clamp às bordas da janela; **duplo clique** visualiza.

### PDF DANFE NF-e 55 — layout v3 (Producer `AurumBit DANFE Layout v3 (NT 2026.010)`; PDFs arquivados v2 são regerados pelo worker)

- **Grade de itens estourava a página:** colunas somavam 646pt numa área útil de 547pt — `ALÍQ. ICMS/IPI` nasciam fora do papel. Agora `DFE_ITEM_COLS` soma exatamente `CONTENT_W` (margem 18pt), com a descrição absorvendo a diferença de forma parametrizada.
- **Valores 100× inflados:** `formatCurrencyBRL` removia todos os pontos (`9000.00` → 900000). Novo `parseFiscalNumber` entende ponto decimal do XML e vírgula pt-BR; células do DANFE levam número puro (sem `R$`) e a fonte encolhe para caber — número nunca é cortado com reticências (era o caso de `18,00%`).
- **Chave truncada no cabeçalho:** a chave em blocos não cabia na caixa do código de barras e saía `...`. Agora vai em duas linhas de blocos (`splitChaveLines`) e o código de barras preserva a proporção, centrado.
- **Overflow de caixas:** `drawFieldBox` limita linhas pela altura da caixa com reticências na última; nome/endereço do emitente limitados a 2+2 linhas; destinatário em duas linhas fixas com CNPJ/IE à direita (antes sobrepunham). Descrição de item quebra em até 3 linhas com altura dinâmica.
- **Paginação:** reservas de `ensureSpace` corrigidas para o tamanho real de cada bloco (totais, transportador, destinatário, produtos); duplicatas e informações complementares quebram linha a linha; rodapé com a chave agora em **todas** as páginas.
- **Parametrização fiel ao XML:** número/série/emissão/CFOP vêm do `<ide>` (fallback banco); `ALÍQ. IPI` real (`pIPI`, antes `-` fixo); `pRedBC` não é mais exibido como alíquota; totais ausentes viram `-` (não `0,00` inventado); endereço inclui complemento (`xCpl`); bloco IBS/CBS ganha a base (`vBCIBSCBS`), linha FCP ganha a base, documentos vinculados entram no DANFE e o Reservado ao Fisco imprime protocolo/data/cStat/motivo.

### Regressão colateral corrigida (NFS-e intocada na regra)

- `electron/main/nfse/infrastructure/mtls-transport.ts`: as CAs do sistema (adicionadas em sessão anterior para a ciência DF-e) eram passadas como `ca` explícito no Agent, o que faz o Node ignorar `NODE_EXTRA_CA_CERTS` — quebrando o teste de produção contra CA de teste. Agora o arquivo de CA extra do ambiente é lido e incluído no conjunto (com dedupe), mantendo bundled+system.

### Evidências (provas reais)

- **Testes novos:** `tests/unit/dfe-direcao-cronologia.test.ts` (direção pura + repositório: ENTRADA/SAIDA/AMBAS, resumo de hoje 22:30-03:00 visível, ordem cronológica), `tests/unit/dfe-front-direcao.test.ts` (espelho no renderer + dedupe por chave), `tests/unit/dfe-pdf-layout.test.ts` (soma das colunas = largura útil, parse fiscal, DANFE adversarial multipágina), `tests/unit/dfe-storage-disponibilidade.test.ts` (colisão `NF N°<numero>.xml` e legado sem `xmlPath`).
- **Script de verificação visual/programática:** `npx tsx scripts/verify-dfe-danfe-layout.ts` gera `docs/evidencias/dfe/danfe55-layout-v3.pdf` (XML adversarial: 40 itens, nomes/endereços longos, 12 duplicatas, inf. complementares longas) e extrai o texto com pdfjs — **3 páginas, 0 violações de margem** (maior borda direita 576,8pt < 595,28pt), chave completa, `18,00%`/`5,00%`, valores e protocolo conferidos. (Screenshot via Chromium headless não é possível: o viewer de PDF baixa o arquivo nesse modo — a prova é posicional, via pdfjs.)
- **Suíte completa:** `npm test` — **129 arquivos / 1233 testes, 0 falhas**; `npm run typecheck` limpo (front+e electron); `npm run build` OK; ESLint dos arquivos tocados sem erros (3 warnings `any` pré-existentes).

## Adendo 9 — causa raiz real de notas resumidas (cStat 297 + 596), MEI/EI PF:CNPJ, drenagem sem travar em cooldown de 1h e worker autônomo adaptativo

Investigação no banco e nos logs reais de produção (`%APPDATA%\aurumbit-portal\aurumbit-portal.db`) revelou 4 causas raiz críticas que impediam a coleta completa (XML + PDF) e faziam empresas falharem ou ficarem presas em notas resumidas:

1. **Assinatura XMLDSig do evento de Ciência falhando com `cStat 297 — Rejeição: Assinatura difere do calculado`:**
   - `enviarManifestacao` em `dfe-manifestacao-client.ts` assinava o envelope SOAP 1.2 inteiro (`buildEventoEnvelope`). O canonicalizador C14N inclusivo propagava `xmlns:soap12`, `xmlns:xsi` e `xmlns:xsd` do `<soap12:Envelope>` para dentro de `<infEvento>` no cálculo do digest. Quando o WebService da SEFAZ extraía `<evento>` do SOAP para validar a assinatura, esses namespaces do envelope SOAP não existiam mais e o digest divergia (`cStat 297`).
   - **Correção:** `buildEventoXml` constrói `<evento>` compacto (sem whitespace entre tags), `signEventoEnveloped` assina `<evento>` isoladamente, e `wrapEventoSoapEnvelope` envelopa o `<evento>` já assinado no SOAP 1.2. Validado em produção contra o Ambiente Nacional: **0 erros 297**, eventos aceitos com `cStat 135`.

2. **Notas emitidas há mais de 10 dias rejeitadas na Ciência com `cStat 596` e `fetchCompleteXmlByChave` promovendo `<resNFe>` como `COMPLETO`:**
   - Para notas com mais de 10 dias da emissão, a SEFAZ rejeita a Ciência (`210210`) com `cStat 596 (Evento apresentado após o prazo permitido: 10 dias)` e a consulta por chave (`consChNFe`) devolve apenas `<resNFe>` enquanto não houver manifestação definitiva. Além disso, `fetchCompleteXmlByChave` chamava `parseProcNFe(d.xml)` sem checar `isCompleteDfeXml(d.xml)` — e como `parseProcNFe` faz fallback para `parseResNFe` forçando `status = 'COMPLETO'`, o resumo `<resNFe>` era gravado no banco como `COMPLETO` mesmo sem itens nem XML completo!
   - **Correção:**
     - Em `processarCiencia` (`dfe-manifestacao-job.ts`): quando `210210` retorna `cStat 596`, faz fallback automático para **`210200` (Confirmação da Operação — prazo 180 dias)**, que a SEFAZ aceita com `cStat 135` e libera o `<nfeProc>` completo na distribuição. Códigos idempotentes `573`/`650`/`651` também são tratados como manifestados.
     - Em `fetchCompleteXmlByChave` (`dfe-sync.ts`): exige `isCompleteDfeXml(d.xml)` antes de aceitar e promover para `COMPLETO`.
     - Em `runDfeIntegritySweep` (`dfe-integrity-worker.ts`): auto-repara qualquer registro cujo banco marque `COMPLETO` mas cujo arquivo em disco seja apenas `<resNFe>`, revertendo para `AGUARDANDO_CIENCIA` (se já manifestado) ou `RESUMO` para forçar a coleta do XML completo real.

3. **Certificados e-CNPJ de Empresário Individual / MEI (`CPF:CNPJ` no CN) ignorados e CNPJ da AC (`OU=44176499000168`) extraído por engano:**
   - `findDocumentInText` varria da esquerda para a direita e parava no CPF de 11 dígitos quando o CN tinha `CN=NOME 01420864360:19630727000180` (caso real: `MARGARETH ROSE BARBOSA FONTES`), classificando o e-CNPJ como `CPF` e excluindo a empresa da coleta DF-e.
   - `cnpjFromSubjectDn` varria o `subjectDn` inteiro sem isolar o `CN=`, capturando `OU=44176499000168` (CNPJ da Autoridade Certificadora) em certificados e-CPF vinculados a empresas PJ — gerando linhas espúrias em `dfe_nsu_control` e rejeição `cStat 472`.
   - **Correção:** `findDocumentInText` e `cnpjFromSubjectDn` priorizam o documento após `:` no `CN=` e ignoram `OU=`; `syncAllCompanies` e o worker incluem clientes com e-CNPJ válido vinculado (mesmo quando o cadastro do cliente usa o CPF do empresário); o auto-healing do worker limpa automaticamente linhas espúrias de `dfe_nsu_control` cujo CNPJ não pertence à empresa nem aos seus certificados.

4. **Empresas com múltiplos lotes (`ultNsu < maxNsu`) travadas no cooldown de 1h e worker robusto/independente:**
   - Empresas com grande volume de notas (ex.: RR FRIOS `14022 < 16010`, MAREAL `150 < 230`, A D INGLES `150 < 374`, SS LOCACOES `150 < 372`, AD SOUSA `150 < 305`, NT LOCACAO `150 < 832`) paravam após o primeiro lote e ficavam bloqueadas por 1h porque o filtro aplicava `now - lastSyncAt < 60min` mesmo quando `ultNsu < maxNsu` (pela NT 2014.002, o cooldown de 1h só se aplica após esgotar a fila com `cStat 137` / `ultNsu === maxNsu`).
   - **Correção:**
     - `syncAllCompanies`, `dfe-handlers.ts` e `dfe-integrity-worker.ts` permitem continuar drenando imediatamente qualquer CNPJ com `ultNsu < maxNsu` (fora de backoff `656`).
     - Priorização inteligente no worker: empresas com lotes pendentes (`ultNsu < maxNsu`) ou nunca consultadas vão primeiro na fila da sessão, seguidas pelas de `lastSyncAt` mais antigo (evitando inanição no teto de 19 consultas/sessão).
     - `computeAdaptiveFollowUpMs` reagenda o worker para ~2 min quando há lotes pendentes (`ultNsu < maxNsu`) e para o instante exato de expiração do cooldown/backoff quando há notas em `AGUARDANDO_CIENCIA`/`RESUMO` para baixar o XML completo na próxima janela do AN.
     - `ensureDocumentXml` (`dfe-handlers.ts`) tenta upgrade on-demand (Ciência + `consChNFe`) quando o usuário abre ou baixa XML/PDF de uma nota ainda em resumo.

## Goal de sucesso
Módulo estabilizado: coleta em produção, percorre todos os certificados e-CNPJ, grava XML em disco com hash SHA-256, visualiza PDF (backend `bytesBase64` → Blob → iframe), worker diário às 18h (ou sob demanda via botão). Zero falhas na suíte.
