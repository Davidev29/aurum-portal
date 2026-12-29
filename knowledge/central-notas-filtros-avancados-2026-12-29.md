---
title: Central de Notas — Filtros Avançados e Período do Mês
type: note
tags:
- central-notas
- filtros
- ui
permalink: aurumbit-portal/central-notas-filtros-avancados
---

# Central de Notas — Filtros Avançados e Período do Mês

- [ui] `src/components/dfe/dfe-documents-table.tsx` (usado por AbaNFe/AbaCTe/AbaMDFe e "Todos"): filtros agora abrem com período padrão no **mês atual** (`datePreset = 'month'`), com botão **"Este mês"**.
- [ui] Botões rápidos de período: "Este mês", "Hoje", "Últimos 90 dias", "Todo o período" e **"Personalizado"** (libera intervalo de datas).
- [ui] Botão **"Filtros avançados"** (aria-label "Mais filtros avançados") revela painel com **Número da nota**, **Produto**, **CFOP**, **CST ICMS**, **CST PIS/COFINS**, **CST IBS** e **cClassTrib**.
- [backend] `DfeDocumentsPageInput`/`DfeDocumentsPageFilter` ganharam `numeroNota` e `produto`; `queryPageCandidates` filtra por número e por texto de produto no `search_blob`.
- [backend] `buildDfeSearchBlob` passa a incluir descrições de produtos (`xProd`) extraídas do XML do documento, tornando a busca por produto funcional.
- [removido] Nenhum seletor de empresa duplicado foi adicionado ao painel avançado (escopo de empresa permanece na barra de abas).
- relates_to [[Renderer e Telas]]
- relates_to [[Módulo DF-e]]