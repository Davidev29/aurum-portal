---
title: Distribuição, modal da Central e layout de Configurações (2027-01-02)
type: note
tags:
  - distribuicao
  - ui
  - release
permalink: aurumbit-portal/distribuicao-modal-central-settings-2027-01-02
---

# Distribuição, modal da Central e layout de Configurações

- [decisao-distribuicao] Distribuição pela plataforma própria da Aurum Bit; assinatura de código e servidor de updates ficam para quando houver receita. Instalador NSIS sem assinatura (SmartScreen esperado) é o artefato oficial por ora.
- [icone] `build/icon.ico` gerado de `public/Logomarca da empresa.png` por `scripts/build-icon.mjs` e versionado; sem ele o electron-builder cai na identidade padrão.
- [gate-release] `scripts/verify-release.mjs` agora também exige o ícone e, quando `dist/win-unpacked` existe, confere executável + `resources/app.asar` e reprova arquivos de segredo (.pfx/.p12/.pem/.key/.env*) no pacote. O CI (job package) checa o ícone cedo, roda o gate após o `--dir` e gera/publica o instalador NSIS como artefato.
- [modal-central] A Central de notas fiscais tem UM aviso de diretório: `StorageRootSetupDialog` (`src/components/files/storage-root-setup-dialog.tsx`), aberto a cada entrada enquanto `settings.filesRoot` está vazio; "Agora não" fecha só na visita. A configuração rápida reaproveita `filesApi().pickRoot()` → `RootPreviewDialog` → `setRoot({ adopt: true })`. Os banners da página, da aba NFS-e e do shell global (nesta rota) foram removidos/suprimidos.
- [settings-layout] Configurações usa índice lateral (Escritório, Aparência, Segurança, Arquivos, Sistema) com um grupo por vez; campos, rascunho e salvamento inalterados. Seções montam na primeira exibição e ficam montadas (ocultas) para preservar estado interno.
- [robustez] Novos `src/app/error.tsx`, `global-error.tsx` e `not-found.tsx`: falha de render não é mais janela branca. Teste de sanidade de migrações (versões únicas) em `tests/unit/migrations-sanity.test.ts`.
- [socios-decisao] Dono decidiu (2027-01-02): destino = caminho recomendado (DOCUMENTAÇÃO SOCIAL › sócios › [Nome]); conflito = resolução manual visual por arquivo (fica o do sócio / fica o da empresa / manter os dois com sufixo), sempre com trilha de auditoria; desvincular = pasta fica dentro da empresa com flag "Sócio desvinculado da empresa" (histórico, nada apagado); sócio pode ser de várias empresas e a pasta espelha o conteúdo entre elas via worker idempotente.
- [socios-implementacao] Migração v73 (`unlinked_at` em client_partners, fim do índice único por sócio, tabela `partner_folder_conflicts`). Ao vincular, `migratePartnerFolder` move a pasta pré-existente do PF com verificação SHA-256 por arquivo, reescreve `document_files`/`protocol_records`/`document_jobs` e remove a pasta solta; nome idêntico com conteúdo diferente vira conflito pendente — nada é movido nem sobrescrito até o operador decidir no modal da empresa (arquivo preterido vai para `.quarantine/partner-conflicts/<id>/`, decisão em `files.partner_folder_conflict_resolved`). `startPartnerMirrorWorker` (boot 8 s + 60 s, single-flight) retoma migrações e espelha por hash entre empresas (nunca sobrescreve; colisão ganha sufixo). Testes: `tests/unit/partner-folder-migration.test.ts` (5) + contrato antigo multiempresa atualizado em `client-partners.test.ts`.

- [coleta-procurador] Configurações → Escritório ganhou "Empresa responsável pelo sistema": `settings.officeCertificateId` marca o certificado da contabilidade; `resolveDfeTransportsAsync` o anexa DEPOIS dos certificados do cliente (quem tem o próprio usa o dele), consultando o CNPJ do cliente com o certificado procurador (`holderCnpj`/`viaOffice` no transporte). Testes: `tests/unit/dfe-office-procurador.test.ts`.
- [progresso-real] Eventos de sync agora carregam `ultNsu/maxNsu/startNsu`; a UI calcula % real da drenagem e ETA pela taxa observada (`nsuProgressPct`/`estimateEtaSeconds` em `src/lib/dfe-sync-store.ts`), exibidos por empresa e no cabeçalho do painel. O diálogo de busca anuncia a primeira coleta (SEFAZ entrega só os últimos 90 dias, NT 2014.002) e a continuação a partir do NSU salvo.
- [arquivamento] Padrão do dono para DF-e e NFS-e: `EMPRESA\DEPARTAMENTOS\DEPARTAMENTO FISCAL\NOTAS FISCAIS\<MODELO>\<ENTRADA|SAIDA>\<XML|PDF>` (NFS-e mantém ano/competência dentro da direção), arquivo pelo número (`NF N°<n>` / `NFS-E N° <n>`). Ambiente dev: acervo recriável; o reconciliador reconhece os dois layouts como canônicos.
- [nfse-oficial] Avaliação contra o Manual ADN Contribuintes v1.0 (fev/2026): distribuição `GET /contribuintes/DFe/{NSU}` com `cnpjConsulta`/`cpfConsulta` conforme. Correção: a API de DANFSe (`GET /danfse/{chave}`) foi descontinuada pelo governo (NT SE/CGNFS-e 008/2026) — removida a chamada; o PDF é sempre gerado localmente do XML e `pdfOrigem` 'oficial' virou valor legado.

- relates_to [[Arquitetura do AurumBit Portal]]
- relates_to [[Desenvolvimento e Comandos]]
