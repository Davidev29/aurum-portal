---
title: Especialista em IA (agent.adapta.one)
type: note
tags:
- agentes
- skills
- ia
permalink: aurumbit-portal/especialista-ia-consulta
---

# Especialista em IA (agent.adapta.one)

- [skill] `.opencode/skills/consultar-especialista-ia/SKILL.md` define o fluxo disparado por "Consulte o especialista em IA".
- [servico] Chat multi-modelo de LLM em https://agent.adapta.one/chat, acessado pelo navegador integrado.
- [acesso] Login com o e-mail do usuário mais um código de autenticação gerado por ele; nunca pedir ou armazenar senha.
- [sessao] (22/dez/2026) O agente não conclui passkey/WebAuthn. Caminho prático: o usuário entra no site pelo navegador dele e importa a sessão no app (Configurações > Navegador > Importar de outro navegador); a sessão fica no perfil do navegador e persiste entre sessões do OpenCode (verificada com reload).
- [interface] Sempre abrir "Novo chat" antes de enviar mensagem; nunca reutilizar conversa anterior.
- [uso] Envia contexto resumido do pedido (sem segredos), pede plano com alternativas e fecha consenso de tecnologia antes de qualquer implementação.
- [saida] Resumo completo em pt-BR: o que será feito, por quê, alternativas, riscos e próximo passo condicionado ao ok do usuário.

- relates_to [[Convenções para Agentes]]
