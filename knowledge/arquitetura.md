---
title: Arquitetura do AurumBit Portal
type: note
tags:
- arquitetura
- electron
permalink: aurumbit-portal/arquitetura
---

# Arquitetura

- [processos] Electron main (Node) hospeda SQLite/Drizzle, cofre, certificados, mTLS, assinatura PAdES, fila NFS-e, agendador e auditoria.
- [renderer] Next.js estático; nunca toca segredo; fala só via preload (contextBridge, API tipada) e IPC validado com Zod.
- [sessões] Cada portal aberto é uma WebContentsView isolada com partição persistente `persist:client:<id>[:cert:<id>]`, allowlist de domínios e seleção explícita do certificado no handshake TLS (só apresenta o certificado da sessão, e só para hosts .gov.br ou domínios declarados do serviço).
- [app] Protocolo interno app:// com CSP restritiva; contextIsolation e sandbox; sem Node no renderer; câmera/mic/geolocalização negados; downloads executáveis bloqueados.
- [dados] SQLite + Drizzle (drizzle-kit); campos sensíveis cifrados no cofre.
- [estrutura] src/ (renderer), electron/ (main/preload), shared/ (tipos compartilhados), modules/ (módulos), tests/, scripts/.
- [build] Next.js export estático + tsup para main/preload; electron-builder NSIS.

- relates_to [[AurumBit Portal - Visão Geral]]
- relates_to [[Segurança e Cofre]]
- relates_to [[Desenvolvimento e Comandos]]
