# Plano de melhoria da coleta fiscal

> **Status:** proposta · **Data:** 22/12/2026 · **Público:** desenvolvimento, arquitetura e QA ·
> **Fonte de verdade:** banco de dev de 22/12/2026, [Diagnóstico da coleta de saída](DIAGNOSTICO_COLETA_SAIDA_2026-12-22.md),
> [Orquestrador autônomo da coleta de saída](ORQUESTRADOR_AUTONOMO_COLETA_SAIDA.md),
> [Mapa de falhas da coleta fiscal](MAPA_FALHAS_COLETA_FISCAL.md) e o código no commit `edf45e4`.

Este plano organiza em oito frentes e cinco fases o que falta para a coleta de documentos fiscais
ser saudável de ponta a ponta: nenhuma nota sem estado, dono ou próximo passo, vazão medida pelo
limite real de cada fonte e autonomia provada por evidência, não por ausência de erro.

---

## 1. Objetivo e escopo

O objetivo é fechar a distância entre o sistema que existe hoje e um operador autônomo de coleta:
cada competência planejada, cada chave obtida e cada XML baixado termina em um estado
compreensível e verificável, com retomada automática ou estacionamento explícito.

O escopo cobre os três fluxos fiscais:

| Fluxo | Fonte | Documento |
| --- | --- | --- |
| Entrada NF-e, NFC-e, CT-e, CT-e OS e MDF-e | Distribuição DF-e nacional por NSU | XML completo, resumo, evento |
| Saída NF-e e NFC-e | SIGA (chaves) e Portal SVRS por certificado (XML) | XML completo por chave |
| NFS-e tomada, entrada e saída | ADN Contribuintes | XML e PDF oficial |

A saída é hoje a única com orquestrador desenhado; este plano estende os mesmos invariantes de
saúde às coletas de entrada e de NFS-e, que mantêm seus workers próprios (ADRs 0019 e 0020).

---

## 2. O que "100% saudável" significa

A meta literal de 100% é a de **responsabilização**: 100% das notas e dos casos com estado
conhecido, dono, próximo passo agendado ou terminal com evidência. A meta de **resultado** é
≥ 99% das notas do período com XML válido em 30 dias, condicionada ao orçamento das fontes.

Uma coleta é saudável quando sete condições valem para a nota:

1. o documento existe no banco e o XML existe no disco;
2. o hash do disco recomputa igual ao hash registrado no download;
3. a chave do XML é a chave do job;
4. o emitente pertence à empresa dona do certificado usado;
5. a assinatura XMLDSig foi verificada no ponto único de ingestão;
6. o status fiscal é coerente com a política de status e nunca regride;
7. o evento devolvido pela SEFAZ foi aplicado ou está explicitamente pendente.

"100% saudável" não significa "nunca falha". Significa que nenhuma falha é silenciosa, eterna ou
sem dono.

---

## 3. Linha de base

Evidência de 22/12/2026 no banco de dev, antes das correções desta data:

| Indicador | Valor |
| --- | --- |
| `dfe_siga_competencias` | 100 linhas, todas `sem-dados`, sem `next_retry_at` |
| `dfe_siga_recuperacao` | vazia; o veredito nunca passou pelo orçamento de recuperação |
| `dfe_chave_jobs` | 895 pendentes com `attempts = 0`; 172 presos por limite do SVRS; 360 baixados |
| `dfe_portal_jobs` | 1.266 jobs antigos em `captcha` |
| `dfe_coleta_casos` | 3.039 casos `novo` no ledger em `shadow` |
| `dfe_portal_consumo` | janela do SVRS em 7/10 |
| Sessões SIGA | terminando em `manual`/`error`, HTTP 401 sem Bearer, teto de ações |

A vazão tem um teto físico: o Portal SVRS limita 10 consultas por hora por IP, ou 240 downloads por
dia. Para cerca de 2.100 chaves pendentes, isso é aproximadamente 9 dias contínuos com o app aberto
24 h ou 4 semanas com 8 h por dia. O SIGA não contorna esse limite: ele fornece chaves, não XML.

---

## 4. Indicadores de saúde (KPIs)

