---
title: Plano de melhoria da coleta fiscal
type: note
tags:
- dfe
- fiscal
- autonomia
- plano
permalink: aurumbit-portal/plano-melhoria-coleta-fiscal
---

# Plano de melhoria da coleta fiscal

- [proposta] (22/dez/2026) Plano completo em `docs/estudos/PLANO_MELHORIA_COLETA_FISCAL.md`: 8 frentes (verdade e contenção, integridade da ingestão, autonomia, vazão e orçamento, calibração de contratos, censo e recuperação, prova de autonomia, operação) em 5 fases (contenção → piloto autônomo → contratos → escala e caos → 30 dias de operação).
- [meta] "100% saudável" = 100% das notas com estado, dono e próximo passo (ou terminal com evidência); resultado alvo ≥ 99% de XML válido em 30 dias; 0 limbo, 0 duplicidade, 0 captcha resolvido, 0 bloqueio de IP.
- [premissa] O gargalo é estado sem próximo passo, não falta de peça: veredito terminal na 1ª observação, captcha eterno, contador SVRS duplo, lease manual fora do worker, XML completo arquivado sem XMLDSig no SVRS/Distribuição.
- [vazao] Teto físico do SVRS: 10 consultas/h por IP = 240/dia; ~2.100 chaves pendentes ≈ 9 dias com app 24 h ou 4 semanas com 8 h/dia. A meta de 30 dias depende de host 24 h ou limite real maior (decisão do dono).
- [kpis] K1 cobertura de XML, K2 notas saudáveis (banco+disco+hash+chave+emitente+assinatura+status+evento), K3 limbo, K4 duplicidade, K5 intervenções humanas, K6 MTTR, K7 janela SVRS, K8 bloqueio de IP, K9 captcha resolvido, K10 taxa de resolução no soak.
- [fases] F0 verdade e contenção (2 sem) → F1 piloto autônomo (2 sem) → F2 contratos e prova (2 sem) → F3 escala e caos (2 sem) → F4 operação (30 dias).
- [consenso-especialista] (22/dez/2026) Segunda opinião no Adapta ONE consolidada no documento: máquina de estados fechada com 9 estados e 3 terminais (`xml_valido`, `nao_encontrada_terminal`, `terminal_sem_documento`); retomada de terminal só por evento novo, nunca por relógio; 3 invariantes acima de todos (não-reconsulta de chave com XML válido, orçamento de escritor único por escritório+certificado, explicabilidade); a reconciliação reprova se `faltam !== 0`, `contradicao.length > 0` ou `semDono.total > 0`.
- [meta-reformulada] "100% saudável" é invariante disfarçado de meta: um sistema pode estar 100% consistente e 0% útil (tudo "aguardando orçamento" com dono e próximo passo). Reformulado para "100% explicável" + gate de invariante + idade do pendente mais antigo como sinal de saúde, com a regra do zero silencioso.
- [aritmetica] 10 consultas/h × 30 dias = 7.200 por escritório; 99% de 2.100 chaves exige rendimento ≥ 29% por consulta; 1.266 captchas ≈ 5,3 dias de orçamento de um IP queimados sem retorno.
- [hipoteses] "sem-dados" em 100 competências com 895 chaves pendentes é contradição: ou a competência não tem documento, ou o estado está errado. Antes de código, testar roteamento UF→autorizador e ambiente (homologação × produção).
- [primeiro-mes] Não ligar o orquestrador live na faixa SVRS, não começar o relógio de 30 dias, não escalar IPs, não resolver captcha, não tornar XMLDSig bloqueante antes de quarentena, não manter os 10 KPIs e não mexer em NFS-e/entrada DF-e nesta rodada.
- [stack-consenso] (22/dez/2026) Segunda opinião restrita à stack (nenhuma tecnologia trocada ou atualizada): a falta de fluidez vem de a coordenação morar na memória do processo e o agendamento no relógio. O arquivo SQLite já é o barramento e o gerenciador de travas. Sequência de 5 dias: (1) WAL + busy_timeout + índices parciais + statements preparados + linha de base de event loop; (2) lease e orçamento como linhas únicas no banco; (3) claim loop no lugar do tick de 2 min; (4) máquina de estados fechada com classificação do estoque; (5) portal/SIGA e reconciliador fora do main + push coalescido de snapshot.
- [stack-metricas] p95 do IPC de snapshot < 50 ms e p99 < 150 ms; bloqueio do main p99 < 20 ms e zero eventos > 50 ms em 10 min; drenar os 895 pendentes em < 2 h com orçamento; zero duplicidade; captcha agrupado fora do slot; zero caso `novo` órfão > 5 min; até 4 snapshots/s por janela visível; p95 estado-no-banco → UI < 500 ms.
- [stack-limites] Um escritor por tabela; sem fila em memória no main; sem tick menor; sem estados intermediários inventados; sem retry automático de `aguardando-humano`; sem progresso por job no IPC; sem dependência nova; não mover para worker o que leva 5 ms.
- [captcha-hipotese] Captcha recorrente pode vir de a sessão do portal não ser modelada por cliente: partição persistente por portal com cookie jar compartilhado entre vários CNPJs do mesmo escritório derruba a sessão.
- [implementado] (22/dez/2026) Relatório completo em `docs/estudos/RELATORIO_IMPLEMENTACAO_COLETA_FISCAL_2026-12-22.md`. Entregue em fluxo agêntico: núcleo do orquestrador (fencing de lease, `podeAgir`, monotonicidade, evidência e motivo obrigatórios, censo transacional, reconciliador no boot, guardião real, materialização paginada); ingestão única com XMLDSig de documento e evento, DV mod-11 e quarentena com retomada; filas com contador SVRS único, lease durável compartilhado, captcha `requer-humano`, reaper completo, histórico append-only e ambiente na identidade; controles de runtime auditados com pausa global/por cliente e modo por empresa; painel de autonomia; prova de liveness no CI. Migrações v67–v71.
- [verificacao] (22/dez/2026) Na árvore final: `format:check` limpo, `lint` 0 erros, `typecheck` limpo, 2225 testes unitários, 26 de stress e 5 de liveness passando. O stress de 20k pegou a regressão de `resNFe` exigindo XMLDSig e DV inválido no fixture; corrigido com teste.
- [limites-externos] Calibração ao vivo do SIGA/portal CE com certificado e chave reais, limite real do SVRS, soak real de 72 h, canário mTLS, decisões do dono, retenção LGPD, A3 e cadeia ICP-Brasil não são pendências de código. Desafio humano de SSO/captcha é representado como `requer-humano` com motivo e retomada, nunca limbo.
- [evidencia-noite-2026-12-23] (23/dez/2026) A execução noturna confirmou os dois bloqueios da F0: receita `recipe-siga-sefaz-ce` antiga (`seedRevision 2`, script sem tratamento SPA) gera `boot_timeout` e "seleção vazia" (0 chaves); e o breaker SVRS reinicia sempre em 1 h (`registrarBloqueioPortal`), rendendo ~1 XML/h com 859 chaves pendentes. Ver `docs/estudos/DIAGNOSTICO_NOITE_2026-12-23.md`.
- [correcoes-noturna-2026-12-23] (23/dez/2026) Correções aplicadas: migração v72 (`ultimo_bloqueio_ate`, `recusas` em `dfe_orcamentos`); escalonamento do bloqueio SVRS 1h → 2h → 4h → 6h; job `bloqueado` com `next_retry_at` real do bloqueio; `dueWhere` não coloca job `bloqueado` com lock futuro no topo da fila; lane de chaves pausa com portal bloqueado; receita SIGA `sigaSefazCe` em `seedRevision: 3`; percepção/seleção da tabela PrimeNG (`tr`/`td`, clique na linha); veredito separado com evidência (contagem, URL, amostra sanitizada).

- relates_to [[Orquestrador autônomo da coleta de saída]]
- relates_to [[Módulo DF-e]]
- relates_to [[Calibração da fonte SIGA (gaps mapeados)]]
- relates_to [[Módulo NFS-e]]
