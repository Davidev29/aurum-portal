---
title: Módulo NFS-e
type: note
tags:
- nfse
- fiscal
- adn
permalink: aurumbit-portal/nfse
---

# Módulo NFS-e

- [escopo] NFS-e é SOMENTE coleta (XML+PDF) do ADN Contribuintes; a emissão foi descontinuada (ADR 0019).
- [coleta] Por NSU com cursor persistido e mTLS ICP-Brasil com o A1 do cliente; o Worker DF-e agenda e o botão manual compartilha o mesmo lock (nunca duas consultas ao ADN para a mesma empresa/ambiente).
- [classificação] Cada documento é entrada (tomada), saída (prestada) ou indefinida pela participação da empresa no XML - nunca por suposição.
- [armazenamento] Caminho canônico DEPARTAMENTOS/FISCAL/NFS-e/AAAA/MM.AAAA/{ENTRADA|SAIDA}/ sem nunca sobrescrever arquivo.
- [pdf] PDF oficial do ADN quando disponível; senão DANFSe auxiliar no padrão nacional NT 008.
- [central] Central de notas exibe a NFS-e coletada como modelo somente leitura; importar/remover/regenerar PDF ficam em /nfse/coletas.
- [produção] Fail-closed: exige transporte mTLS real e flags de produção. Homologação simulada - não usar em produção ainda.
- [docs] NFSE_PADRAO_ATUAL.md, NFSE_GUARDRAILS.md, INTEGRACAO_PORTAL_NACIONAL.md; ADRs 0011-0020.

- relates_to [[AurumBit Portal - Visão Geral]]
- relates_to [[Segurança e Cofre]]
