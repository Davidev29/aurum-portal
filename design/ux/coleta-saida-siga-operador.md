# UX Spec: Coleta de saída SIGA (CE) — fluxo do operador, estados e terminal controlado

> **Status:** Proposta · **Data:** 27/12/2026 · **Público:** desenvolvimento, UX e QA ·
> **Fonte de verdade:** `docs/FLUXO_COLETA_SAIDA_SIGA.md`, `knowledge/modulo-dfe.md`,
> `knowledge/renderer-telas.md`, `knowledge/microcopy-interface.md` ·
> **Escopo:** coleta de chaves de saída no SIGA/SEFAZ-CE e recuperação de XML pelo Portal SVRS,
> do ponto de vista do operador e do terminal controlado; não altera o fluxo técnico nem os handlers.

Este documento descreve a experiência de quem consome a coleta de saída SIGA sem nunca tocar
no segredo subjacente (certificado A1, Bearer, sessão isolada). A coleta é máxima quando o
operador não precisa intervir; a UX existe para tornar o progresso visível, os bloqueios
compreensíveis e as sessões de automação invisíveis.

---

## 1. Visão geral e princípios

A coleta de saída tem duas fontes distintas: o **SIGA** entrega as chaves de acesso por
competência; o **Portal SVRS** (mTLS com A1) entrega o XML. O operador não escolhe entre
elas: o app decide. A interface mostra o resultado, nunca o caminho.

Princípios que governam esta spec:

1. **Coleta máxima, atrito mínimo.** O operador não clica para coletar. Toda ação manual é
   exceção (captcha, certificado ausente, empresa sem UF). A UI não oferece botão "Coletar
   agora" como caminho principal.
2. **Representação explícita.** Quando uma consulta roda em nome de uma empresa, a tela diz
   "Consultando em nome de **{empresa}**". O operador sabe que age como representante e que
   a ação será registrada.
3. **Estados claros.** Disponível, em coleta, bloqueado, aguardando, concluído, erro
   recuperável. Nunca deixar o operador adivinhar por que um botão não responde.
4. **Revogação visível e imediata.** Se o módulo DF-e for desligado, o cofre bloquear ou o
   mandato da empresa cair, a interface muda no ato — não no próximo login.
5. **Sessões de automação invisíveis.** Sessões isoladas do SIGA não aparecem em
   `Sessões`, contadores, toasts ou listas. O operador nunca vê "sessão SIGA aberta".
6. **Lista branca de recursos.** Em terminal controlado, o operador vê apenas os recursos
   autorizados pelo administrador. Se não está na lista, não existe.
7. **Monitoramento de uso, não vigilância.** O dashboard do administrador mostra máquina,
   usuário e recurso em uso. Nunca mostra dados fiscais do cliente — apenas o nome do
   recurso e o estado.

---

## 2. Jornada do operador

### 2.1 Chegada à Central de notas fiscais

O operador abre `/central-notas-fiscais` e seleciona a empresa. A tela mostra, acima da
tabela, a **faixa viva de coleta** (componente `DfeColetaStatus`): quantas notas estão em
coleta, a nota candidata do momento e a fase real. A tabela abaixo lista documentos com o
badge de situação (`RESUMO`, `AGUARDANDO_CIENCIA`, `COMPLETO`, etc.).

O operador **não dispara** coleta. A coleta roda em segundo plano pelo worker automático
(tick de 6 h, boot de 60 s). O operador observa.

### 2.2 Progresso em tempo real

A faixa viva conta os documentos em coleta da página. Cada linha mostra a fase real
(`na fila`, `consultando SEFAZ`, `baixando XML`, `aguardando`, `bloqueado`, `XML
recebido`, `sem acesso`, `falhou`) via `dfe:documents:coletaProgresso`, com spinner apenas
enquanto há trabalho ativo. A nota candidata do momento aparece com modelo, número, série,
empresa, fase, posição/total da fila, tentativa e retoma.

O botão **Acompanhar** abre a **Central de conferência** (`DfeConferenciaColetaDialog`),
que detalha por nota a fase, o motivo, a próxima tentativa e a fonte, com barra de
progresso (percentual só quando o denominador é real: resolvidas/total da janela), filtros
por situação e pausa da atualização.

