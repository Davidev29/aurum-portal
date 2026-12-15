# UX do Módulo de Comunicação — proposta para incorporar ao plano v2.7

> **Substituído.** Proposta de UX datada de 30/11/2026 para o plano v2.7 (Telegram no MVP).
> Superada pelo [PLANO_V4_WHATSAPP_OFICIAL.md](PLANO_V4_WHATSAPP_OFICIAL.md); mantida como
> registro da decisão anterior.

- **Data:** 30/nov/2026
- **Status:** Proposta de UX/UI — insumo para `PLANO_IMPLEMENTACAO.md` v2.7 e ADR 0010 v2 (decisões do dono aplicadas: WhatsApp cadastrável no modal desde o MVP, bot envia código, consent_at na 1ª oferta, criar slots liberado)
- **Premissas:** `communicationModuleEnabled=false` por padrão; Telegram no MVP; WhatsApp só redirecionamento (MVP) até F4.1; PDF direto após consentimento (Q4); nuvem/LLM/grupos/áudio fora de escopo.
- **Ancoragem:** `DESIGN.md` v1.6 (tokens `--pv-*`), `docs/COLOR_SYSTEM.md`, `docs/motion-system.md`, `app-shell.tsx` (nav condicional), `notification-center.tsx` (**intocada**), `obligations-queries.ts` (React Query), `ui/*` (primitivos).

---

## 1. Princípios de UX do módulo

1. **Lista branca, não navegador livre.** O operador vê apenas clientes, canais e remetentes que o sistema reconhece. Não existe "abrir outro site", "Buscar número" ou campo livre para descobrir novos destinos. Remetente desconhecido é **quarentena**, nunca inbox (R14).
2. **Representação explícita em toda superfície de envio.** Cabeçalho fixo: *"Você está respondendo ao cliente **<nome>** pelo **Telegram** — esta ação será registrada."* O operador sabe que age em nome do escritório e que a ação entra na trilha.
3. **Dupla porta para entrega.** Canal `verified_at` **+** `consent_at` **+** `enabled`. Promover remetente libera **conversa**, **não** libera **entrega** (R11). A UI nunca esconde essa distinção — há texto para isso em canais e quarentena.
4. **Nenhum estado sem próximo passo.** Todo estado da fila tem uma ação primária visível e um detalhe secundário. `attention`, `dead` e falhas geram notificação nativa; nunca "botão cinza sem explicação".
5. **Append-only, sem arrependimento invisível.** Operador não apaga mensagem: marca como lida, arquiva a conversa ou envia uma **nova** mensagem em resposta. Correção de template gera versão nova + restauração auditada — nunca `edited_at`.
6. **Notificação é sinal, não conteúdo.** A notificação nativa traz remetente + natureza ("Nova mensagem de Cliente X", "Entrega precisa de atenção"). Sem corpo, protocolo, valor, valor extraído ou caminho. Clique abre conversa/fila. A Central de Avisos do cabeçalho **permanece como está**; eventos de comunicação não entram nela.
7. **Terminal controlado: teclado primeiro, destrutivo com confirmação.** `Ctrl+Enter` envia; `Escape` fecha diálogo e devolve foco; anel de foco lavanda nunca é removido; revogar, arquivar, reofertar, restaurar e aprovar pedem confirmação quando o efeito sai do app.

### Comportamento com a flag desligada (opt-in real)

| Aspecto | `communicationModuleEnabled = false` |
|---|---|
| Menu | Nenhum item "Comunicação" — mesmo mecanismo de `filesEnabled` em `app-shell.tsx` |
| Rotas | `/comunicacao/*` não monta queries, não assina eventos IPC, não faz `fetch` |
| Deep link/bookmark | Tela única "Comunicação desligada" + botão "Ativar em Configurações" (FL6); nenhum dado carregado |
| Backend | Dispatcher parado; fila preservada; inbound descartado com auditoria |
| Header | `<NotificationCenter />` intacto; nenhum badge novo de comunicação |
| Configurações | Switch "Comunicação com clientes" (default off) na seção nova, sem expor tokens |

> Regra de ouro: com a flag off, o app se comporta **bit a bit como hoje**.

### Jornada do colaborador (operador)

1. Abre o app → vê item **Comunicação** na seção Trabalho (depois de Arquivos) com contador de não lidos quando > 0.
2. Entra na **Caixa de entrada** → lê nome do cliente, provider, trecho, intenção/urgência da triagem e `unread_count`.
3. Abre a conversa → vê o vínculo explícito no cabeçalho; lê thread; escreve; `Ctrl+Enter` envia com `clientMessageId` implícito.
4. Recebe notificação nativa (janela não focada) → clica → app foca, abre a conversa/fila correta, sem conteúdo no alerta.
5. Vai à **Fila de entregas** → executa a ação do estado (`Aprovar`, `Vincular canal`, `Reofertar`, `Reenviar`, `Ver detalhe`).
6. Se precisar mudar o que é enviado, abre a **Central de mensagens**, edita, prévia, salva (nova versão + auditoria) e testa no chat de homologação.

### Jornada do administrador (configuração e Governo do módulo)

1. Em **Configurações → Comunicação com clientes**, liga o módulo e ajusta "revisar antes de enviar" (default **true** nas primeiras semanas), triagem, auto-reply (≥ 0,85), endpoint HTTPS do n8n e retenção (90 dias).
2. Em **Provedor**, digita o token uma vez (entrada transiente) e roda **Testar conexão**.
3. Em **Canais**, cadastra/verifica canais; vê claramente "verificado, mas sem consentimento de envio".
4. Na **Central de mensagens**, revisa os 7 slots, controla `approval_status`, restaura versões e coordena a aprovação do template pela Meta (externa ao app).
5. Acompanha exceções pela fila e pelas notificações nativas; nada de dashboard de vigilância nesta versão (ver § "Privacidade").

---

## 2. Arquitetura de informação

### Rotas propostas

