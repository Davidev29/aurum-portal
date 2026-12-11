---
title: Convenções para Agentes
type: note
tags:
- agentes
- convencoes
- processo
permalink: aurumbit-portal/convencoes-agentes
---

# Convenções para Agentes

- [idioma] UI, documentação e notas em português (pt-BR); identificadores de código seguem o padrão já estabelecido no arquivo.
- [verificação] Antes de concluir qualquer mudança rode `npm run verify`; não burle o hook de push sem necessidade declarada.
- [segredos] NUNCA logar ou commitar senhas, PFX, chaves ou cookies; a auditoria redige, mas não confie nisso.
- [fronteiras] Renderer não acessa segredo nem rede de portal; tudo via preload/IPC validado com Zod.
- [next] Esta versão do Next.js tem breaking changes - consulte node_modules/next/dist/docs/ antes de escrever código Next.
- [adr] Antes de mudar comportamento fiscal ou de segurança, leia o ADR correspondente em docs/adr/.
- [memória] Use este grafo antes de varrer arquivos: bm_search/bm_context para achar contexto; escreva decisões e descobertas duráveis de volta como notas (bm_write/bm_edit) para economizar tokens nas próximas sessões.

- relates_to [[AurumBit Portal - Visão Geral]]
- relates_to [[Desenvolvimento e Comandos]]