### 2.3 Coleta manual (sob demanda)

Existe, mas não é o caminho principal. O operador pode solicitar coleta por período em
`dfe:saidas:recuperarPeriodo` (até 240 meses) ou por chave via `dfe_chave_jobs`. A UI
expõe isso como **"Recuperar notas"** na Central, com escopo por empresa e período. A
coleta manual segue as mesmas regras de orçamento, lease e auditoria da automática.

Quando o operador dispara uma coleta manual, a UI mostra o progresso por empresa (toast
único com `id: 'dfe-sync-company-${id}'`) e o resultado ao final. A coleta manual nunca
cria uma segunda sessão SIGA concorrente: o lease de empresa impede.

### 2.4 Estados de uso (coleta)

| Estado | O que o operador vê | Ação disponível |
| --- | --- | --- |
| Disponível (em espera) | Faixa viva com "N notas em coleta"; tabela normal | Nenhuma; observar |
| Em coleta (você ou outro) | Fase real por nota; nota candidata; barra de progresso | Acompanhar (conferência) |
| Bloqueado (SVRS/IP) | Badge "Bloqueado até {hora}"; motivo "Limite da SEFAZ" | Nenhuma; aguardar janela |
| Requer humano (captcha) | Seção "Captcha / requer humano" agrupada por empresa+motivo | **Retomar** explícito (confirmado) |
| Sem dados (mês vazio) | Badge "Sem dados" com motivo; botão "Reabrir" | Reabrir mês para fila |
| Erro recuperável | Badge de erro com motivo; próxima tentativa | Nenhuma; retry automático |
| Revogado (módulo desligado) | Estado "Módulo DF-e desativado" + CTA Configurações | Ativar módulo |

### 2.5 Dashboard do operador (Central de conferência)

A Central de conferência é o dashboard de coleta do operador. Ela mostra, por nota:

- Fase atual (na fila, consultando, baixando, aguardando, bloqueado, concluído, falhou);
- Motivo do bloqueio ou erro (em português, sem códigos internos);
- Próxima tentativa (data/hora);
- Fonte (SIGA, SVRS, DF-e);
- Barra de progresso (percentual só quando o denominador é real).

E, por empresa:

- Total de notas da janela;
- Resolvidas vs. pendentes;
- Motivo de estacionamento (captcha, certificado, sessão, contrato).

A Central de conferência **não** mostra: Bearer, token, sessão isolada, CNPJ completo de
terceiro, valores de nota, caminhos de arquivo. Apenas o que o operador precisa para
decidir se age.

---

## 3. Comunicação de representação

### 3.1 Representação explícita

Toda consulta que roda em nome de uma empresa exibe, na faixa viva e nos toasts, a empresa
em nome da qual a coleta ocorre:

- Faixa viva: "Consultando em nome de **{nome da empresa}** · CNPJ {mascarado}".
- Toast de sync por empresa: "Consultando SEFAZ: {nome}" · "Autenticando mTLS para o CNPJ
  {formatado}...".
- Central de conferência: cabeçalho "Coleta de saída — {empresa}".

O operador sabe que a ação será registrada com seu usuário, a empresa e o horário. A
trilha de auditoria grava `dfe.siga_coleta_manual` com status, modelos, período e
contagens por empresa e por modelo.

### 3.2 Microcopy recomendada

| Situação | Texto |
| --- | --- |
| Coleta em andamento | "Consultando em nome de **{empresa}**. {n} nota(s) localizada(s)." |
| Bloqueio SVRS | "Limite da SEFAZ atingido para este IP. Próxima consulta em {hora}." |
| Captcha/requer humano | "A SEFAZ exige verificação humana para {empresa}. Clique em Retomar após resolver." |
| Mês sem dados | "Nenhuma nota encontrada em {competência}. Confirmado em 3 conferências." |
| Erro recuperável | "Falha transitória. Tentativa {n} de {total}. Próxima em {hora}." |
| Certificado ausente | "Sem e-CNPJ vinculado a {empresa}. Vincule em Certificados." |
| Módulo desligado | "Coleta de saída desativada. Ative em Configurações → Módulos." |
| Sessão encerrada por inatividade | "Sessão encerrada por inatividade." |
| Revogação | "Seu acesso a este recurso foi revogado pelo administrador." |