| Rota | Superfície | `AppShell` |
|---|---|---|
| `/comunicacao` | **Inbox + painel de conversa** (split) | `fullHeight` |
| `/comunicacao/entregas` | **Fila de entregas** | normal (tabela) |
| `/comunicacao/canais` | **Canais do cliente** (cadastro/verificação/revogação) | normal |
| `/comunicacao/quarentena` | **Remetentes pendentes** | normal |
| `/comunicacao/mensagens` | **Central de mensagens** | normal |
| `/comunicacao/configuracao` | **Provedor + triagem** (casa única da config do módulo) | normal |
| `/settings` → Seção "Comunicação com clientes" | Somente o switch global `communicationModuleEnabled` + link profundo para `/comunicacao/configuracao` | existente |

**Nav:** em `navigation`, seção **Trabalho**, item inserido **depois de Arquivos**:

```
Operação:  Acessos · Clientes · Obrigações · Certificados
Trabalho:  Assinatura digital · Sessões · [Arquivos se filesModuleEnabled]
           · [Comunicação se communicationModuleEnabled]   ← ícone MessageSquareText
Sistema:   Auditoria · Configurações
```

- Implementação idêntica ao molde `filesNavItem`: `const communicationNavItem = { href: '/comunicacao', label: 'Comunicação', icon: MessageSquareText }`, filtrado por `settings?.communicationModuleEnabled === true`. Arquivos e Notificações não são tocados.
- `isActive()` já usa `startsWith`, então o item fica ativo em todas as sub-rotas e o breadcrumb do header mostra "Comunicação" automaticamente.
- **Badge de não lidos no item do menu:** pill pequena com `--pv-accent-solid`/`--pv-on-accent`, só quando `unread > 0`; no rail 76px vira bolinha `aria-hidden`, com a contagem no `aria-label`. Não conflita com o badge de sessões (`--pv-success-solid`).

**Sub-navegação dentro de `/comunicacao`:** barra de abas no padrão Radix do repo (lista `--pv-panel-2`, aba ativa `--pv-panel` + `ring-1`, `pv-pressable`), com `overflow-x-auto` abaixo de `lg`:

```
[ Caixa de entrada ] [ Fila de entregas · 3 ] [ Canais ] [ Quarentena · 2 ] [ Central de mensagens ] [ Configuração ]
```

A contagem da fila usa `--pv-warning` quando há `review`/`attention`/`dead`; contagem zero some.

**Realtime:** um único hook `useCommsInvalidate()` assina `comms:messages:new`, `comms:deliveries:changed`, `comms:consent:changed`, `comms:templates:changed`, `comms:conversations:changed` e invalida só as chaves afetadas (`['comms','conversations']`, `['comms','messages',id]`, `['comms','deliveries']`, `['comms','templates']`). Segue o padrão `useObligationsInvalidate()`. Nunca refetch em cada tecla; montar inscrição só com a flag ligada.

---

## 3. As sete superfícies

### 3.1 Inbox

**Objetivo:** responder ao cliente sem sair da lista branca, com triagem visível e zero mistério sobre vínculo.

```
┌ PageHeader: Caixa de entrada        [Marcar lidas] [Fila de entregas →] ┐
│ Toolbar: [Buscar cliente…] [Status: Abertas ▾] [Só não lidas ☐]          │
├───────────────────────────────┬─────────────────────────────────────────┤
│ ● Cliente X         Telegram  │ Cliente X · Telegram · vínculo OK       │
│   "Perguntou sobre a entrega" │ [Intenção: Status] [Urgência: Alta]     │
│   [Status] [Alta]  10:42   (3)│ ── thread ───────────────────────────── │
│ ○ Cliente Y         Telegram  │ ... mensagens ...                       │
│   "Confirmou recebimento"     │ ── composer ─────────────────────────── │
│   [Dúvida] [Normal] 09:18     │ [ Escreva a resposta…        ]          │
│                               │ [Enviar ⏎]  [Arquivar] [Marcar lido]   │
└───────────────────────────────┴─────────────────────────────────────────┘
```

**Estados**
- **Vazio:** `EmptyState` — *"Nenhuma conversa aberta."* / *"Mensagens de clientes reconhecidos aparecem aqui. Remetentes desconhecidos ficam em Quarentena."* Ação: "Ver quarentena".
- **Carregando:** `ScreenSkeleton variant="detail"` (split lista + painel). Cache quente vence skeleton.
- **Erro:** `Alert variant="danger"` acima da lista + "Tentar novamente"; erro mapeado (§5), sem stack trace.
- **Sucesso:** lista ordenada por `last_message_at DESC`; não lidas com fundo `--pv-accent-soft`/40 e pill de contagem.

**Ações** — primária: abrir conversa; secundárias: marcar lido, arquivar, filtrar, abrir quarentena/fila.
**Microcopy:** *"Não lidas primeiro. Arquivar não apaga o histórico."* · *"Conversa marcada como lida."*
**A11y/foco:** lista é `<ul><li><button>` com `aria-current` na selecionada; `aria-label` do item = `Cliente X, Telegram, 3 não lidas, última mensagem às 10:42`; abrir conversa move foco ao composer; nova mensagem incrementa `aria-live="polite"` discreto ("1 nova mensagem em Cliente X"), sem roubar foco.

### 3.2 Painel de conversa

**Objetivo:** responder com autoria registrada, sem apagar histórico e sem responder sem vínculo.

```
┌─────────────────────────────────────────────────────────────────────┐
│ Cliente X · Telegram · vínculo confirmado      [Arquivar] [⋮]        │
│ "Você está respondendo ao cliente X. Ação registrada."              │
│ ─────────────────────────────────────────────────────────────────── │
│ 10:31  Cliente  💬 Perguntou sobre a entrega          [in]           │
│ 10:32  Triagem  ⚑ Intenção: Status · Alta            [system]       │
│ 10:42  Você     ✓ Resposta enviada                   [out]           │
│ 10:43  Sistema  📄 Documento · 12/2026 · 1,2 MB      [out]           │
│ ─────────────────────────────────────────────────────────────────── │
│ [ Esta resposta será registrada com seu usuário, o cliente e o horário. ]│
│ [ Escreva…                                              Ctrl+Enter ] │
│ [ Enviar ]  [Anexar documento via fluxo de entrega →]                │
└─────────────────────────────────────────────────────────────────────┘
```

