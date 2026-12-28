---
title: Status de coleta de entrada em tempo real
type: note
tags:
  - dfe
  - coleta
  - entrada
  - status
  - reatividade
permalink: aurumbit-portal/status-coleta-entrada-tempo-real
---

# Status de coleta de entrada em tempo real

- [decisao] (28/dez/2026) `DfeColetaStatus` ganhou a prop `consultandoEmpresa`: quando a empresa do documento está com sincronização de entrada ativa (`consulting`/`saving` no `dfe-sync-store`), o status da nota exibe "Consultando SEFAZ" em vez de "Na fila"/"Aguardando", com spinner reativo.
- [implementacao] `DfeDocumentsTable` lê `useDfeSyncStore` (reativo via zustand) e calcula `empresasConsultando` (Set de companyId); passa `consultandoEmpresa` a cada `DfeColetaStatus`. Re-renderiza automaticamente quando o store muda (idempotente, sem polling).
- [preservado] Progresso por chave (saída) continua via `useDfeColetaProgresso`; entrada usa o estado de sync da empresa como fonte de verdade em tempo real.
- relates_to [[Módulo DF-e]]