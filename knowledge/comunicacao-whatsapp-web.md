---
title: Comunicação WhatsApp Business oficial + E-mail (plano v4)
type: note
tags:
- comunicacao
- whatsapp
- email
- broadcast
- agendamento
- meta
permalink: aurumbit-portal/comunicacao-whatsapp-web
---

# Comunicação WhatsApp Business oficial + E-mail (plano v4)

- [plano] O plano canônico é `docs/comunicacao/PLANO_V4_WHATSAPP_OFICIAL.md` (v4.0, 12/dez/2026); supera a v3.1 (WhatsApp Web automatizado) e a v2.7 (Telegram).
- [decisão] WhatsApp pela **API oficial da Meta (Cloud API)**, não pelo WhatsApp Web: cada escritório usa o próprio número, nome e identidade, sem risco de banimento por automação. O custo é por mensagem/conversa e há templates aprovados.
- [decisão] Comunicados em massa por **e-mail (SMTP)**; WhatsApp para comunicado é opcional, desligado por padrão, só com template de marketing aprovado e opt-in.
- [decisão] E-mail no Main com **SMTP** (nodemailer) para envio e **IMAP** (imapflow + mailparser) para recebimento; senha no cofre; caixa bidirecional desde a v4.4.
- [email-inbound] O app lê a INBOX por UID (sem virar cliente completo), casa respostas por `In-Reply-To`/`Message-ID` determinístico, deduplica e marca como lida só depois de persistir; HTML é sanitizado e anexos vão para quarentena.
- [email-plano] O subsistema completo está em `docs/comunicacao/PLANO_EMAIL.md` (v2.1): conectores nativos Zoho/Google/Outlook, OAuth2 PKCE, IMAP/SMTP ou Microsoft Graph, menu próprio de E-mail, Migration 46 e UI de três painéis. Sem e-mail profissional, o onboarding oferece conta pessoal imediata ou criação guiada; relay de emergência não é default.
- [email-riscos] A v2.1 fecha os bloqueantes: gate de distribuição/CASA do Google, Graph quando SMTP AUTH da Microsoft está bloqueado, consentimento automático só com DMARC/DKIM (política `first_human`), outbox e rascunhos persistentes, parser de bounce/DSN, `deltaLink` do Graph e retenção proposta de 365 dias.
- [email-verdade] O servidor de e-mail é a fonte da verdade; o SQLite local é cache e pode ressincronizar. Excluir no app é exclusão local, não apaga no provedor.
- [decisão] Comunicados para todos os contatos elegíveis com **opt-out**; rotinas rodam no Main com o app aberto (inclusive na bandeja).
- [arquitetura] `WhatsAppCloudProvider` (Graph API) no Main; **relay HTTPS multi-tenant** para webhooks assinados da Meta; `EmailSmtpProvider`; outbox, broadcast-runner e agendador por tick de 1 min.
- [dados] Migration 45: `client_channels` (`whatsapp|email`, `last_inbound_at`), `communication_media`, templates com `meta_name`/`approval_status`, `communication_messages`, `document_delivery_jobs`, `delivery_consents`, `broadcasts`, `broadcast_recipients`, `communication_schedules`, `provider_credentials` (SMTP + Meta) e `whatsapp_webhook_events`.
- [janela] Fora da janela de 24 h aberta pela resposta do cliente só sai template aprovado; dentro dela, texto livre e documentos.
- [limite] O app é local, mas o relay de webhook não é: sem relay não há leitura automática das respostas (o operador registra o pedido manualmente).
- [segurança] Auditoria na cadeia existente, corpos cifrados, tokens no cofre, relay com assinatura `X-Hub-Signature-256`, isolamento por escritório e retenção curta.
- [chat] O WhatsApp Web também pode ser embutido como tela de conversa humana (`/comunicacao/chat`), sem injeção de script e sem leitura de conteúdo; é só um navegador, então não há risco de ban por automação nessa superfície.
- [coexistência] O mesmo número só fica na API e no app/WhatsApp Web ao mesmo tempo com a coexistência da Meta (Embedded Signup, normalmente via Tech Provider); sem ela, escolhe-se número só API, só app/Web ou dois números.
- [custo] São 1.000 mensagens de **serviço** grátis por mês por número (não todas); templates são cobrados por mensagem entregue. Brasil em dez/2026: utility ≈ US$ 0,0068, marketing ≈ US$ 0,0625.
- [onboarding] A configuração por escritório deve ser um assistente plug-and-play com aviso de custo/opt-in/janela de 24 h, teste de conexão e estimador de uso mensal.
- [canais] Divisão final (v4.2): WhatsApp Web só para conversa humana; API do WhatsApp só para avisos automáticos (não envia mais PDF); e-mail para documentos, avisos e comunicados.
- [email] Adotar SMTP genérico (nodemailer) com presets; recomendação: SMTP do domínio do escritório para envios individuais e Brevo ou Amazon SES para comunicados em massa; exigir SPF, DKIM e DMARC.
- [email-onboarding] A configuração deve ser assistida em etapas: provedor → conta (auto-detecção por MX) → credenciais → remetente → teste → ativar. Catálogo de presets versionado, campos avançados editáveis e erros traduzidos (senha de app, porta/TLS, remetente).
- [pendente] Emenda da ADR 0010 para v4; hospedagem do relay, provedor SMTP, templates aprovados, coexistência (Tech Provider) e parecer jurídico ainda não definidos.

## Implementação (12/dez/2026)

- [implementado] Migration 45 com tabelas `email_*` e `client_obligations.send_to_client`; schema Drizzle, tipos, settings, contratos, preload e IPC.
- [implementado] Main: presets Zoho/Google/Microsoft/Outlook/genérico, credenciais no cofre (AAD `email_accounts:<id>:<kind>`), repositório, outbox persistente com claim atômico, SMTP (nodemailer) e sync IMAP (imapflow + mailparser).
- [implementado] Renderer: menu E-mail (ícone Mail), inbox em 3 painéis, leitura segura em texto, contas, configuração e fila; nenhum HTML cru de e-mail.
- [implementado] Flag "Enviar ao cliente" no vínculo cliente↔obrigação; ao registrar a entrega, o aviso por e-mail é enfileirado com o PDF anexo.
- [corrigido] Auditoria de segurança: requireTLS no SMTP, TLS 1.2, snippet desligado por padrão, HTML entregue só como texto, limpeza de credencial ao trocar host, validação de destinatário e claim/estado incerto na outbox.
- [implementado] Comunicados e rotinas: motor de broadcast com congelamento de público, aprovação, lotes e progresso; agendador com recorrência mensal/semanal, catch-up de 2 h e UI de comunicados/rotinas.
- [implementado] Anexos recebidos vão para quarentena com hash e extensões perigosas bloqueadas; retenção com purge configurável; consentimento por e-mail só é automático com DMARC/DKIM.
- [implementado-módulo] OAuth2 PKCE e cliente Microsoft Graph existem e são testados (`electron/main/email/oauth.ts` e `graph.ts`), mas ainda não estão ligados à UI nem ao fluxo de tokens do app.
- [pendente] Relay/webhook de inbound (WhatsApp oficial), fluxo OAuth na UI com armazenamento/refresh de tokens e teste real com provedores.

- [ui] Capturas reais da interface (caixa de entrada, leitura, contas, configuração, comunicados e rotinas) em `docs/comunicacao/capturas/index.html`, geradas do export estático no Electron com API simulada e nenhum dado real.

- relates_to [[Arquitetura]]
- relates_to [[Banco de Dados]]
- relates_to [[Segurança e Cofre]]