**Estados**
- **Vazio (sem mensagens):** *"Esta conversa ainda não tem mensagens."*
- **Sem vínculo:** composer desabilitado com aviso persistente — *"Vincule esta conversa a um cliente antes de responder."* + botão "Vincular cliente" (diálogo).
- **Carregando:** `ScreenSkeleton variant="detail"`; **Erro:** Alert + nova tentativa.
- **Enviando:** status `pending` → `sending` → `sent` na própria bolha; **Falha:** `failed` + código legível + "Tentar novamente" (reusa o **mesmo** `clientMessageId`).

**Ações** — primária: Enviar; secundárias: marcar lido, arquivar, vincular cliente, abrir fila do cliente.
**Microcopy:** *"Enviado."* · *"Aguardando o provider…"* · *"Não foi possível enviar: {mensagem legível}. Tente novamente — evitamos duplicar a mensagem."* · *"Arquivada. O histórico continua disponível no filtro Arquivadas."*
**A11y/foco:** `aria-live="polite"` só na linha de status do envio (não no thread inteiro); `Ctrl+Enter` envia; foco permanece no composer após enviar; botão desabilitado desde o primeiro clique até status terminal (anti duplo clique); documentos são botões com `aria-label="Documento de 12/2026, 1,2 MB — abrir detalhe"`, nunca link de caminho.

### 3.3 Fila de entregas

**Objetivo:** nenhum job parado sem saída; cada estado diz o que fazer.

```
┌ PageHeader: Fila de entregas   [3 exigem ação]   [Atualizado agora] ┐
│ Toolbar: [Cliente ▾] [Estado ▾] [Só exigem ação ✓] [Buscar…]        │
│ Cliente      Obrigação / Competência   Estado        Prazo   Ação   │
│ Cliente X    DAS / 12-2026             Aprovar       —       [Aprovar]│
│ Cliente Y    ISS / 12-2026             Aguardando    até 18h [Detalhe]│
│ Cliente Z    GPS / 11-2026             Atenção       —       [Vincular]│
│ Cliente W    DAS / 11-2026             Falhou        —       [Reenviar]│
└─────────────────────────────────────────────────────────────────────┘
```

**Estados**
- **Vazio:** *"Nenhuma entrega na fila."* / *"Ao protocolar e dar baixa em documentos, a entrega aparece aqui."*
- **Vazio por filtro:** *"Nenhuma entrega com este filtro."* + "Limpar filtros".
- **Carregando:** `ScreenSkeleton variant="table"`; **Erro:** Alert + retry; **Sucesso:** linhas com badge de estado e CTA.
- **Atenção/dead:** destaque `--pv-warning-soft`/`--pv-danger-soft`, nunca só cor — ícone + texto + ação.

**Ações** — ver matriz §4. Ações são botões reais na célula "Ação", não clique surpresa na linha.
**Microcopy:** *"Aguardando sua aprovação. Nada será enviado até você confirmar."* · *"O cliente tem até 18h para responder. Nenhum documento foi enviado ainda."* · *"Precisa de atenção: {motivo legível}."*
**A11y/foco:** `aria-label` do botão inclui cliente + ação (`"Aprovar envio para Cliente X"`); filtros são `<label>` associados; após uma ação, foco vai para o próximo botão da mesma linha ou para o topo da tabela se a linha sair do filtro; `aria-live` anuncia "Fila atualizada: 2 ações pendentes".

### 3.4 Canais do cliente

**Objetivo:** cadastrar, verificar, testar e revogar canais — com consentimento e verificação como conceitos distintos. **Entrada primária no modal do cliente (v2.6); `/comunicacao/canais` é a visão operacional.**

**3.4a Seção "Contatos de entrega" no modal do cliente (v2.6 — exigência do dono)**

Dentro de `ClientFormDialog` (novo + edição) e do detalhe do cliente, abaixo de e-mail/telefone, seção própria só com `communicationModuleEnabled=true` (v2.7: **Telegram + WhatsApp desde o MVP**; WhatsApp sem relay só cadastra e vai para quarentena, sem envio até F4.1):

```
┌ Contatos de entrega ─ Telegram/WhatsApp para envio automático ──────┐
│ Telegram  @contabilidade_x   ✓ Verificado   ⓘ Sem consentimento      │
│           [Verificar] [Reenviar código] [Testar] [Revogar]           │
│ WhatsApp  +55…8899           ⏳ Aguardando código (expira 24h, bot enviou)│
│           [Verificar]                                            │
│ [+ Adicionar contato]  "Sem canal verificado, a entrega vai para Atenção."│
└──────────────────────────────────────────────────────────────────────┘
```

- Reusa `comms:channels:*`; `clientId` vem do cliente aberto (sem seletor de cliente).
- **Verificação (v2.7 — bot envia):** ao salvar/reenviar, o Main envia o código de 6 dígitos ao `external_id` via provider; o operador confirma com o cliente e digita em Verificar. Falha de envio mantém não-verificado.
- **Consentimento (v2.7):** `consent_at` é preenchido no primeiro "sim" à oferta; sem passo extra no modal.
- Sem canal elegível: aviso inline *"Este cliente ainda não tem canal de entrega. Documentos protocolados ficarão em Atenção até você cadastrar e verificar."*
- Flag off: seção some por completo, sem hooks nem eventos.
- Validação: mesma do §8 (6 dígitos, 24h, 3 tentativas, motivo de revogação obrigatório).

**3.4b Visão operacional `/comunicacao/canais`**

