---
title: Coerência de modais e formulários
type: note
tags:
- ui
- modais
- formularios
permalink: aurumbit-portal/coerencia-modais-formularios
---

# Coerência de modais e formulários

- [contexto] Análise completa dos modais e locais de preenchimento de informações para padronizar layout e fluxos.
- [ajustes] Adicionado `DialogDescription` onde faltava (compose-dialog, client-links-dialog); convertidos para o padrão de vidro com scroll interno e footer fixo: credential-form-dialog e launch-dialog (além de client-form-dialog e certificate-import-wizard já existentes); corrigida acentuação ("Salvar alterações", "JSON inválido").
- [padrao] Modais de formulário devem usar `DialogContent` com `flex max-h-[min(92vh,XXXpx)] flex-col overflow-hidden p-0`, cabeçalho fixo com `shrink-0 border-b`, corpo rolável `pv-scroll min-h-0 flex-1 overflow-y-auto px-6 py-5` e `DialogFooter` com `shrink-0`.
- [relaciona] [[Renderer e Telas]]
