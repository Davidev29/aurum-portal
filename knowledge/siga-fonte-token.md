---
title: Fonte de token do SIGA (arquitetura alvo)
type: note
tags:
- dfe
- sefaz-ce
- siga
- sessao
- concorrencia
permalink: aurumbit-portal/siga-fonte-token
---

# Fonte de token do SIGA (arquitetura alvo)

- [fonte-token] (19/dez/2026) Desenho alvo: o `SessionManager` é o único que OBSERVA o Bearer (webRequest no main + hook de página como fallback) e executa scripts; um `SigaTokenBroker` por PARTIÇÃO é o único que ENTREGA token, via `LeaseToken` com geração, `pré-voo` obrigatório e single-flight de emissão; a `SigaSessaoFonte` conduz a SPA, monta as chamadas e classifica falhas; o orquestrador mantém lease/fencing durável. Scripts deixam de ler `window.__pvSigaToken`: `executarComToken` recebe `token: string` (nunca `null`).
- [gatilho-token] Emissão determinística: garantir a rota canônica da SPA (`/ui/contribuinte/<cnpj>/downloads-assincronos`, que dispara `GET /api/v1/solicitacoes` com Bearer), aguardar um EVENTO do observador do main (não polling com sleep fixo) e repetir com reload uma vez. Requisições dos próprios scripts levam `X-AurumBit-Req: <nonce>` e são EXCLUÍDAS da captura, para o token só ser aceito quando vier da SPA.
- [maquina-token] Máquina de estados por partição: `sadio` → `renovando` (L1) → `reiniciando` (L2) → `reciclando` (L3) → `estacionado` (L4). Orçamentos: L1 2/10 min, L2 2/h; backoff L3 5 min → 15 min → 1 h → 6 h; 4 ciclos estacionam com recheck (desafio humano/certificado 24 h, throttle 1 h, desconhecido 6 h). Sucesso autenticado zera backoff e abre nova época; estado durável por partição sobrevive a reinício do app.
- [concorrencia-token] Duas lanes na mesma partição compartilham o MESMO estado de token. Um 401 invalida apenas a GERAÇÃO usada na chamada (401 velho nunca apaga token novo). Operações destrutivas (limpar partição, reload, gatilho, revelar) passam por trava de partição; L2 só roda com a trava E (lease durável da partição ou uma única lane ativa). A segunda lane aguarda o single-flight e falha fechada, nunca dispara reload próprio.
- [observabilidade-token] Métricas por partição sem segredo: fase, geração, origem da última emissão, path do endpoint visto, idade/exp do token, requisições com/sem Bearer, resultados por classe (ok, 401-ausente, 401-inválido, 429, 503, timeout, contexto-destruído), renovações L1/L2, reciclagens, estacionamentos, travas concedidas/recusadas. Nunca valor do token, cookie ou query string.
- [estado-implementado] (20/dez/2026) Implementação atual: captura no main + hook de página v2; geração de token (`token-state.ts`) com invalidação CAS; portão de Bearer antes da API; recuperação durável por EMPRESA em `dfe_siga_recuperacao` (v57/v58) com classe de falha e cascata L1–L4 só para `SESSAO`/`CERTIFICADO`; agendamento do worker pelo `proximaEm` devolvido no runner; orçamento de reinício duro de 2/h por partição para sessão de worker. Detalhes e lacunas em [[Calibração da fonte SIGA (gaps mapeados)]].

- relates_to [[Calibração da fonte SIGA (gaps mapeados)]]
- relates_to [[Portal SIGA CE e NF-e por chave]]
