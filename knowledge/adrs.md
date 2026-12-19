---
title: Decisões de Arquitetura (ADRs)
type: note
tags:
- adr
- decisoes
permalink: aurumbit-portal/adrs
---

# ADRs

- [regra] docs/adr/ guarda as decisões estruturantes; ADRs aceitos não são reescritos - uma decisão nova substitui com novo registro.
- [0001] Arquitetura local-only.
- [0002] Electron + Next.js com export estático.
- [0003] Isolamento de sessão por cliente e seleção de certificado.
- [0004] Cofre local com DPAPI e AES-256-GCM.
- [0005] Tratamento de segredos, revelação e cópia.
- [0006] Normalização de URLs e injeção de certificado gov.br.
- [0007] Consulta externa de CNPJ somente com opt-in.
- [0008] Módulo de assinatura de PDF (PAdES-B-T).
- [0009] Arquivos e automação documental.
- [0010] Comunicação e entrega de clientes (revisão 2.7, opt-in; Telegram era o canal do MVP) - canal superado pelo plano v4 (WhatsApp oficial + e-mail).
- [0011] NFS-e no main, local-only; renderer só via IPC.
- [0012] Porta NfseGateway com adaptadores e leiaute versionado.
- [0013] Fila persistente com lease, idempotência e consulta pré-retry.
- [0014] Tenant = prestador; tomador filho; perfil versionado.
- [0015] Numeração transacional sem reutilização; reemissão.
- [0016] Caminho canônico e PDF local NT 008.
- [0017] Fail-closed e auditoria bloqueante.
- [0018] Entradas x Saídas; tomadas com PDF+XML via API.
- [0019] NFS-e somente coleta; fim da emissão.
- [0020] Coleta NFS-e no Worker DF-e e na Central de notas.
- [0021] Competência de referência x mês de entrega das obrigações.
- [0022] Reconciliação automática da baixa com autorremediação.
- [0023] Orquestrador autônomo da coleta de saída com especialistas limitados (ledger único de agendamento, lease por certificado com fencing, orçamento por dimensão, censo de erros e provas anti-greenwashing).
- [quando criar] Novo ADR quando mudar: modelo de ameaça/fronteira de confiança; armazenamento/criptografia/ciclo de vida de segredos; isolamento de sessão/seleção de certificado; comunicação remota/telemetria/backend/sync; stack de desktop/distribuição/backup.

- relates_to [[AurumBit Portal - Visão Geral]]
- relates_to [[Segurança e Cofre]]