| KPI | Definição | Alvo | Fonte |
| --- | --- | --- | --- |
| K1 Cobertura de XML | notas com XML validado ÷ esperado por duas fontes | ≥ 99% em 30 dias | competências, oráculo, acervo |
| K2 Notas saudáveis | notas que atendem às sete condições da seção 2 | 100% das coletadas | verificador |
| K3 Limbo | linhas não terminais sem próximo passo, dono ou motivo; terminais sem evidência | 0 | consulta de limbo a cada tick |
| K4 Duplicidade | mesma empresa, chave e ambiente ingerida mais de uma vez | 0 | índice único + auditoria |
| K5 Intervenções humanas | ações humanas por 100 notas | 0 no fluxo normal | trilha de auditoria |
| K6 MTTR | tempo até o XML por classe de falha | p50 e p90 publicados | ledger de eventos |
| K7 Janela SVRS | uso ÷ limite por dimensão | sem estouro e sem débito duplo | `dfe_orcamentos` |
| K8 Bloqueio de IP | incidentes de 429/403 em uso normal | 0 | classificador |
| K9 Captcha resolvido | resolução automática de captcha/termo/DAE | 0, com asserção | guardrails |
| K10 Autonomia | casos resolvidos sem humano ÷ casos na janela do soak | ≥ 99% | soak de 72 h |

O KPI que governa o produto é K1; os KPIs que governam a engenharia são K3, K4 e K9.

---

## 5. Frentes de trabalho

### F1. Verdade e contenção (P0)

**Problema.** O veredito `sem-dados` fecha um mês por heurística de DOM, sem marcador positivo, e
3.039 casos dormem em `novo`. Jobs em `captcha` não têm dono. O contador do SVRS pode debitar a
mesma chamada duas vezes, e o disparo manual não compartilha o lease do worker.

**Ações.**

- Separar as causas da seleção: `lista-vazia`, `lista-sem-alvo`, `clique-nao-navegou`,
  `api-da-lista-falhou`; exigir marcador positivo do portal e persistir contagens, URL e hash do
  HTML sanitizado no evento.
- Manter o veredito terminal só na terceira conferência independente, com tentativa durável e
  retomada por classe.
- Reaper de documentos `COLETANDO` e de jobs órfãos; migrar `captcha` para `requer-humano` com
  notificação, sem apagar histórico.
- Reconciliar o ledger `shadow` com as filas (fila ↔ caso) e ligar o `reabrir`.
- Um contador único por dimensão de orçamento; fim do débito duplo.
- Lease compartilhado entre worker automático e disparo manual.
- Histórico de tentativas append-only por tentativa, em vez de sobrescrever `attempts` e
  `last_error`.

**Aceite.** Consulta de limbo = 0; toda linha não terminal tem `next_retry_at` ou motivo nomeado;
todo terminal tem evidência; os 1.266 jobs em `captcha` têm estado e dono; teste concorrente prova
um único débito por chamada.

### F2. Integridade da ingestão (P0)

**Problema.** O caminho da Distribuição e do SVRS arquiva XML completo sem `verifyNfeXmlSignature`,
que hoje só roda na importação.

**Ações.**

- Centralizar a verificação XMLDSig no ponto único de ingestão de NF-e/NFC-e, incluindo eventos.
- Manter as demais guardas no mesmo ponto: DV mod-11 da chave, posse por polo real, limite de
  bytes e de inflate, recusa de DOCTYPE/ENTITY, política única de status e layout canônico.
- Recusar nota completa sem assinatura verificada; nada de "completo" por tamanho de arquivo.
- Nenhum escritor de status fora de `dfe-status-policy.ts`.

**Aceite.** Os testes de segurança nomeados ficam verdes:
`assinatura_adulterada_nao_ingere`, `evento_sem_xmlsig_nao_aplica_status`,
`certificado_autoassinado_recusado`, `emitente_de_outra_empresa_nao_arquiva`,
`chave_dv_invalido_recusada`, `terminal_monotonico_nao_reabre`.

### F3. Autonomia sem humano (P0)

**Problema.** Sessões terminam em `manual`, o SSO expira e a automação oculta não supera um
desafio que exige humano. O orquestrador existe, mas está em `shadow` e não despacha.

**Ações.**