### 3.3 Erros recuperáveis vs. terminais

Erros recuperáveis (transitório, throttle, sessão) mostram o motivo e a próxima tentativa,
sem ação do operador. Erros terminais (certificado ausente, módulo desligado, captcha)
exigem ação explícita e são agrupados na seção "Requer humano" ou "Configurações".

A UI nunca mostra código interno (`siga-sessao-sem-token`, `656`, `429`). Mostra o motivo
em português e a ação sugerida. O código fica no log e na auditoria.

---

## 4. Invisibilidade de sessões de automação

### 4.1 Regra

Sessões isoladas do SIGA (janelas `WebContentsView` dedicadas a um cliente e certificado,
com `background: true`) **nunca** aparecem na UI:

- Não aparecem em `/sessions` (lista de sessões);
- Não aparecem em contadores do header (chip de sessões);
- Não geram toasts de abertura/fechamento;
- Não disparam diálogos nativos (avisos modais são dispensados automaticamente por
  `planejarAcaoSiga`);
- Erros de worker não notificam o operador por toast; voltam no resumo e na auditoria.

A implementação usa `SessionManager.listVisible()`, que filtra workers no IPC/broadcast. O
operador vê apenas sessões interativas (abertas por ele).

### 4.2 O que o operador vê em vez disso

Em vez de "sessão SIGA aberta", o operador vê o **resultado** da coleta: faixa viva,
badges de situação, Central de conferência. A sessão é detalhe de implementação.

### 4.3 Falha de sessão

Se a sessão SIGA falhar (token, login, captcha), a falha volta como erro de coleta (classe
`SESSAO`, `CERTIFICADO`, `CAPTCHA`, etc.) na faixa viva e na Central de conferência, com
motivo em português e próxima tentativa. O operador não vê "sessão não autenticada" — vê
"Coleta interrompida para {empresa}. Tentando novamente em {hora}."

### 4.4 Auditoria de sessão

A trilha de auditoria registra eventos de sessão (`dfe.siga.renovacao_sso`,
`.sem_token`, `.reinicio_recusado`) com `companyId`, contagens e mensagens mascaradas. Nunca
Bearer, cookie, URL com `session_code` ou chave completa. O operador não vê esses eventos;
o administrador vê no `/audit` com redaction aplicada.

---

## 5. Kiosk / terminal controlado

### 5.1 Lista branca de recursos

Em terminal controlado (máquina compartilhada, operador rotativo), o administrador define
uma **lista branca** de recursos por máquina ou por usuário. O operador vê apenas os
recursos autorizados. Se um recurso não está na lista, ele **não existe** na UI: sem link,
sem ícone, sem rota, sem mensagem de "indisponível".

Recursos controláveis para coleta de saída:

| Recurso | Descrição | Default |
| --- | --- | --- |
| `coleta-saida-visualizar` | Ver faixa viva e badges de coleta | Permitido |
| `coleta-saida-conferencia` | Abrir Central de conferência | Permitido |
| `coleta-saida-recuperar` | Disparar coleta manual por período/chave | Negado (admin) |
| `coleta-saida-reabrir` | Reabrir mês encerrado como `sem-dados` | Negado (admin) |
| `coleta-saida-retomar-captcha` | Retomar coleta após captcha | Negado (admin) |
| `dashboard-uso` | Ver dashboard de uso (admin) | Negado (operador) |

A lista branca é aplicada no renderer (menu, rotas, botões) e no main (IPC handlers
verificam autorização). Se o recurso não está na lista, o handler retorna `FORBIDDEN` e a
UI não mostra o elemento.

### 5.2 Estados de uso (terminal)

O terminal exibe, para cada recurso em uso, o estado:

- **Disponível** — pode ser usado;
- **Em uso por você** — você está usando;
- **Em uso por outra pessoa** — com fila e tempo estimado ("Sua vez: aproximadamente 3 min");
- **Expirando** — sessão prestes a encerrar por inatividade;
- **Revogado** — permissão caiu; interface muda no ato;
- **Indisponível** — módulo desligado ou cofre bloqueado.