```
┌ PageHeader: Canais do cliente                      [+ Novo canal] ┐
│ Cliente X  Telegram  @contabilidade_x   ✓ Verificado   ⓘ Sem consentimento de envio │
│            [Testar conexão] [Revogar]                                              │
│ Cliente Y  Telegram  @cliente_y         ⏳ Aguardando código (expira 24h)           │
│            [Verificar] [Reenviar cadastro]                                         │
└────────────────────────────────────────────────────────────────────┘

Diálogo (linear): 1 Cliente ▾ → 2 Provider ▾ → 3 ID externo → 4 Código (6 dígitos)
                  5 [Verificar] → 6 [Testar conexão] → [Concluir]
```

**Estados**
- **Vazio:** *"Nenhum canal cadastrado."* / *"Canais são a lista branca de envio. Um canal verificado ainda precisa do consentimento do cliente para receber documentos."*
- **Carregando:** `ScreenSkeleton variant="list"`; **Erro:** Alert + retry.
- **Verificação:** sucesso → badge "Verificado" + `pv-anim-check-pop`; expirado → *"O código expirou. Refaça o cadastro do canal para gerar outro."*; tentativas esgotadas → *"Código inválido. Refaça o cadastro do canal."*
- **Revogado:** linha com `--pv-faint`, motivo visível, sem ações de envio.

**Ações** — primária: Novo canal / Verificar; secundárias: Testar conexão, Revogar (com motivo obrigatório + confirmação).
**Microcopy:** *"O código expira em 24 h e aceita até 3 tentativas."* · *"Canal verificado. O cliente ainda não autorizou o envio de documentos."* · *"Revogar este canal? Entregas em voo serão marcadas como 'Atenção'."* · *"Conexão OK: o bot respondeu."* / *"Falha: {código legível}."*
**A11y/foco:** foco no primeiro campo ao abrir; `inputMode="numeric"` + `autocomplete="one-time-code"`; `role="alert"` no erro de código; focus trap + `Escape` devolve foco ao gatilho; diálogo destrutivo usa `AlertDialog`.

### 3.5 Remetentes pendentes (quarentena)

**Objetivo:** dar destino humano a desconhecidos sem poluir a inbox.

```
┌ PageHeader: Remetentes pendentes · 2 [Regra: 1 auto-resposta / 24 h] ┐
│ Telegram · @joao_123  1ª mensagem 10:12  2 mensagens  [Vincular a cliente]│
│ "Auto-resposta enviada às 10:13"                      [Ver mensagens]   │
│ WhatsApp · 55…8899    1ª mensagem 09:40  1 mensagem   [Vincular a cliente]│
│ "Sem auto-resposta (WhatsApp só redireciona)"         [Ver mensagens]   │
└──────────────────────────────────────────────────────────────────────┘
```

**Estados**
- **Vazio:** *"Nenhum remetente desconhecido."* / *"Mensagens fora da lista branca ficam aqui, nunca na caixa de entrada."*
- **Carregando:** `ScreenSkeleton variant="list"`; **Erro:** Alert + retry; **Sucesso:** linha com provider, externalId parcial, contagem e status da auto-resposta.

**Ações** — primária: Vincular a cliente (diálogo com busca/seleção + confirmação "Reconheço este remetente como Cliente X"); secundária: Ver mensagens.
**Microcopy:** *"Este remetente não está na lista de clientes. Responderemos uma única vez em 24 h."* · *"Ao vincular, a conversa será liberada. O envio de documentos ainda exigirá canal verificado e consentimento."*
**A11y/foco:** `aria-label` com provider e identificador parcial; nunca expor número completo em tooltip; diálogo de vínculo exige seleção antes de habilitar "Vincular".

### 3.6 Configurações do provedor e da triagem

**Objetivo:** ligar o provider, testar, e ajustar triagem com dependências explícitas.

```
┌ PageHeader: Comunicação — provedor e triagem      [Voltar para /comunicacao] ┐
│ Provedor                                                                   │
│  Telegram  Token: [••••••••••••••••]  [Trocar token]   [Testar conexão]     │
│  "Configurado em 28/11/2026 · não é possível consultar o token depois."    │
│  WhatsApp  (F4.1)  [Token...] [Testar conexão]  Status da Meta: pending    │
│ Triagem                                                                    │
│  [x] Triagem ativa      [ ] Auto-resposta (mín. 0,85 de confiança)         │
│  Endpoint n8n: [https://n8n.exemplo.com/webhook]   [Testar conexão]       │
│ Revisão e retenção                                                         │
│  [x] Revisar antes de enviar (recomendado nas primeiras semanas)           │
│  Retenção: [90] dias     [ ] Mostrar trecho na notificação (desaconselhado)│
└───────────────────────────────────────────────────────────────────────────┘
```

**Estados**
- **Carregando:** `ScreenSkeleton variant="settings"`; **Erro:** Alert + retry.
- **Sem credencial:** campo vazio + *"Nenhum token configurado. Nenhuma mensagem será enviada."*
- **Test connection:** inline `Verificando…` → "Conexão OK" (`--pv-success`) ou "Falha: {código legível}" (`--pv-danger`). Nunca toasts duplicados.
- **Sucesso:** "Configuração salva." com `aria-live`.

**Ações** — primária: Salvar; secundárias: Testar conexão, Trocar token.
**Microcopy:** *"O token aparece apenas neste momento. Depois de salvo, não poderá ser consultado — apenas trocado."* · *"Auto-resposta exige triagem ativa e confiança ≥ 0,85."* · *"Endpoint precisa começar com https://."* · *"Com revisão ativa, nenhuma oferta sai sem sua aprovação."*
**A11y/foco:** switches desabilitados sempre acompanhados de texto explicativo (nunca desabilitado mudo); campo de token com `type="password"`, `autocomplete="off"` e **nunca** hidratado de volta pelo renderer; status de teste em `aria-live="polite"`.

### 3.7 Central de mensagens (visão geral — especificação completa na §6)

**Objetivo:** editar os textos enviados ao cliente sem tocar no código, com prévia, versão e aprovação.

