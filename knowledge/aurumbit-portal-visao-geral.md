---
title: AurumBit Portal - Visão Geral
type: note
tags:
- projeto
- produto
permalink: aurumbit-portal/aurumbit-portal-visao-geral
---

# AurumBit Portal

- [produto] Desktop app local-first (Windows x64) que organiza clientes, certificados A1, credenciais e sessões isoladas para operar portais públicos brasileiros (e-CAC, eSocial, FGTS, SEFAZ, prefeituras).
- [público] Escritórios de contabilidade, departamentos fiscais e advocacias.
- [stack] Electron 45 + Next.js 16 (export estático) + React 19 + TypeScript; SQLite + Drizzle + better-sqlite3.
- [limite] Só Windows x64; só certificado A1 (nunca A3/token/PIN); sem multiusuário em rede; sem nuvem/sincronização.
- [privacidade] Nada sai da máquina; sem telemetria; rede só para atualização opt-in e módulo de comunicação opt-in.
- [repo] Nome do pacote npm: aurumbit-portal. Projeto privado.

- relates_to [[Arquitetura do AurumBit Portal]]
- relates_to [[Segurança e Cofre]]
- relates_to [[Módulo NFS-e]]
- relates_to [[Desenvolvimento e Comandos]]
