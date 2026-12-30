---
title: Importação de certificados do Windows — seleção respeitada
type: fix
date: 2026-12-29
permalink: aurumbit-portal/importacao-certificados-windows-selecao
---

# Importação de certificados do Windows — seleção respeitada

## Problema

Ao importar certificados do repositório do Windows (`Cert:\CurrentUser\My`), selecionar um/alguns certificados e clicar em importar acabava importando todos. Causa: a lista inicial deixava **todos** os certificados não cadastrados pré-marcados, então a seleção explícita não se refletia — o conjunto selecionado continuava "tudo". Além disso, `importAll` podia sobrescrever uma seleção quando ambos eram enviados.

## Correção

- `electron/main/certificates/service.ts` — `importFromWindows`: `importAll` só vale quando `thumbprints` está vazio (seleção tem prioridade sobre "todos").
- `src/components/certificates/windows-certificate-dialog.tsx`:
  - seleção inicial vazia (operador marca explicitamente; "Selecionar todos os novos" marca o lote).
  - toggle de checkbox com dedup (sem duplicatas ao remarcar).
  - botão "Importar selecionados" agora é a ação primária; "Importar todos" secundária.
- Testes: `tests/unit/windows-dialog-selection.test.tsx` (seleção parcial e todos).

## Validação

- `npm run format:check`, `tsc --noEmit`, `vitest windows-import-batch + windows-dialog-selection` verdes.
EOF
path">
C:\Users\david\OneDrive\Documentos\MULTI-GOV\knowledge\importacao-certificados-windows-selecao.md