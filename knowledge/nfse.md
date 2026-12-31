---
title: Módulo NFS-e
type: note
tags:
- nfse
- fiscal
- adn
permalink: aurumbit-portal/nfse
---

# Módulo NFS-e

- [escopo] NFS-e é SOMENTE coleta (XML+PDF) do ADN Contribuintes; a emissão foi descontinuada (ADR 0019).
- [coleta] Por NSU com cursor persistido e mTLS ICP-Brasil com o A1 do cliente; o Worker DF-e agenda e o botão manual compartilha o mesmo lock (nunca duas consultas ao ADN para a mesma empresa/ambiente).
- [classificação] Cada documento é entrada (tomada), saída (prestada) ou indefinida ("Sem direção") pela participação da empresa no XML - nunca por suposição.
- [tipo-documento] `domain/documento-nfse.ts` classifica a raiz do XML: só `NFSe`/`CompNfse` com `infNFSe` é nota; `evento`/`procEventoNFSe`/`pedRegEvento` é evento; `DPS`/`pedidoRegistro` é declaração; resto é desconhecido. Chave da nota = `infNFSe/@Id` (NFS + 50 alfanuméricos), com `chNFSe`/envelope apenas em conferência. `tipo_documento` fica em `nfse_collected_notes` (v47).
- [eventos] Evento nunca é nota nem entra na listagem/contadores: o Id registrado é `EVT` + chave + `tpEvento` + sequência e o efeito é allowlist (101101/105104/305101 cancelam, 105102 substitui; 101103 e 105105 NÃO cancelam apesar do texto). Fica na tabela própria `nfse_events` (v48) com XML em `.../{ENTRADA|SAIDA}/EVENTOS/`, status pendente/aplicado/ignorado e dedupe pelo Id do evento. Sem nota-pai fica PENDENTE e é reaplicado quando a nota chega/é re-coletada (reconciliação no início da ronda e ao fim de cada coleta); `cancelada` é terminal e nunca regride na re-coleta.
- [listagem] `listByClient`/`listAll`/`countByDirecao` escondem `tipo_documento` evento/outro; legado NULL e indeterminado continuam visíveis. Normalização limitada (50/rodada) lê o XML do disco, grava o tipo e aplica eventos legados; roda no início da ronda do Worker e ao fim de cada coleta.
- [previa] `danfse-renderer.ts` é fail-closed: sem fallback que desenhe XML cru como "DANFSe"; evento/DPS/XML ilegível lançam erro e nunca são arquivados como PDF.
- [armazenamento] Caminho canônico DEPARTAMENTOS/FISCAL/NFS-e/AAAA/MM.AAAA/{ENTRADA|SAIDA}/ sem nunca sobrescrever arquivo.
- [pdf] PDF oficial do ADN quando disponível; senão DANFSe auxiliar no padrão nacional NT 008.
- [central] Central de notas exibe a NFS-e coletada como modelo somente leitura; importar/remover/regenerar PDF ficam em /nfse/coletas.
- [busca] A busca da Central aceita empresa, período (competencia/periodoInicio/periodoFim repassados ao ADN) e página; a coleta manual por empresa emite nfse:changed como a ronda do Worker, então os contadores das abas reagem sem reabrir a tela.
- [produção] Fail-closed: exige transporte mTLS real e flags de produção. Homologação simulada - não usar em produção ainda.
- [certificado] A coleta NFS-e resolve o certificado A1 com `includeHistory: true` para não perder um PFX válido escondido pela cadeia de renovação (certificado "atual" pode ser do Windows sem PFX). Aplicado em `coleta-worker.ts` e `tomadas-service.ts`.
- [erros-adn] (17/dez/2026) 404 do ADN na distribuição (`/contribuintes/DFe/{NSU}`) é fim do lote: o adapter trata QUALQUER 404 com `LoteDFe` ausente OU VAZIO como `semDados`, preservando `httpStatusOriginal`/`codigo` em `raw` (antes só aceitava E2220/E2230/E2240 e `LoteDFe: []` escapava). Recusas não-2xx carregam `Codigo`/`Mensagem` do ADN na mensagem (`HTTP <status> (<codigo>): <mensagem>`) e vão para o log (`nfse.coleta_recusada`, `nfse.coleta_transporte_falhou`, `nfse.coleta_empresa_falhou`). Coleta concluída limpa `last_error`/backoff/error_count do cursor `nfse_nsu_control`. Evidência: RR Frios (cursor NSU 201) respondia 404 e aparecia como "Busca de tomadas recusada: HTTP 404". Confirmado ao vivo em 17/dez 20:24: após a correção, o cursor da RR Frios ficou com `last_error` nulo.
- [docs] NFSE_PADRAO_ATUAL.md, NFSE_GUARDRAILS.md, INTEGRACAO_PORTAL_NACIONAL.md; ADRs 0011-0020.
- [armazenamento-obrigatorio] (31/dez/2026) `filesRoot` é pré-condição de coleta/importação: `buscarTomadas`, `importarArquivo` e `runNfseColetaRound` falham explicitamente (UNAVAILABLE / "Pasta de arquivos não configurada") sem ele, evitando linhas com XML/PDF nulos e cursor avançando. Coleta normal nunca mais grava acervo sem pasta.
- [recuperacao] (31/dez/2026) `recuperarArquivosFaltantes` (IPC `nfse:coletas:recuperarArquivos`) repagina o lote ADN a partir do NSU informado (default 0) e reusa `persistirTomada` para (re)arquivar XML/PDF (oficial via `obterDocumento` ou DANFSe auxiliar NT 008) de notas já existentes cujo caminho é nulo ou cujo arquivo está ausente no disco. Nunca cria nota nova, nunca toca em `nfse_nsu_control` (cursor da coleta normal preservado) e é idempotente. UI: botão "Recuperar arquivos" em /nfse/coletas (indicador de notas sem XML/PDF) e orientação na Central. Testes: tests/unit/nfse-recuperacao.test.ts.
- [integridade] (31/dez/2026) O botão "Verificar integridade" do Worker DF-e agora também recupera arquivos NFS-e ausentes por empresa (mesma função, isolada) e reporta contadores `nfseFilesRecovered` (xml/pdf/restantes/falhas) no resultado e no toast da UI. Coleta/integridade aguardam `filesRoot`/`rootPath` em vez de cair em `~/AurumBit/dfe-storage` (guarda em `runDfeIntegritySweep` e `getRootPath`).

- relates_to [[AurumBit Portal - Visão Geral]]
- relates_to [[Segurança e Cofre]]