Estados de coleta (faixa viva) e estados de terminal (lista branca) são independentes: a
coleta pode estar em andamento (faixa viva) enquanto o terminal está disponível (lista
branca). O operador vê ambos.

### 5.3 Revogação visível e imediata

Se a permissão de um recurso cair (admin revoga, módulo desliga, cofre bloqueia), a
interface muda no ato:

- O recurso some do menu e da tela (não fica "desabilitado" com tooltip — some);
- Se o operador estava usando, a tela exibe "Seu acesso a este recurso foi revogado pelo
  administrador." e redireciona para a tela inicial;
- O estado é propagado por evento (`dfe:changed` ou canal dedicado), não apenas no
  próximo login.

### 5.4 Bloqueio de sessão por inatividade

Terminal compartilhado: após N minutos de inatividade (configurável, padrão 5 min), a
sessão é encerrada com "Sessão encerrada por inatividade." e a tela volta ao estado de
bloqueio (cofre bloqueado ou tela de login). Dados sensíveis (faixa viva, Central de
conferência) não ficam visíveis na tela bloqueada.

### 5.5 Acessibilidade e baixa fricção

- Fonte legível (mínimo 14 px), contraste WCAG 2.2 AA nos dois temas;
- Navegação por teclado (Tab, Enter, Esc) em todos os controles;
- Alvos de clique ≥ 44 px;
- Saída rápida (Esc fecha modal, Ctrl+L bloqueia sessão);
- `prefers-reduced-motion` desliga animações da faixa viva e da Central de conferência;
- Sem dependência de mouse para ações críticas (retomar captcha, reabrir mês).

---

## 6. Dashboard de uso (administrador)

### 6.1 O que aparece

O dashboard do administrador (rota `/admin/uso` ou aba em Configurações, visível apenas
com `dashboard-uso`) mostra, em tempo real:

- Ícone da máquina (identificador da estação, não do operador);
- Nome do usuário logado naquela máquina;
- Recurso em uso (nome do recurso, ex.: "Central de notas fiscais", "Coleta de saída —
  conferência");
- Estado (disponível, em uso, expirando, revogado);
- Tempo de uso (início e duração);
- Fila (quem está esperando e tempo estimado).

Atualização: por evento (push) + polling de 10 s como fallback. Dados retidos por 24 h
para análise de uso; depois agregados (contagens por recurso/dia) e anonimizados.

### 6.2 O que NÃO aparece

- Dados fiscais do cliente (chaves, valores, CNPJ de terceiro, XML);
- Conteúdo da faixa viva ou da Central de conferência;
- Histórico de consultas por operador (apenas contagens agregadas);
- Senhas, tokens, certificados, Bearer.

O dashboard monitora **uso de recurso**, não **conteúdo**. A distinção é a fronteira entre
monitoramento legítimo e vigilância disfarçada.

### 6.3 Quem vê

Apenas usuários com `dashboard-uso` (administrador). O operador comum não vê o dashboard
nem sabe que está sendo monitorado (além do aviso genérico de monitoramento de uso de
recurso na política/aceite).

### 6.4 Política e aceite

O monitoramento de uso de recurso deve estar previsto em política/aceite (Termos de Uso,
política de privacidade). O operador aceita, no primeiro login, que o uso de recursos
compartilhados é monitorado para fins de gestão de capacity e segurança. O aceite é
registrado na trilha de auditoria.

### 6.5 Privacidade

- Identificação por máquina + usuário, não por biometria ou comportamento;
- Sem captura de tela, sem keylogger, sem registro de cliques fora do app;
- Dados de uso não são correlacionados com dados fiscais;
- Retenção limitada (24 h detalhado, 90 dias agregado);
- Direito de acesso/exclusão conforme LGPD (Art. 18).

---

## 7. Critérios de aceite UX para coleta (prioridade máxima)

### 7.1 Coleta máxima sem atrapalhar

- [ ] A coleta roda automaticamente (worker tick 6 h, boot 60 s) sem intervenção do
      operador. Nenhum botão "Coletar" é o caminho principal.
- [ ] A faixa viva mostra a fase real de cada nota em coleta, atualizada em tempo real
      (polling 4 s apenas quando há documento em coleta).
- [ ] O operador não precisa abrir a Central de conferência para saber se a coleta está
      funcionando: a faixa viva basta.
- [ ] Coleta manual (Recuperar notas) é secundária e segue as mesmas regras de
      orçamento/lease/auditoria.
- [ ] A coleta nunca cria segunda sessão SIGA concorrente (lease de empresa).

### 7.2 Representação e estados

- [ ] Toda consulta exibe a empresa em nome da qual roda ("Consultando em nome de
      {empresa}").
- [ ] Estados de coleta (disponível, em coleta, bloqueado, requer humano, sem dados,
      erro, revogado) são visíveis e distintos.
- [ ] Erros mostram motivo em português e próxima tentativa, nunca código interno.
- [ ] Revogação (módulo desligado, cofre bloqueado, mandato caído) muda a interface no
      ato, não no próximo login.

### 7.3 Invisibilidade de sessões

- [ ] Sessões isoladas do SIGA não aparecem em `/sessions`, contadores ou toasts.
- [ ] Erros de sessão voltam como erro de coleta (motivo + próxima tentativa), não como
      "sessão não autenticada".
- [ ] Diálogos nativos do SIGA são dispensados automaticamente.
- [ ] Auditoria de sessão registra eventos com redaction (sem Bearer, cookie, chave).

### 7.4 Kiosk / terminal controlado

- [ ] Lista branca aplicada no renderer (menu, rotas, botões) e no main (IPC handlers).
- [ ] Recurso não autorizado não existe na UI (sem link, sem ícone, sem rota).
- [ ] Revogação muda a interface no ato e redireciona.
- [ ] Bloqueio por inatividade encerra sessão e oculta dados sensíveis.
- [ ] Acessibilidade: teclado, contraste AA, alvos ≥ 44 px, `prefers-reduced-motion`.

### 7.5 Dashboard de uso

- [ ] Dashboard mostra máquina, usuário, recurso, estado, tempo, fila.
- [ ] Dashboard não mostra dados fiscais, chaves, valores, CNPJ de terceiro.
- [ ] Apenas administrador vê o dashboard.
- [ ] Monitoramento previsto em política/aceite com registro na auditoria.
- [ ] Retenção limitada (24 h detalhado, 90 dias agregado).

### 7.6 Microcopy e privacidade

- [ ] Microcopy segue a tabela da seção 3.2.
- [ ] Nenhum texto ensina o óbvio ("clique aqui", "duplo clique").
- [ ] `PageHeader.description` em uma linha.
- [ ] Avisos funcionais/críticos preservados integralmente (segurança, auditoria, LGPD).
- [ ] Privacidade: identificação por máquina+usuário, sem captura de tela/keylogger,
      sem correlação com dados fiscais.

---

## 8. Fora de escopo

- Implementação de handlers/IPC novos ou alteração do fluxo técnico de coleta.
- Mudanças no orquestrador (ADR 0023) ou no worker SIGA.
- Exposição de papéis de usuário (modelo de RBAC completo) — apenas lista branca por
  recurso.
- Alterações visuais/emissivas no módulo NFS-e.

---

## 9. Referências

- [Fluxo de coleta de saída pelo SIGA](../../docs/FLUXO_COLETA_SAIDA_SIGA.md)
- [Módulo DF-e](../../knowledge/modulo-dfe.md)
- [Renderer e Telas](../../knowledge/renderer-telas.md)
- [Microcopy das Interfaces](../../knowledge/microcopy-interface.md)
- [Segurança e Cofre](../../knowledge/seguranca-e-cofre.md)
- [Orquestrador autônomo da coleta de saída](../../knowledge/orquestrador-coleta-saida.md)
- [Central de notas fiscais (raiz)](./dfe-central-raiz.md)
- [Status badges DF-e](./dfe-status-badges.md)
- [Toast e Worker sync DF-e](./dfe-toast-worker-sync.md)
- [Acessibilidade](../../design/accessibility-requirements.md)
- [ADR 0023 — Orquestrador autônomo](../../docs/adr/0023-orquestrador-autonomo-coleta-saida.md)
- [ADR 0024 — MCP server automação](../../docs/adr/0024-mcp-server-automacao.md)