- Ligar o orquestrador em `on` para uma empresa piloto; todas as lanes e disparos manuais passam
  pelo despachante.
- Reparo de sessão L0–L4 por classe (`SESSAO` e `CERTIFICADO` escalam ciclos; `CAPTCHA` estaciona
  24 h; `CONTRATO` 6 h; `THROTTLE` 1 h; `TRANSIENTE` 5 min), sem consumir chamada de API.
- Escolha determinística de certificado fixada ao CNPJ-âncora, fail-closed.
- Estacionar captcha com reavaliação automática, nunca resolver.
- Implementar a decisão do dono sobre SSO expirado: autenticação visível assistida uma vez, ou
  re-login oculto com o A1.

**Aceite.** Uma empresa real coleta e baixa duas vezes de ponta a ponta sem duplicar; crash no meio
retoma; o log comprova zero intervenções humanas.

### F4. Vazão e orçamento (P1)

**Problema.** O worker drena uma chave por tick de 2 min enquanto o limite real é 10 consultas por
hora por IP; a fila de chaves é FIFO estrito; o lease por `companyId` não cobre matriz e filial com
o mesmo certificado.

**Ações.**

- Orçamento por dimensão com débito atômico condicional, breaker, aging e fair share: SEFAZ por
  CNPJ (18/h), SVRS por IP (10/h, a confirmar), sessão SIGA, certificado e empresa.
- Dreno contínuo serial por empresa em vez de uma chave por tick; até 10 chaves por tick quando a
  janela permitir; prioridade NF-e (55) antes de NFC-e (65).
- Lease enraizado no certificado, com fencing token, heartbeat e aborto ao perder o lease.
- Confirmar o limite real do SVRS com sonda somente leitura antes de qualquer aumento.
- Planejar a janela de operação com o dono: 24 h, horário dedicado ou backfill.

**Aceite.** Simulação de capacidade com 3 mil chaves e múltiplas empresas prova (ou reprova) a meta
de 99% dentro da janela, sem 429 e com justiça entre empresas.

### F5. Calibração de contratos (P1)

**Problema.** A listagem analítica do SIGA, o portal CE por chave e o limite do SVRS ainda não têm
confirmação ao vivo com certificado e chave reais.

**Ações.**

- Calibrar a listagem por documento do SIGA (`GET /api/v1/unidades/{cnpj}/documentos-fiscais/{modelo}`)
  e usar o XLSX como oráculo de conciliação, com contrato versionado e invariantes semânticos.
- Calibrar o cliente mTLS do portal NF-e-CE com uma NF-e e uma NFC-e reais, allowlist de hosts e
  cookie escopado por host.
- Medir o limite do SVRS e registrar a evidência.
- Manter a matriz de fontes por fato: cada fato (chave, XML, status, evento) tem uma fonte
  preferida e uma de conferência.

**Aceite.** Um XML real baixado por cada fonte, contrato v1 documentado e mudança de layout vira
caso estacionado que retoma sem humano na descoberta.

### F6. Censo, classificação e recuperação (P1)

**Problema.** Erros desconhecidos se perdem, o censo não é obrigatório e a recuperação pode estacionar
para sempre.

**Ações.**

- Toda exceção vira `falha` mais censo na mesma transação; fingerprint normalizado; falha ao gravar
  censo não perde o erro.
- Triagem no painel com promoção humana para o que tem efeito fiscal.
- Classes estáveis do `dfe-error-classification`; código explícito vence o texto.
- Reavaliação periódica de meses concluídos e jitter nos retries.

**Aceite.** Nenhum `catch` vazio; nenhum erro desconhecido descartado; teste de obrigatoriedade do
censo; distribuição de motivos de estacionamento legível.

### F7. Prova de autonomia (P1)

**Problema.** Os testes provam peças, não o sistema sem humano.

**Ações.**

- Harness de crash injection por checkpoint; testes de concorrência multi-processo; propriedades
  com modelo independente; replay determinístico com clock falso e RNG semeado.
- Suíte de caos: 429, 656, captcha, SSO expirado, layout mutado, certificado errado ou em dois
  donos, janela esgotada, duas lanes, HTTP 200 com página de login, XML truncado, DOCTYPE/ENTITY,
  reset no meio do download, página de manutenção, XLSX corrompido, oráculo vazio, skew de relógio,
  `SQLITE_BUSY`, disco cheio, cofre bloqueado, suspensão e resume, troca de IP.
