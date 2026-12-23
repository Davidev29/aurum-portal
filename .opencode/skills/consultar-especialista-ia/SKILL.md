---
name: Consultar Especialista em IA
description: Consulta o especialista em IA em https://agent.adapta.one/chat quando o usuário pedir "Consulte o especialista em IA" - autentica por e-mail e código, envia o contexto do pedido, pede um plano e fecha consenso de tecnologia, devolvendo um resumo completo do que será feito e por quê.
---

# Consultar Especialista em IA

Consulta o chat multi-modelo de LLM em https://agent.adapta.one/chat e devolve um plano
acordado antes de implementar qualquer coisa.

## Quando usar

- O usuário escreve "Consulte o especialista em IA" ou pede para "consultar o especialista".
- Antes de decisões de arquitetura, tecnologia ou abordagem em que uma segunda opinião
  ajuda.

## Fluxo

### 1. Montar o contexto

1. Consulte o grafo de conhecimento do projeto antes de varrer arquivos
   (`bm_search`/`bm_context`, ou as notas em `knowledge/`).
2. Resuma o pedido: objetivo, stack relevante, restrições e trechos de código essenciais.
3. Nunca envie segredos: senhas, PFX, chaves, cookies, tokens ou dados pessoais de
   clientes. Se um detalhe sensível importar para o plano, descreva-o sem o valor.
4. Diga ao usuário, em uma frase, o que será enviado ao serviço externo.

### 2. Abrir o chat

- Use as ferramentas de navegador da sessão (namespace `browser`; se precisar da
  assinatura exata, procure com `search`).
- Abra https://agent.adapta.one/chat em uma aba dedicada e mantenha a mesma aba durante a
  conversa.
- Sempre inicie uma conversa nova no serviço ("Novo chat") antes de enviar a mensagem;
  nunca reutilize um chat anterior.

### 3. Autenticar sem senha

1. Peça o e-mail do usuário (ferramenta de pergunta) e preencha o campo de login.
2. Escolha a opção de entrar de outra forma (código de acesso). O usuário gera o código
   pelo método dele.
3. Peça o código e digite-o apenas no formulário da página.
4. Nunca peça a senha. Se o usuário enviar uma senha, avise para não reutilizá-la e não a
   registre em lugar nenhum.
5. Não grave o código em arquivos, logs ou notas.
6. Se a sessão expirar, peça um novo código.

### Se o login não puder ser concluído pelo navegador do agente

O navegador do agente recusa passkey/WebAuthn e chaves de segurança. Quando o site
insistir nesses métodos:

1. Peça ao usuário para entrar em https://agent.adapta.one/chat no navegador dele,
   fora do OpenCode, e concluir o login do jeito que preferir (inclusive social).
2. Peça para importar a sessão no app: Configurações > Navegador > Importar de outro
   navegador.
3. Continue na aba integrada: abra o chat, confirme que está autenticado e siga para a
   consulta.

A sessão fica no perfil do navegador do app e persiste entre sessões do OpenCode; se
expirar, repita o login.

### 4. Consultar e fechar consenso

1. Envie o contexto resumido e o pedido, solicitando explicitamente:
   - um plano passo a passo;
   - as tecnologias ou abordagens possíveis, com prós e contras;
   - uma recomendação com justificativa e riscos.
2. Leia a resposta e volte com os pontos de divergência ou dúvida.
3. Itere (normalmente 1 a 3 rodadas) até o plano ficar estável e coerente com o projeto.
4. Se o consenso não fechar, diga isso e apresente as opções ao usuário.

### 5. Devolver o resumo

Sempre responda com o resumo completo, em pt-BR:

- **Objetivo** - o problema em uma frase.
- **Plano acordado** - passos numerados.
- **Tecnologia e abordagem** - a escolha e por que faz sentido para este projeto.
- **Alternativas descartadas** - o que foi considerado e por que saiu.
- **Riscos e mitigação**.
- **O que não será feito** - limites do plano.
- **Próximo passo** - pedir o ok do usuário antes de implementar.

## Regras

- Não implemente nada sem o ok do usuário.
- Não copie credenciais para arquivos, logs nem para o grafo de conhecimento.
- Se o navegador não estiver disponível, diga com clareza e ofereça a alternativa: o
  usuário cola a resposta do especialista e a conversa continua a partir dela.
- Seja fiel: diga quando o especialista não respondeu ou o consenso não foi alcançado.