```
┌ PageHeader: Central de mensagens        [7 slots · 1 aguardando Meta] ┐
│ ┌ Lista de slots ──────────┐ ┌ Editor + prévia ───────────────────────┐ │
│ │ Oferta de entrega     v4 │ │ Corpo: [...........................] │ │
│ │ Agradecimento         v2 │ │ [Inserir variável ▾] [Prévia ao vivo] │ │
│ │ Recusa informada      v1 │ │ Prévia: "Olá, Maria. O escritório..." │ │
│ │ Lembrete              v3 │ │ [Salvar versão] [Histórico] [Testar]  │ │
│ │ Auto-resposta         v1 │ │ Estado: ✓ Aprovado / ⏳ Meta pending  │ │
│ │ Fallback de triagem   v1 │ └───────────────────────────────────────┘ │
│ │ Redirecionamento      v2 │                                          │
│ └──────────────────────────┘                                          │
└───────────────────────────────────────────────────────────────────────┘
```

**Estados:** vazio impossível (slots semeados em F1; se faltar, Alert de integridade + "Não é possível enviar"); carregando `ScreenSkeleton variant="detail"`; erro de validação inline; sucesso "Versão N salva e registrada na auditoria."
**Ações:** primária Salvar versão; secundárias Inserir variável, Testar mensagem, Histórico/Restaurar.
**Microcopy:** *"Esta mensagem será enviada ao cliente pelo provider. O texto efetivamente enviado fica registrado."* · *"Nunca use protocolo, valor, CPF/CNPJ ou caminho de arquivo."*
**A11y/foco:** lista de slots como `<nav>` de botões com `aria-current`; inserir variável via `DropdownMenu` com foco preservado no textarea e cursor restaurado após inserção; erros `role="alert"` ancorados no campo; prévia em região `aria-live="off"` (evita leitura a cada tecla) com botão "Ler prévia" opcional.

---

## 4. Matriz estado → ação da fila de entregas

| # | Estado | O que a UI diz | Ação primária (IPC) | Ação secundária | Notificação nativa |
|---|---|---|---|---|---|
| 1 | `queued` | "Na fila. Ainda nada foi enviado ao cliente." | **Ver detalhe** (linha do tempo) | Abrir conversa do cliente | Não |
| 2 | `review` | "Aguardando sua aprovação. Nada sai sem você." | **Aprovar envio** (`approve`, confirmação) | Ver rascunho da mensagem (`templates:preview`) | Não |
| 3 | `offering` | "Pergunta enviada. Aguardando resposta." | **Ver detalhe** (mostra oferta + expiração) | Abrir conversa | Não |
| 4 | `awaiting_consent` | "Aguardando o 'sim' até {prazo}. Nenhum documento enviado." | **Ver detalhe** | Registrar recusa informada (`decline`) | Não |
| 5 | `sending` | "Enviando… (o sistema tenta novamente se falhar)." | **Acompanhar detalhe** | — | Não |
| 6 | `sent` | "Enviado e registrado. O provedor aceitou o envio." | **Abrir conversa** (mensagem `kind='document'`) | Ver detalhe do job | Sim (confirmação) |
| 7 | `failed` | "Falha: {erro legível}. Tentativas: n/5." | **Reenviar** (`retry`) | Ver detalhe do erro | Sim |
| 8 | `dead` | "Esgotamos 5 tentativas. Nada mais será tentado automaticamente." | **Nova tentativa** (`retry`, confirmação) | Ver detalhe | **Sim (sempre)** |
| 9 | `declined` | "O cliente recusou. Nada foi enviado." | **Ver detalhe** (registro da recusa) | Reofertar (`offer`, só se o cliente pediu) | Sim |
| 10 | `expired` | "O prazo de 24 h terminou sem resposta." | **Reofertar** (`offer`, confirmação — envia nova mensagem) | Ver detalhe | Sim |
| 11 | `attention` | "Precisa de atenção: {motivo}." | Depende do motivo (abaixo) | Ver detalhe | **Sim (sempre)** |

**Ação primária de `attention` por motivo (a UI escolhe pelo `last_error_code`):**

| Motivo | CTA primária | IPC |
|---|---|---|
| Sem canal verificado / canal revogado em voo | **Vincular canal** (lista filtrada de canais `verified_at + consent_at + enabled`) | `linkChannel` |
| Arquivo indisponível (purga/divergência de hash) | **Ver detalhe** + orientação "O documento original não está mais disponível; gere novo arquivo e protocole novamente." | — (sem envio) |
| Falha de renderização do template | **Corrigir mensagem** (abre Central no slot) | `templates:update` |
| Template WhatsApp `pending` | **Aguardar aprovação da Meta** (CTA desabilitado com explicação; fail-closed no Main) | — |

**Regras da matriz:** (a) `review → queued` só via `approve`; (b) `attention → queued` exige canal verificado (R11); (c) nenhum "reenviar" em `sent`; (d) `declined`/`expired` nunca disparam PDF automático; (e) todas as ações desabilitam o botão no primeiro clique até o evento `comms:deliveries:changed` confirmar o novo estado.

---

## 5. Proposta visual alinhada aos tokens `--pv-*`

### Hierarquia de urgência

| Urgência / estado | Tratamento | Token |
|---|---|---|
| Alta | Badge `--pv-warning-soft` + texto `--pv-warning` **bold** + ícone `AlertTriangle` | `--pv-warning`, `--pv-warning-soft`, `--pv-warning-border` |
| Normal | Badge `--pv-info-soft` + `--pv-info`, peso 600 | `--pv-info`, `--pv-info-soft` |
| Baixa | **Texto quiet**, sem badge (regra "badges só para o que pede atenção") | `--pv-faint` |
| Não lido | Pill de contagem `--pv-accent-solid` + `--pv-on-accent`; linha com `--pv-accent-soft`/40 | `--pv-accent-solid`, `--pv-accent-soft` |
| Atenção / dead | Tint `--pv-warning-soft` / `--pv-danger-soft` + **borda + ícone + texto** (nunca só cor) | `--pv-danger`, `--pv-danger-soft`, `--pv-danger-border` |

> Urgência alta usa **warning**, não danger: é atenção, não destruição. Vermelho fica reservado a falha/revogação.

### Badges de origem (`messages.origin`)

