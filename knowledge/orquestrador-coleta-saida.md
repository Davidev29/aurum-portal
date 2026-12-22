---
title: Orquestrador autônomo da coleta de saída
type: note
tags:
- dfe
- fiscal
- autonomia
- arquitetura
permalink: aurumbit-portal/orquestrador-coleta-saida
---

# Orquestrador autônomo da coleta de saída

- [proposta] (19/dez/2026) Desenho completo em `docs/estudos/ORQUESTRADOR_AUTONOMO_COLETA_SAIDA.md`, revisado por quatro especialistas (arquitetura, portais/certificados, segurança e QA). Ainda não implementado.
- [implementacao] (19/dez/2026) Fundação implementada: migração v56 (`dfe_coleta_casos`, `dfe_coleta_eventos` append-only com cadeia de hash e triggers, `dfe_erro_censo`, `dfe_orcamentos`, `dfe_leases`), repositórios, política pura, materialização total com reaper, reconciliação de boot, governador de orçamento por dimensão, lease com fencing, evidência com âncora HMAC, censo com fingerprint normalizado, sanitizador composto, despachante serial e 11 especialistas (sessão, coleta, oráculo, aquisição, reparo de sessão/contrato, censo, guardião, reconciliador, verificação de status, verificador). Worker ligado no app com `AURUMBIT_ORQUESTRADOR=off|shadow|on` (padrão `shadow`); em `on`, as lanes antigas de chave/status são desligadas e o SIGA só planeja competências. Testes: 205 no conjunto do orquestrador; suíte completa 1913 verdes.
- [decisao] Registrada no ADR 0023 (docs/adr/0023-orquestrador-autonomo-coleta-saida.md).
- [pendente] Calibração ao vivo do SIGA/SVRS, simulação de capacidade provando a meta de 99%, soak de 72 h com taxa de resolução, mutation testing, painel de autonomia na UI e as decisões do dono da seção 8 do estudo.
- [diagnostico] A coleta de saída não perde autonomia por falta de peça, mas por estados sem próximo passo: jobs terminais por teto de tentativas, `captcha` eterno, sessão SIGA em `manual`, competências em erro perpétuo, documentos `COLETANDO` sem reaper, empresas inelegíveis em silêncio e divergências só logadas.
- [causas-raiz] Nenhum dono único do agendamento (ledger, filas e lanes com relógios e terminais próprios); nenhum invariante exaustivo sobre as filas (o limbo é permitido); nenhuma prova de autonomia (os testes provam peças, não o sistema sem humano).
- [desenho] Orquestrador durável como dono único do agendamento sobre as filas existentes (que viram registros de tentativa subordinados), despachando especialistas com contrato fechado: sessão SIGA, coleta de competências, oráculo, aquisição de XML, reparo de sessão, reparo de contrato, censo de erros, governador de orçamento, integridade, reconciliação e verificação.
- [invariantes] I1–I16: liveness e materialização total; exatamente uma vez por empresa+chave+ambiente; status monotônico; orçamento por dimensão; nunca captcha/termo/DAE/terceiro; terminal com evidência e write-once; cobertura por duas fontes; política determinística; censo obrigatório; segredos fora de todo sink; XMLDSig no único caminho de ingestão; certificado só pelo ponto único; mandato e kill switch; evidência encadeada e verificável.
- [orcamentos] Dimensões separadas (SEFAZ por CNPJ 18/h, SVRS por IP 10/h, sessão SIGA, certificado, empresa) com débito atômico condicional, breaker por dimensão, aging e fair share por empresa; um contador por dimensão, não um "governador" que conflaciona limites.
- [lease] Certificado é a raiz (matriz/filial podem compartilhar A1), com fencing token, heartbeat e aborto ao perder o lease; ordem certificado → partição de sessão → empresa → caso; todas as lanes e disparos manuais passam pelo despachante.
- [sessao] Uma sessão por partição (proibido `forceNew`/`limparArmazenamento` concorrentes), teto global de sessões, fechamento por ociosidade, ciclo de vida do certificado e quarentena de sessões no boot/resume.
- [portais] Matriz de fontes por fato, contrato versionado com invariantes semânticos, censo de erros com fingerprint normalizado e promoção humana para efeito fiscal; captcha sempre estaciona, nunca resolve.
- [host] O fluxo assume processo vivo: suspensão/resume, skew de relógio, IP dinâmico, instância única, auto-start e sessão interativa (a janela oculta do SIGA não roda em serviço headless).
- [provas] Crash injection por checkpoint, concorrência multi-processo, caos estendido, simulação de capacidade, canário real, soak de 72 h com taxa de resolução e mutation testing; anti-greenwashing: soak com tudo estacionado reprova.
- [pendencias] Decisões do dono em aberto: captcha estacionado × autenticação assistida, host de 24 h, limite do SVRS, promoção de contrato, XLSX bruto, janela de coleta, retenção LGPD, A3 não exportável, certificado compartilhado e reserva humana por e-mail/contador.
- [fluxo-documentado] (20/dez/2026) O fluxo atual do SIGA até a ingestão do XML está descrito em [Fluxo de coleta de saída pelo SIGA](../docs/FLUXO_COLETA_SAIDA_SIGA.md): worker automático, fila `dfe_siga_competencias`, sessão isolada, parsing fail-closed, `dfe_chave_jobs`, recuperação por classe e modos `off`/`shadow`/`on`.
- [diagnostico-2026-12-22] (22/dez/2026) Evidência no banco de dev: 100 competências todas `sem-dados` por "seleção vazia" (terminal na 1ª observação, sem recuperação), 895 jobs por chave pendentes com o worker drenando 1/tick, 1.266 jobs em `captcha` e 3.039 casos do orquestrador `shadow` parados em `novo`. Corrigido: veredito só terminal na 3ª conferência com recuperação `CONTRATO`, certificado fixado ao CNPJ-âncora, reabertura manual, timeout no SVRS, retry curto para falha transitória, 10 chaves/tick e painel de status. Segue em aberto: evidência positiva do veredito, XMLDSig no ponto único de ingestão, prova de liveness no CI e reconciliação fila↔caso no `shadow`. Relatório em docs/estudos/DIAGNOSTICO_COLETA_SAIDA_2026-12-22.md.

- relates_to [[Módulo DF-e]]
- relates_to [[Calibração da fonte SIGA (gaps mapeados)]]
- relates_to [[Portal SIGA CE e NF-e por chave]]
- relates_to [[Segurança e Cofre]]
- relates_to [[Arquitetura do AurumBit Portal]]