- Prova de liveness multi-tick no CI: a fila converge.
- Canário real somente leitura por dia; soak de 72 h sem entrada humana; mutation testing ≥ 80%.
- Painel de autonomia com taxa de resolução, motivos de estacionamento, fila e janela.

**Aceite.** Soak termina com taxa de resolução mínima, sem limbo e sem duplicidade; soak com tudo
estacionado reprova; a matriz de invariantes I1–I16 está verde com prova associada.

### F8. Operação e produto (P2)

**Problema.** A autonomia depende de um processo vivo, com sessão interativa, relógio e IP estáveis.

**Ações.**

- Host com auto-start, instância única, tolerância a skew de relógio, IP dinâmico e
  suspensão/resume.
- RBAC e atribuição: ator, mandato e certificado na trilha; desbloqueio do cofre com
  reautenticação.
- Retenção e expurgo LGPD de XML, evidências, censo, chaves em claro e partições, com tombstone e
  auditoria.
- Runbook, alertas e revisão diária durante 30 dias.

**Aceite.** Os KPIs se mantêm por 30 dias de operação contínua, com incidentes registrados.

---

## 6. Fases e cronograma

| Fase | Semanas | Entrega | Critério de saída |
| --- | --- | --- | --- |
| F0 Verdade e contenção | 1–2 | Reaper, censo obrigatório, `requer-humano`, contador único, lease único, histórico append-only, consulta de limbo, XMLDSig no ponto único | Limbo = 0 no dev; testes de segurança verdes; KPIs publicados |
| F1 Piloto autônomo | 3–4 | Orquestrador `on` em uma empresa, reconciliação de boot, despacho único, reparo de sessão | Empresa real coleta duas vezes sem humano e sem duplicar; crash retoma |
| F2 Contratos e prova | 5–6 | SIGA analítico, portal CE, SVRS medido, censo com triagem, simulação de capacidade | 99% simulado provado ou meta corrigida; layout mutado retoma |
| F3 Escala e caos | 7–8 | Suíte de caos completa, 3 mil chaves, soak 72 h, painel de autonomia | Soak com taxa de resolução, sem limbo e sem duplicidade |
| F4 Operação | 30 dias | Operação contínua, revisão diária, runbook e relatório final | KPIs mantidos; nenhum bloqueio de IP; nenhum captcha resolvido |

A sequência é deliberada: nenhuma otimização de vazão (F4) começa antes de a verdade e a integridade
(F1 e F2) estarem provadas, porque volume sobre um ledger mentiroso acelera o erro.

---

## 7. Decisões do dono

| # | Decisão | Recomendação |
| --- | --- | --- |
| 1 | Captcha estacionado com reavaliação ou autenticação visível assistida? | Híbrido: estaciona por padrão; autenticação visível só quando o SSO exigir humano, uma vez, e a automação retoma |
| 2 | Host de 24 h? | Sim: sessão interativa dedicada com auto-start; coletor headless é trabalho futuro |
| 3 | Manter o limite do SVRS em 10/h? | Sim até haver evidência; medir com sonda somente leitura |
| 4 | Promoção de contrato para efeito fiscal? | Manter aprovação humana |
| 5 | Persistir o XLSX bruto? | Guardar hash e amostra sanitizada, não o bruto |
| 6 | Janela de coleta? | Mês corrente mais dois anteriores; backfill sob demanda |
| 7 | Retenção LGPD? | Decisão jurídica; o plano prevê expurgo com tombstone |
| 8 | Certificado A3 não exportável? | Estacionar com motivo; produto focado em A1 |
| 9 | Certificado compartilhado? | Uma sessão de portal por certificado, serializada pelo lease |
| 10 | Reserva humana por e-mail/contador? | Caminho informal com recibo, nunca oficial |

Sem as decisões 1, 2, 3 e 6 o plano roda, mas a meta de 30 dias fica condicionada.

---

## 8. Riscos

