---
title: Aviso cintilante de diretório de armazenamento
type: note
tags:
- ui
- arquivos
- notas-fiscais
permalink: aurumbit-portal/aviso-diretorio-armazenamento
---

# Aviso cintilante de diretório de armazenamento

- [contexto] No primeiro uso do sistema, ao operar notas fiscais, o operador precisa escolher um diretório base para armazenar PDFs/XMLs e propagar a estrutura de pastas dos clientes. Sem ele, os fluxos de coleta/arquivo falham (o sistema não exibe PDF da nota).
- [implementacao] Componente reutilizável `StorageRootWarning` em `src/components/files/storage-root-warning.tsx` (classe `animate-pulse`, `data-testid="storage-root-warning"`), exibido quando `settings.filesRoot` é nulo.
- [uso] Renderizado globalmente no chrome (`src/components/app-shell.tsx`) e também nas telas de Arquivos, Central de notas fiscais, gestão de coletas NFS-e e leitura da Central NFS-e, além de destacar o card de armazenamento em Configurações.
- [relaciona] [[Renderer e Telas]]