| Origem | Badge | Ícone Lucide |
|---|---|---|
| `system` (esteira) | `--pv-info-soft` / `--pv-info` | `Server` |
| `operator` (humano) | `--pv-accent-soft` / `--pv-accent` | `UserRound` |
| `triage` | `--pv-triage-soft` / `--pv-accent-2` (teal terciário) | `Filter` |

**Tokens novos propostos (aliases — sem hex novo, funcionam nos dois temas):**
```
--pv-triage-soft:   color-mix(in srgb, var(--pv-accent-2) 12%, transparent)
--pv-triage-border: color-mix(in srgb, var(--pv-accent-2) 30%, transparent)
--pv-thread-in:     var(--pv-panel-2)      /* alias semântico, não cor nova */
--pv-thread-out:    var(--pv-accent-soft)  /* alias semântico, não cor nova */
```
Mesmo padrão já usado pelo `StatCard` (`tone="teal"`). Se o time preferir zero token novo, usar diretamente o `color-mix` do `StatCard` — a proposta não depende de nova paleta.

### Direção, status e tipo

- `in`: bolha à esquerda, fundo `--pv-thread-in`, texto `--pv-text`; `out`: à direita, fundo `--pv-thread-out`; sem borda pesada.
- Status: `pending` = ponto `--pv-warning` + "Aguardando"; `sending` = texto "Enviando…" (sem spinner novo, respeita reduced motion); `sent` = `Check` --pv-success com `pv-anim-check-pop`; `failed` = `--pv-danger` + "Falhou" + código legível.
- **Documento vs texto:** documento é um mini-card com `FileText` em chip `--pv-accent-soft`, linha "Documento · {competencia} · {tamanho}", extensão em `--pv-faint`; **nunca caminho de arquivo**, nunca Protocolo/valor no caption. Texto é bolha simples. Clicar abre detalhe do job, não abre o arquivo local a partir do chat (evita "navegação livre" e vazamento de caminho).

### Empty states

Todos usam `EmptyState` (borda tracejada + chip accent-soft + `pv-anim-slide-up`), com ícones Lucide: `Inbox`, `ListFilter`, `Radio`, `UserRoundSearch`, `MessageSquareText`. Textos na §3.

### Motion

Reaproveitar `pv-page-transition`, `pv-stagger` (listas), `pv-anim-slide-up` (painéis), `pv-anim-check-pop` (verificação/envio), `pv-live-dot` (fila ao vivo), `pv-pressable` (abas). Nenhum keyframe novo; nenhuma animação acima de 380 ms; `prefers-reduced-motion` já zera tudo. **Sem** "pulse" avulso em job `sending` — status textual é mais legível e mais acessível.

### Dicionário de erros legíveis (renderer nunca mostra stack trace)

> v2.5: o Main persiste `last_error_code`/`provider_error_code` em `snake_lower` (`channel_unverified`, …); o renderer converte via `toUiCode()` para o código abaixo antes de traduzir. Mesma semântica, só caixa diferente.

| Código | Texto para o operador |
|---|---|
| `AUTH_INVALID` | "Token inválido ou revogado. Atualize a credencial do provedor." |
| `RATE_LIMIT` | "O provedor limitou os envios. Nova tentativa automática em {minutos} min." |
| `CHANNEL_UNVERIFIED` | "O canal ainda não foi verificado." |
| `CONSENT_REQUIRED` | "O cliente ainda não autorizou o envio de documentos." |
| `FILE_UNAVAILABLE` | "O documento original não está mais disponível." |
| `TEMPLATE_PENDING` | "Texto aguardando aprovação da Meta. Nada será enviado." |
| `TEMPLATE_INVALID` | "Texto inválido. Corrija na Central de mensagens." |
| `NETWORK_OFFLINE` | "Sem conexão com o provedor. A entrega será retomada automaticamente." |

### Privacidade (pontos explícitos na UI)

- Toda superfície de envio repete: *"Esta mensagem será registrada com seu usuário, o cliente e o horário."*
- Canais mostram "verificado" e "consentimento" como **dois** estados separados.
- Notificação nativa: **sem** conteúdo/protocolo/valor/caminho; só remetente + natureza.
- Não propomos dashboard de monitoramento nesta versão. Se o dono pedir, ele deve mostrar apenas ícone da máquina, usuário e **nome do recurso**, atualizado via eventos IPC, previsto em política/aceite — **nunca** dados fiscais do cliente; nada de "vigilância disfarçada".

---

## 6. Especificação detalhada — Central de mensagens

### 6.1 Os 7 slots e o texto padrão sugerido

| `key` | Texto padrão (pt-BR) | Variáveis usadas | Restrição de link |
|---|---|---|---|
| `delivery.offer` | "Olá, {{cliente}}. O escritório {{escritorio}} preparou documentos de {{obrigacao}} ({{competencia}}). Quer receber aqui? Responda apenas 'sim' ou 'não'." | cliente, escritorio, obrigacao, competencia | Permite `{{link_bot}}` (mas não é necessário no MVP) |
| `consent.thanks` | "Recebido, {{cliente}}. Enviamos os documentos de {{obrigacao}} ({{competencia}}). Se algo parecer estranho, fale com o {{escritorio}}." | cliente, obrigacao, competencia, escritorio | **Sem link** além de `{{link_bot}}` |
| `consent.declined_ack` | "Tudo bem, {{cliente}}. Não enviamos nada. Se mudar de ideia, responda a esta mensagem até {{prazo}}." | cliente, prazo | **Sem link** |
| `consent.reminder` | "Olá, {{cliente}}. Ainda quer receber os documentos de {{obrigacao}} ({{competencia}}) do {{escritorio}}? Responda 'sim' ou 'não' até {{prazo}}." | cliente, obrigacao, competencia, escritorio, prazo | **Sem link** |
| `unknown.sender.auto_reply` | "Olá. Este é o atendimento do {{escritorio}}. Não reconhecemos seu contato ainda. Informe seu nome para direcionarmos." | escritorio | **Sem link** |
| `triage.fallback` | "Obrigado, {{cliente}}. Encaminhamos sua mensagem sobre {{obrigacao}} a uma pessoa do {{escritorio}}. Responderemos em breve." | cliente, obrigacao, escritorio | **Sem link** |
| `whatsapp.redirect` | "Olá! Atendemos pelo Telegram. Fale com o {{escritorio}} aqui: {{link_bot}}." | escritorio, link_bot | **`{{link_bot}}` obrigatório** |