| Risco | Probabilidade | Impacto | Mitigação |
| --- | --- | --- | --- |
| Teto do SVRS impede 99% em 30 dias | Alta | Alto | Janela de 24 h, confirmar limite real, horário dedicado |
| SSO expirado exige humano | Média | Alto | Autenticação assistida uma vez ou re-login com A1 |
| Layout do portal muda | Média | Médio | Censo, contrato versionado, estacionar e retomar |
| Contador de orçamento duplicado | Média | Alto | Um contador por dimensão e teste concorrente |
| Certificado compartilhado entre empresas | Média | Alto | Lease por certificado e partição única |
| Promessa de 100% literal | Alta | Alto | Comunicar 100% de responsabilização e ≥ 99% de resultado |
| Escopo crescer para NFS-e além do previsto | Média | Médio | Fases e critérios de saída explícitos |

---

## 9. Critérios de aceite globais

- Nenhum caminho grava estado não terminal sem `next_retry_at` ou motivo nomeado.
- Nenhum erro desconhecido é descartado; o censo é obrigatório.
- O mesmo certificado nunca é usado por duas lanes ao mesmo tempo.
- Cada dimensão de orçamento tem um contador único e compartilhado.
- A cobertura é comparada a duas fontes antes de declarar sucesso.
- A trilha de evidência é encadeada, verificada e não guarda segredo.
- Nenhum captcha, termo, DAE ou consulta a terceiro é resolvido automaticamente.
- Todo terminal é verificado: banco, disco, hash, chave, emitente, status e evento.
- O soak de 72 h sem humano termina com taxa de resolução, sem limbo e sem duplicidade.

---

## 10. Definição de pronto

A melhoria está pronta quando 100% das notas do período estão contabilizadas: resolvidas com XML
verificado, ou estacionadas com motivo, dono e retomada. Nessa data, os KPIs K1 a K10 são públicos
no painel de autonomia, o soak aprovou e os 30 dias de operação mantiveram os números com
incidentes registrados.

---

## 11. Consenso com o especialista em IA (22/12/2026)

Segunda opinião consultada no chat multi-modelo do Adapta ONE. O consenso ajusta o plano em quatro
pontos: o teto do SVRS é por escritório (cada escritório tem o próprio IP), NFS-e e entrada DF-e
ficam fora do orçamento do SVRS, a reconciliação é pré-requisito de qualquer meta e a saúde se
reformula como explicabilidade.

### 11.1 Máquina de estados fechada

| Estado | Terminal | Dono / próximo passo |
| --- | --- | --- |
| `aguardando_orcamento` | não | worker; `proximoPassoEm` = próximo token |
| `em_consulta` | não | lease com `leaseAte` e tentativa |
| `nao_encontrada` | não | backoff exponencial enquanto tentativa < N |
| `nao_encontrada_terminal` | sim | motivo `N_TENTATIVAS`; nunca mais consultar |
| `bloqueada_origem` | não | circuit breaker por IP; `proximoPassoEm` = cooldown |
| `aguardando_autorizador` | não | configuração; roteamento UF → autorizador |
| `xml_valido` | sim | sucesso; `hashXml`, `validadoEm` |
| `xml_quarentena` | não | revisão; motivo de rejeição XMLDSig ou schema |
| `terminal_sem_documento` | sim | denegada, cancelada ou inutilizada |

Regras acordadas:

- `aguardando_orcamento → em_consulta` só com token e lease.
- `em_consulta` termina em `xml_valido`, `nao_encontrada`, `bloqueada_origem`, `xml_quarentena` ou
  `aguardando_autorizador`, sempre com o ack gravado antes de liberar o token; crash entre escrita
  e ack devolve a chave a `aguardando_orcamento`, nunca a um terminal.
- `nao_encontrada` volta ao orçamento por backoff e vira terminal ao atingir N tentativas na
  janela.
- `bloqueada_origem` só volta após o cooldown e com taxa reduzida.
- Terminal significa ausência de transição automática de saída: apenas `xml_valido`,
  `nao_encontrada_terminal` e `terminal_sem_documento`.
- Retomada de terminal só por evento novo registrado, nunca por relógio: evento de
  cancelamento/substituição, correção de roteamento ou reabertura manual auditada. Cancelamento
  não muta o XML; cria objeto novo e `xml_valido` permanece.
