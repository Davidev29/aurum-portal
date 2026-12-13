---
title: Módulo DF-e
type: note
tags:
- dfe
- fiscal
- documentos
permalink: aurumbit-portal/modulo-dfe
---

# Módulo DF-e (Documentos Fiscais Eletrônicos)

- [escopo] Coleta de NF-e (55), NFC-e (65), CT-e (57), CT-e OS (67), MDF-e (58) e eventos contra o CNPJ da empresa via webservice nacional NFeDistribuicaoDFe. Backend em electron/main/dfe/, frontend em src/app/central-notas-fiscais/ + src/components/dfe/ + src/lib/dfe-api.ts.
- [nosu] Para cada CNPJ ativo há controle próprio em dfe_nsu_control; consulta por ultNSU; cStat 137 (sem docs), 138 (docs, loop até <50), 656 (backoff); ultNSU só persiste após o lote processado.
- [pipeline] v34: inbox dfe_inbox_items grava docZip cru sob dfe-inbox/ (tmp+rename, NSU+hash) antes de aplicar; quarentena dfe_quarantine preserva XML cru com motivo (parse nulo, schema desconhecido, divergência) sem travar a fila; dfe_jobs (PDF, ciência, completude) com dedupe, tentativas, backoff e estado dead visível.
- [fatias] Worker/syncAll processam no máximo 40 lotes (2.000 docs) por empresa/serviço/ronda; ciência automática limitada a 100 manifestações por invocação (janela de 10 dias, rotação anti-starvation).
- [ciencia] Documentos novos com status RESUMO recebem evento 210210 (Ciência da Operação); a próxima consulta baixa o XML completo. Confirmação/desconhecimento são manuais na UI.
- [saidas] A distribuição nacional nunca entrega NF-e ao emitente (NT 2014.002): emitidas vêm do portal SEFAZ/DT-e ou importação XML/ZIP. Worker de emitidas roda 1x/dia (primeiro tick 30 s após boot) e sob demanda (dfe:saidas:runNow), drenando dfe_saida_coverage por competência.
- [armazenamento] Acervo do cliente em `<CLIENTE>\DEPARTAMENTOS\FISCAL\<modelo: NF 55|CT-e 57|CT-e OS 67|MDF-e 58|GTV-e 64>\<AAAA>\<AAAA-MM>\<ENTRADA|SAIDA>\<XML|PDF>\<arquivo>`; ENTRADA = nota recebida (empresa tomadora/destinatária), SAIDA = emitida pela empresa. O worker de integridade realoca XML/PDF já salvos do layout antigo (sem direção), lê o acervo legado mesmo com xmlPath nulo e remove as cópias antigas só depois de persistir o novo caminho no banco.
- [isolamento] Nota recebida por um certificado é atribuída à empresa dona de um polo real (emitente/destinatário/tomador/remetente/expedidor/recebedor): autXML NÃO dá posse e o documento nunca fica sob quem apenas consultou. Matriz/filial só compartilha certificado com vínculo explícito (certificate_clients) e mesma raiz-8; fonte única em electron/main/dfe/dfe-ownership.ts, com roteamento na coleta e reconciliação no worker.
- [recuperacao] Por período (até 240 meses) via dfe:saidas:recuperarPeriodo; por chave via dfe_chave_jobs (v43) com consChNFe: rejeição 641 encaminha competência ao DT-e, 656 aplica backoff e interrompe o lote, falha de uma chave não derruba as demais. Tela: Central -> "Recuperar notas".
- [paginacao] dfe:documents:listPage faz paginação server-side com filtros e DTO sem rawResumoJson; canais auxiliares listIds e partyOptions; canal legado dfe:documents:list permanece para testes.
- [certificado] A1 via cofre; senha nunca em log; certificado inválido marca company como DFE_CERT_ERROR e pula o CNPJ sem travar os demais.
- [flags] dfeModuleEnabled (default true), dfeCteEnabled/dfeMdfeEnabled (kill-switch), dfeNfseEnabled; com módulo desligado a coleta manual NFS-e continua.
- [testes] tests/unit/dfe-*.test.ts, tests/stress/dfe-volume-20k e dfe-pagination-20k, tests/e2e/dfe-recovery-electron.spec.ts.

- relates_to [[Banco de Dados e Migrações]]
- relates_to [[Módulo NFS-e]]
- relates_to [[Segurança e Cofre]]