**Variáveis permitidas (botão "Inserir variável"):** `{{cliente}}`, `{{obrigacao}}`, `{{competencia}}`, `{{escritorio}}`, `{{link_bot}}`, `{{prazo}}`.
**Proibidas (bloqueio na gravação):** `{{protocolo}}`, `{{valor}}`, `{{cpf}}`, `{{cnpj}}`, `{{caminho}}`, `{{arquivo}}` e qualquer outro `{{token}}`.
**Dados de exemplo da prévia:** cliente "Maria Silva", obrigação "DAS", competência "12/2026", escritório "AurumBit Contábil", link_bot "https://t.me/exemplo_bot", prazo "18/12/2026 às 18h".

### 6.2 Layout editor + prévia ao vivo

```
┌──────────────────────────────┬──────────────────────────────────────────┐
│ SLOTS (7)                    │ EDIÇÃO — delivery.offer        v4        │
│ • Oferta de entrega      v4  │ Estado: ✓ Aprovado  · Canal: Telegram    │
│ • Agradecimento          v2  │ ┌──────────────────────────────────────┐ │
│ • Recusa informada       v1  │ │ Olá, {{cliente}}. O escritório ...   │ │
│ • Lembrete               v3  │ │                                      │ │
│ • Auto-resposta          v1  │ │ 312 / 4096 caracteres                │ │
│ • Fallback de triagem    v1  │ └──────────────────────────────────────┘ │
│ • Redirecionamento       v2  │ [Inserir variável ▾]  [Limpar]          │
│                              │ ── PRÉVIA AO VIVO (dados de exemplo) ── │
│ [Mostrar apenas pendentes]   │ Olá, Maria Silva. O escritório AurumBit │
│                              │ Contábil preparou documentos de DAS...  │
│                              │ ⚠ Nenhum dado real é exibido na prévia  │
│                              │ [Salvar versão] [Histórico] [Testar]     │
└──────────────────────────────┴──────────────────────────────────────────┘
```

- A prévia usa `comms:templates:preview` (**sem envio**) e dados de exemplo fixos; rotular sempre "dados de exemplo".
- Inserir variável preserva a posição do cursor: abrir `DropdownMenu`, inserir no textarea, devolver foco ao textarea com cursor após o token.
- Contador de caracteres por canal (Telegram 4096); aviso aos 90%; bloqueio acima do limite.
- Slots com `approval_status='pending'` ou `'rejected'` ganham badge `--pv-warning` / `--pv-danger` na lista, com texto "Aguardando Meta" / "Rejeitado pela Meta".

### 6.3 Fluxo salvar → versionar → auditar → restaurar

1. Operador edita → front valida (§8) → botão "Salvar versão" habilitado.
2. `comms:templates:update` → Main valida de novo (fronteira de confiança), grava `message_templates`, incrementa `version`, insere linha em `message_template_versions` (`changed_by`, `outcome`) e grava `message_template.updated` na **cadeia encadeada** (`appendCommunicationAuditEvent`, nunca `appendAuditEvent`).
3. Broadcast `comms:templates:changed` → React Query invalida `['comms','templates']` e `['comms','templates',key]`; toast: *"Versão 5 salva e registrada na auditoria."*
4. **Histórico** (`comms:templates:history`): tabela `Versão | Alterado em | Por | Resultado | [Restaurar]`. A versão ativa tem badge `--pv-success`.
5. **Restaurar** abre `AlertDialog`: *"Restaurar a versão 3? A versão atual vira uma nova versão. Nada será apagado."* → `comms:templates:restore` → nova versão (não reusa número) + evento `message_template.restored`. **Nunca** aparece "excluir versão".
6. Falha de renderização em tempo de envio (`{{token}}` inválido, template vazio) → job `attention`, nunca envio com texto genérico (T44).

### 6.4 Status de aprovação da Meta (WhatsApp)

| `approval_status` | UI | Envio |
|---|---|---|
| `not_required` | Badge quiet "Não exige aprovação" (Telegram) | Normal |
| `pending` | Badge `--pv-warning` "Aguardando aprovação da Meta" + texto *"O texto ainda não pode ser usado no WhatsApp."* | **Fail-closed no Main:** usa último template aprovado ou não envia. Front desabilita "Testar" e qualquer CTA de envio WhatsApp |
| `approved` | Badge `--pv-success` "Aprovado" | Normal |
| `rejected` | Badge `--pv-danger` + motivo legível + CTA "Editar e reenviar para aprovação" (coordenação externa, sem IPC de aprovação no app) | Bloqueado |

- Editar `delivery.offer`, `whatsapp.redirect` ou `consent.*` muda status para `pending` (T45). A UI avisa **antes** de salvar: *"Este slot é usado no WhatsApp. Salvar vai exigir nova aprovação da Meta."*
- Não existe botão "aprovar" no escopo — aprovação acontece na Meta. O app apenas **reflete** o status e impede envio impróprio.

### 6.5 Botão "Testar mensagem"

- Destino: **chat de homologação** do provider, nunca cliente. Rótulo completo: "Testar mensagem (chat de homologação)".
- Antes de chamar: prévia válida, slot salvo, canal de homologação configurado, `approval_status !== 'pending'` para WhatsApp.
- Confirmação: *"Enviar esta mensagem de teste para o chat de homologação? Nenhum cliente receberá esta mensagem."*
- Resultado: toast *"Mensagem de teste enviada ao chat de homologação."* ou erro legível; **nunca** grava `client_delivery_jobs` nem `messages` de cliente.

---

## 7. Riscos de UX e mitigação

