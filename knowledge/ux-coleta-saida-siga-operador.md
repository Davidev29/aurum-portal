---
title: UX da coleta de saída SIGA (operador e terminal controlado)
type: note
tags:
  - ux
  - dfe
  - siga
  - coleta-saida
  - terminal-controlado
permalink: aurumbit-portal/ux-coleta-saida-siga-operador
---

# UX da coleta de saída SIGA (operador e terminal controlado)

- [proposta] (27/dez/2026) Spec completa em `design/ux/coleta-saida-siga-operador.md`: fluxos do operador (manual vs automática), visibilidade de progresso, dashboard de conferência, comunicação de representação (empresa/UF), estados de uso, erros recuperáveis, invisibilidade de sessões de automação, kiosk/terminal controlado (lista branca, estados, revogação, bloqueio por inatividade, acessibilidade), dashboard de uso do administrador (o que aparece, quem vê, quando atualiza, o que não aparece) e critérios de aceite UX para coleta de prioridade máxima.
- [principio] Coleta máxima, atrito mínimo: o operador não dispara coleta; observa a faixa viva e a Central de conferência. Coleta manual é secundária.
- [representacao] Toda consulta exibe a empresa em nome da qual roda ("Consultando em nome de {empresa}") e a ação é registrada na trilha de auditoria.
- [invisibilidade] Sessões isoladas do SIGA nunca aparecem em `/sessions`, contadores ou toasts; `SessionManager.listVisible()` filtra workers. Erros de sessão voltam como erro de coleta (motivo + próxima tentativa).
- [terminal] Lista branca de recursos por máquina/usuário aplicada no renderer e no main (IPC). Recurso não autorizado não existe na UI. Revogação muda a interface no ato.
- [dashboard] Dashboard do administrador mostra máquina, usuário, recurso, estado, tempo e fila. Nunca mostra dados fiscais, chaves, valores ou CNPJ de terceiro. Monitoramento previsto em política/aceite.
- [microcopy] Microcopy recomendada na spec seção 3.2 (bloqueio SVRS, captcha, mês sem dados, erro recuperável, certificado ausente, módulo desligado, sessão encerrada, revogação).
- [privacidade] Identificação por máquina+usuário, sem captura de tela/keylogger, sem correlação com dados fiscais, retenção 24 h detalhado / 90 dias agregado, direito de acesso/exclusão (LGPD Art. 18).
- [fora-de-escopo] Implementação de handlers/IPC novos, mudanças no orquestrador (ADR 0023), RBAC completo, alterações no módulo NFS-e.

- relates_to [[Módulo DF-e]]
- relates_to [[Renderer e Telas]]
- relates_to [[Microcopy das Interfaces]]
- relates_to [[Segurança e Cofre]]
- relates_to [[Orquestrador autônomo da coleta de saída]]
- relates_to [[Fluxo de coleta de saída pelo SIGA]]