- `dfe_siga_competencias.estado` deixa de ser autorado: é derivado em `consolidada`, `parcial`,
  `aguardando_backlog` ou `sem_dado_comprovado` (só com evidência anexada).

### 11.2 Reconciliação

Roda em uma única transação de leitura e reprova a rodada quando qualquer soma não fecha. As três
asserções de reprovação são: `faltam !== 0`, `contradicao.length > 0` e `semDono.total > 0`. A
consulta concreta foi gerada pelo especialista como artefato na conversa e precisa ser transcrita
para o schema Drizzle real antes de uso.

### 11.3 Invariantes acima de todos

1. **Não-reconsulta.** Chave com `xml_valido` nunca gera nova consulta ao SVRS; só evento novo cria
   objeto novo.
2. **Orçamento de escritor único.** Nenhum `em_consulta` sem token do bucket persistido por
   escritório e certificado; captcha só reduz a taxa (AIMD), nunca aumenta; zero retry em
   `bloqueada_origem` antes do cooldown.
3. **Explicabilidade.** Todo registro tem estado do conjunto fechado, dono e próximo passo
   datado; `sem_dados` só existe com evidência; a soma reconcilia com o total.

### 11.4 O que não fazer no primeiro mês

- Não ligar o orquestrador em `on` na faixa SVRS antes de uma semana com o invariante 2 fechado.
- Não iniciar o relógio de 30 dias nem a campanha por 99% antes de a reconciliação fechar zero.
- Não escalar IP ou certificado por escritório para ganhar vazão.
- Não tentar resolver captcha: ele é sinal de alarme, não trabalho.
- Não tornar a validação XMLDSig bloqueante antes de medir a taxa de rejeição; quarentena
  primeiro, terminal depois.
- Não trabalhar em F5 (contratos) nem manter os 10 KPIs; ficam cinco.
- Não mexer em NFS-e/ADN nem na entrada DF-e nesta rodada: estão fora do teto do SVRS.
- Não trocar a fila SQLite por Redis/BullMQ nem criar broker externo.

---

## 12. Consenso sobre a stack (22/12/2026)

Segunda consulta ao especialista, agora restrita à stack atual: Electron, Next.js estático,
SQLite com Drizzle, IPC tipado com Zod, sessões `WebContentsView`, cofre, workers de processo e
Vitest/Playwright. Nenhuma tecnologia é trocada ou atualizada; a discussão é de configuração,
design e uso.

### 12.1 Tese central

O arquivo SQLite já é o barramento e o gerenciador de travas do sistema. A falta de fluidez vem de
duas escolhas: a coordenação mora na memória do processo e o agendamento mora no relógio. Os oito
sintomas observados saem quase todos daí.

### 12.2 Atritos reais e causa

| Atrito | Causa |
| --- | --- |
| 895 jobs drenando 1 por tick de 2 min | O relógio é o agendador: teto de 30 jobs/hora que não é rate limit do portal, é acidental |
| Dois contadores do SVRS e lease manual invisível | Coordenação em memória; nenhum worker enxerga |
| 3.039 casos `novo` parados | Criar e reivindicar são passos separados; nada transiciona |
| 100 competências `sem-dados` | Estado sem semântica: sucesso vazio, falha e pendente no mesmo rótulo |
| Main travando com a UI | `better-sqlite3` é síncrono e bloqueia o event loop que também serve janelas e IPC |
| UI só enxerga progresso pollando | O IPC não carrega estado derivado; evento por job é ruído |
| Casos recriados mais rápido que o dreno | O produtor não tem contrapressão |
| Captcha recorrente | Sessão do portal não é modelada por cliente; o cookie jar é compartilhado entre CNPJs |

O banco fica em `%APPDATA%\AurumBit Portal`, em disco local; o OneDrive é apenas o checkout do
repositório, então WAL não corre risco de pasta sincronizada.

### 12.3 Ordem por impacto, esforço e risco