| Risco | Impacto | Mitigação na UI |
|---|---|---|
| Operador responder sem vínculo | Alto | Composer bloqueado + aviso persistente + CTA "Vincular cliente"; IPC `messages:send` só com `clientId` |
| Duplo clique no "Sim/Aprovar/Enviar" | Alto | Botão desabilitado no 1º clique até evento de confirmação; `clientMessageId` gerado uma vez e reusado no retry |
| Responder a remetente desconhecido | Alto | Quarentena separada; vínculo exige confirmação explícita; promover não habilita entrega |
| Entrega sem consentimento | Alto | Canais mostram "verificado" e "consentimento" separadamente; `linkChannel` só lista canais elegíveis; texto "Nenhum documento foi enviado ainda" |
| Erro de aprovação de template Meta | Médio | Badge `pending`, fail-closed, CTA de teste desabilitado, aviso antes de salvar |
| Texto com dado sensível no template | Alto | Validação front + Main; bloqueio de `{{protocolo}}`, `{{valor}}`, CPF/CNPJ/caminho e URLs; prévia só com dados de exemplo |
| Falha silenciosa na fila | Médio | CTA em todos os 11 estados; `attention`/`dead` com notificação nativa; `aria-live` na fila |
| Stack trace vazado na tela | Médio | Dicionário de erros legíveis (§5); `errorMessage(error)` do `lib/api` |
| Notificação com conteúdo sensível | Alto | Texto fixo; `communicationNotifyContent=false` default e desaconselhado; clique só abre conversa/fila |
| Foco perdido ao fechar diálogo | Baixo | Focus trap + `Escape` + devolução ao gatilho (padrão `notification-center.tsx`) |
| Muitas mensagens travando a inbox | Médio | Paginação por `before`, `keepPreviousData`, `aria-live` apenas na linha de status — nunca no thread inteiro |
| Operador "apagar" mensagem | Médio | Sem ação de exclusão; marcar lido/arquivar; correção gera nova mensagem |

---

## 8. Validation rules — front checa ANTES de chamar o IPC

1. **Flag:** `communicationModuleEnabled === true`; se false, não montar hooks, não assinar eventos, não chamar nenhum `comms:*`.
2. **Cofre/permissão:** contexto desbloqueado quando exigido; na dúvida, deixar o Main responder `UNAVAILABLE` e mostrar erro legível.
3. **Inbox:** `status` do filtro ∈ `open|archived|quarantine`; WhatsApp nunca é promovido para `open` no MVP.
4. **Conversa → envio:** `conversation.clientId` presente; `text.trim().length > 0`; `text.length <= 4096` (Telegram); sem caracteres de controle (exceto `\n`); **sem `{{...}}` literal** no texto do operador.
5. **clientMessageId:** `crypto.randomUUID()` gerado **uma** vez por tentativa de envio; retry reusa o mesmo id; nunca regenerar enquanto status ∈ `pending|sending`.
6. **Anti duplo clique:** nenhuma ação de mutação disparada enquanto `busy === true`; desabilitar na primeira chamada e reabilitar só após o evento de confirmação.
7. **Canal:** `clientId`, `provider ∈ telegram|whatsapp`, `externalId` não vazios; código de verificação com exatamente 6 dígitos (`^\d{6}$`), expiração < 24 h e tentativas restantes > 0; revogação exige `reason` não vazio + confirmação.
8. **Vincular job:** `linkChannel` somente com canais que tenham `verified_at`, `consent_at` e `enabled=1`; filtrar a lista no front e revalidar no Main.
9. **Ações da fila:** state de origem compatível (`approve` só em `review`; `retry` só em `failed|dead`; `offer` só em `expired|awaiting_consent|declined`; `decline` só em `awaiting_consent`); `reoffer` e `approve` exigem confirmação.
10. **Template — corpo:** `body.trim()` não vazio; sem caracteres de controle; dentro do limite do canal (Telegram 4096; WhatsApp conforme template aprovado).
11. **Template — tokens:** todo `{{token}}` bate com allowlist das 6 variáveis; qualquer `{{protocolo}}`, `{{valor}}`, `{{cpf}}`, `{{cnpj}}`, `{{caminho}}`, `{{arquivo}}` ou token desconhecido → bloquear com erro no campo.
12. **Template — links:** qualquer `http://`, `https://`, `www.`, `tg://`, `javascript:`, `data:` ou markdown `[texto](url)` → bloquear, **exceto** o token exato `{{link_bot}}` nos slots que o permitem; `whatsapp.redirect` exige `{{link_bot}}`.
13. **Template — sensíveis:** rejeitar padrões de CPF/CNPJ (`xxx.xxx.xxx-xx`, `xx.xxx.xxx/xxxx-xx`) e palavras "protocolo"/"valor" **como variável**; aviso (não bloqueio) se aparecerem como prosa corrente.
14. **Prévia:** usar somente dados de exemplo; nunca `clientId`, protocolo ou valor real; `comms:templates:preview` é somente leitura.
15. **Testar mensagem:** exige slot salvo, prévia válida e `approval_status !== 'pending'`; confirmar destino = chat de homologação; nunca criar job/mensagem de cliente.
16. **Histórico/restauração:** `version` existe no histórico; restauração via `AlertDialog` de confirmação; nunca oferecer "excluir versão".
17. **WhatsApp pending:** desabilitar Testar/Enviar mesmo que o botão pareça disponível; texto explicativo sempre visível (fail-closed é responsabilidade do Main, o front apenas não induz o operador ao erro).
18. **Acessibilidade:** todo diálogo tem focus trap + `Escape` + devolução de foco; todo botão só-ícone tem `aria-label`; erros de validação usam `role="alert"`; anel de foco `--pv-accent-solid` presente em todos os controles.

---

*Fim da proposta. Compatível com `PLANO_IMPLEMENTACAO.md` v2.7, ADR 0010 v2 e `DESIGN.md` v1.6. Nenhuma funcionalidade fora do escopo (sem áudio, grupos, LLM embutido, nuvem, dashboard de vigilância).*
