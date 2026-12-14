---
title: Microcopy das Interfaces
type: note
tags:
- ui
- copy
- design
permalink: aurumbit-portal/microcopy-interface
---

# Microcopy das Interfaces

Política de texto visível adotada no renderer (auditoria de dez/2026, ver [[Renderer e Telas]]).

- [regra] Descrever estado, não ensinar o óbvio: nada de "clique aqui", "duplo clique", "arraste", "passe o mouse" ou listas de atalhos — exceto em editores densos onde a tecla é o único caminho (ex.: revisão de documento).
- [regra] `PageHeader.description` em uma linha. `EmptyState` normalmente sem `description`: o título já diz o estado; a descrição só existe quando acrescenta limite, caminho de configuração ou consequência.
- [regra] `DialogDescription` curta (1 frase). `ToggleRow` de configuração: só o título quando o efeito é óbvio; descrição só para consequência não trivial.
- [regra] Preservar integralmente avisos funcionais e críticos: segurança do cofre, irreversibilidade, auditoria, LGPD, limites de tamanho, caminhos de configuração (`Configurações → ...`), fail-closed de produção e nomes de arquivos/pastas canônicos.
- [regra] Não repetir informação já presente em título, botão ou legenda vizinha; remover parágrafos que explicam a mesma ação duas vezes.
- [regra] Acentuação e typos corrigidos apenas nos trechos tocados ("e" → "é", "relatorio", "repositorio", "multiplos", "escritorio", "usuario", "forca", "rotulo"); não houve varredura ortográfica global.
- [regra] Consumo de referência: `C:\Users\david\AppData\Local\Temp\opencode\extract-ui-text.cjs` (AST) gera inventário `arquivo:linha [tipo] texto` para reauditar textos longos.
- [estado] 2026-12: ~90 textos encurtados/removidos em app/ e components/ (acessos, clientes, obrigações, certificados, assinaturas, sessões, configurações, auditoria, e-mail, NFS-e, arquivos, serviços, credenciais). `tsc --noEmit` e `eslint` sem erros.

- relates_to [[Renderer e Telas]]
- relates_to [[Arquitetura do AurumBit Portal]]