| # | Mudança | Impacto | Esforço | Risco |
| --- | --- | --- | --- | --- |
| 1 | WAL, `busy_timeout`, `synchronous=NORMAL`, índices parciais e statements preparados | Médio; habilita o resto | Baixo | Baixo |
| 2 | Lease e orçamento como linhas únicas no banco | Alto; acaba o contador duplo e o lease invisível | Baixo | Baixo |
| 3 | Loop de claim no lugar do tick de 2 min | Máximo; 895 jobs de ~30 h para minutos | Médio | Médio |
| 4 | Máquina de estados fechada com classificação do estoque | Alto | Médio | Médio-alto |
| 5 | Portal/SIGA e ticks fora do main | Alto para a fluidez percebida | Alto | Médio |
| 6 | Push coalescido com snapshot | Alto na percepção, custo baixo-médio | Baixo-médio | Baixo |
| 7 | Contrapressão e circuit breaker no orquestrador | Médio; impede recriar 3.039 | Médio | Baixo |

Sequência sugerida de cinco dias:

1. **Dia 1:** WAL, `busy_timeout`, `synchronous=NORMAL`, `foreign_keys=ON`, índices parciais,
   statements preparados e `monitorEventLoopDelay` para gravar a linha de base.
2. **Dia 2:** tabelas de lease e orçamento; migrar disparo manual e worker automático para as
   mesmas linhas; apagar os contadores e o lease em memória.
3. **Dia 3:** claim → executa → repete com orçamento; captcha vira `aguardando-humano` e sai do
   slot; medir drenagem e taxa por recurso.
4. **Dia 4:** migração de estados com motivo; `novo → pendente` nos casos sem dono;
   `sem-dados` vira vazio legítimo ou falha com causa; classificar uma amostra antes.
5. **Dia 5:** mover portal/SIGA e o reconciliador (tick sobrevivente de 15–30 min) para worker;
   emissor com flag de sujeira e timer de ~250 ms enviando um snapshot por `webContents.send`.

### 12.4 Definição mensurável de fluido e funcional

- Latência do painel: p95 do IPC de snapshot < 50 ms; p99 < 150 ms.
- Bloqueio do event loop do main: p99 < 20 ms e zero eventos acima de 50 ms em 10 min com coleta.
- Drenagem: os 895 pendentes em menos de 2 h com orçamento respeitado; nenhum job vencido há mais
  de um ciclo.
- Duplicidade: zero pares simultâneos de mesma chave e tipo com mais de um owner válido.
- Captcha: zero ocupando slot; os 1.266 aparecem agrupados com motivo e próxima ação.
- Órfãos: zero casos `novo` há mais de 5 min sem dono.
- Push: até 4 snapshots por segundo por janela visível; UI sem polling; p95 do estado no banco até
  a UI < 500 ms; após restart, a UI reconstrói o mesmo estado pelo snapshot.
- Cobertura: 100% dos casos em terminal com motivo preenchido.

### 12.5 O que não fazer nesta stack

- Não criar fila em memória no main: vira um segundo lugar de verdade.
- Não aumentar workers por chave antes do orçamento no banco; um escritor por tabela, os demais
  leem.
- Não trocar o tick por um intervalo mais curto: o claim loop elimina o tick.
- Não mandar progresso por job no IPC; snapshot agregado.
- Não inventar estados intermediários (`processando-2`, `retry-tentativa-1`): tentativa e motivo
  cobrem.
- Não dar retry automático a `aguardando-humano`: recria os 1.266.
- Não fazer retry cego com backoff fixo sem motivo registrado.
- Não mover para worker o que leva 5 ms; o round-trip custa mais que a economia.
- Não mexer em DPAPI, cofre, build, tsup ou electron-builder nesta rodada, e não adicionar
  dependência, mesmo pequena.
- Não desnormalizar contadores que o SQL calcula em 1 ms: contador duplicado é a origem do
  problema dos dois contadores do SVRS.

---

- [Diagnóstico da coleta de saída](DIAGNOSTICO_COLETA_SAIDA_2026-12-22.md)
- [Orquestrador autônomo da coleta de saída](ORQUESTRADOR_AUTONOMO_COLETA_SAIDA.md)
- [Mapa de falhas da coleta fiscal](MAPA_FALHAS_COLETA_FISCAL.md)
- [Fluxo de coleta de saída pelo SIGA](FLUXO_COLETA_SAIDA_SIGA.md)
- [Estilo da documentação](../ESTILO_DOCUMENTACAO.md)
