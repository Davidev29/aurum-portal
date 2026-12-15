# Plano Completo — Aptidão para Emissão de NFS-e Nacional em Produção (v4)

> **Documento histórico.** Estudo datado de 3 de dezembro de 2026. A emissão de NFS-e foi
> descontinuada e removida do código ([ADR 0019](../../adr/0019-nfse-somente-coleta.md)); hoje o
> módulo NFS-e faz somente coleta de documentos do ADN Contribuintes. Este texto não descreve o
> escopo atual; consulte [Módulo NFS-e](../../../knowledge/nfse.md) para o presente.

- **Data:** 2026-12-03
- **Status:** v4 — decisões fechadas + dados parciais do piloto (pendências críticas marcadas)
- **Base:** estudos `01-07`, código atual, decisões confirmadas, revisão crítica, dados iniciais do piloto
- **Objetivo:** **Produção real piloto (P1)**, 1 empresa/1 município, após gate formal em **Produção Restrita**
- **Veredito atual:** **NÃO APTO**. F0a pode iniciar; F2 permanece bloqueado até cert/credenciamento/município/dados fiscais do piloto.

## 1. Dados do piloto (parcial)

| Campo | Valor informado | Status |
|---|---|---|
| Empresa emissora | **SIGMA SERVIÇOS CONTÁBEIS** | Informado |
| CNPJ emissora | **53.795.990/0001-68** | Informado (confirmar titular/cadastro) |
| Município / IBGE / UF | **Fortaleza / 2304400 / CE** (confirmar) | Informado; validar adesão SEFIN Nacional e parametrização municipal |
| Regime tributário | **Simples Nacional** | Informado (confirmar anexo/faixa/sistemática) |
| Serviço principal | **Serviços combinados de escritório e apoio administrativo** | Informado pelo contador (substitui descrição anterior; remapear códigos fiscais) |
| cTribNac / NBS / cClassTrib / CST / cIndOp | **cTribNac 17.02.02, cTribMun 170202003, NBS 118064000, CST 000, cClassTrib 000001, cIndOp 100302**; Simples **6%**; ISS **2,01%**, **ISS não retido**; **sem retenções federais/municipais** (confirmado pelo contador; Fortaleza 2304400, R$1,00) | Confirmado pelo contador (cenário piloto) |
| Tomador | **Aurum bit** | Informado |
| Documento tomador (CPF/CNPJ) | **44.366.379/0001-23** | Informado (confirmar razão social/endereço no cadastro) |
| Endereço/município tomador | **Rua Cônego de Castro, 5185, Canindezinho, CEP 60763-433, Fortaleza/CE, cMun 2304400**, sem complemento (mesmo endereço SIGMA/Aurum bit, confirmado pelo contador) | Confirmado |
| Valor nota teste | **R$ 1,00** (valor ínfimo) | Informado |
| Cenários piloto | Emissão simples (R$1,00) informado; demais não confirmados | **PENDENTE confirmação** |
| Volume mensal / SLA | — | **PENDENTE** |
| Certificado A1 | **No cofre (A1), válido e credenciado no PR** | Confirmado pelo contador (validar validade/mandato/habilitação efetiva antes do gate F2) |
| Mandato/procuração portal | — | **PENDENTE** |
| Efeito fiscal real | **Homologação primeiro** (sem efeito fiscal real no piloto inicial) | Informado |
| Responsáveis | **Contador: usuário (confirmado no chat)**. TI/Admin e Direção não vinculados no momento (decisão do contador); papéis de go/no-go D12 permanecem obrigatórios antes de produção | Parcial (decisão registrada) |
| Datas alvo PR / produção | — | **PENDENTE** |

## 2. Decisões fechadas

| # | Decisão | Valor |
|---|---|---|
| D1 | Cenário | **A — Piloto enxuto (12–16 semanas)** |
| D2 | Go-live | **Produção real piloto (P1)**, após gate PR |
| D3 | Eventos | Emissão+consulta MVP; **cancelar/substituir antes da produção** |
| D4 | DANFSe | API oficial; falha = **bloquear entrega, registrar pendência**, retry/fila; sem PDF local |
| D5 | Tomadas | Conciliação completa ADN NSU (MVP confirmado; pode ser faseada internamente, mas dentro do piloto enxuto) |
| D6 | IBS/CBS | Cálculo completo + XML completo para cenários do piloto |
| D7 | Certificado | **A1 no cofre local** |
| D8 | Deployment | **Desktop local controlado** |
| D9 | Ambiente/versões | PR padrão, produção dupla trava/admin; pacote do **ambiente alvo** |
| D10 | Parametrização indisponível | Bloquear produção; PR com justificativa auditada |
| D11 | CNPJ alfanumérico | Suportar e validar ponta a ponta |
| D12 | RBAC/SoD | RBAC por perfil + SoD crítico; assinatura go/no-go: **Contador + TI + Direção** |
| D13 | NT 010 | **Fora do piloto**, bloqueio explícito na UI |
| D14 | Retenção/LGPD | **>=5 anos**, PII mascarada, backup e teste de restore |

## 3. Escopo do piloto enxuto (A)

### Incluído no piloto
- Emissão NFS-e para **SIGMA SERVIÇOS CONTÁBEIS** no município qualificado (pendente).
- Caso inicial: **serviços de contabilidade, R$ 1,00, tomador Aurum bit** (dados fiscais pendentes).
- Emissão, consulta/status, cancelar/substituir (antes de produção), DANFSe oficial, parametrização municipal, IBS/CBS completo para cenário do piloto, tomadas ADN NSU, RBAC/SoD, diagnóstico/homologação, dossiê.

### Fora do piloto (F8 ou decisão futura)
- NT 010 manifestação (bloqueio explícito).
- Multi-município/multi-empresa.
- A3/token, assinatura remota, controle central enterprise.
- PDF DANFSe local.
- Cobertura exaustiva de todos regimes/cenários não usados pelo piloto.

## 4. Gates críticos

| Gate | Critério | Status |
|---|---|---|
| F0a | Município qualificado (adesão SEFIN + parametrização disponível), contrato Swagger/XSD congelado com hash; validar regra **Fortaleza SEFIN 06/2026** (competência mínima por regime) | **PENDENTE** |
| F0b | Certificado A1 válido, credenciamento/mandato confirmado | **PENDENTE** |
| F1 | XSD real + builder/IBSCBS do cenário do piloto + golden cases validados pelo contador | PENDENTE |
| F2 | 1 emissão PR autorizada com protocolo/chave reais | PENDENTE |
| F3 | Cancelar/substituir aceitos em PR | PENDENTE |
| F7 | DODs PASS + runbook go/no-go assinado por Contador+TI+Direção | PENDENTE |

## 5. Modelo de deployment e controles

- **Modelo:** Electron desktop local controlado, SQLite/vault local, acervo filesystem.
- **Certificado:** A1 no cofre local; importar/usar restrito a Admin/TI; senha protegida; rotação/revogação documentada.
- **Travas:** PR padrão; produção exige `nfseRealTransportEnabled` + `nfseProductionEnabled` + permissão Admin/TI + confirmação forte.
- **Kill-switch:** desabilitar por empresa/global; critérios de aborto: rejeição >10% em 50, duplicidade, XSD pós-assinatura, divergência fiscal confirmada pelo contador, instabilidade mTLS/SEFIN crítica.
- **Auditoria:** append-only com hash encadeado, dossiê por nota exportável.

## 6. Mapa de telas (MVP enxuto)

| Tela | Status | Aceite MVP |
|---|---|---|
| `/nfse` Empresas | Existe | Empresa piloto visível, readiness básico, badge ambiente |
| `/nfse/painel` | Existe | Ambiente/cert/pendências claros; notas/coletas/fila |
| `/nfse/emitir` | Existe | Wizard com pré-validação XSD, parametrização, resumo fiscal, bloqueios |
| Detalhe nota + eventos | Nova/ajuste | XML/protocolo/chave/timeline/cancelar/substituir |
| Parametrização | Nova | Consulta município/serviço/competência, fonte/vigência/cache |
| Diagnóstico | Nova | Checks pass/fail (cert, mTLS, XSD, flags, parametrização, versão) |
| Homologação | Nova | Casos piloto, evidências, checklist, exportação |
| Integração (Admin) | Nova | Ambiente, cert A1, teste mTLS, flags, versões |
| Fila/Rejeições | Existe | Erro normalizado, campo, ação, retry, sem duplicar |
| Tomadas | Existe | ADN NSU consulta/dedup/arquivamento XML/PDF |

## 7. Modelo técnico mínimo

| Tema | Regra | Teste |
|---|---|---|
| Idempotência | UUID por intenção; consulta pré-DPS antes de retry | Sem duplicidade em timeout |
| Sequência | Lock `clientId+serie+ambiente`; reconciliar portal | Sem número duplicado |
| Retry | 3 tentativas para 429/5xx/timeout com backoff; fiscal 4xx não auto-retry | Transiente recupera; fiscal guia correção |
| Evento | XML assinado Anexo II; idempotência por chave/tipo/hash | Cancelar/substituir aceitos PR |
| DANFSe | API oficial; falha = fila/retry; entrega bloqueada com pendência | NFSe autorizada não perde validade |
| Parametrização | Fonte+data+vigência no snapshot; cache TTL | Bloqueio produção se indisponível |

## 8. Taxonomia de rejeições (inicial)

| Código/situação | Classe | Ação UI | Confirmação |
|---|---|---|---|
| E1577, E1549, E1554 | Validação fiscal | Mensagem + campo + correção guiada | Confirmar manual oficial |
| E1000/remapeamento RTC | IBS/CBS/RTC | Mapear CST/cClassTrib/cIndOp | Confirmar manual oficial |
| 14.14 | Validação | Mensagem + campo | Confirmar manual oficial |
| E1543,E1547,E1552,E0675 | Legado desligado | Não depender | Confirmar vigência |
| 401/403 mTLS | Auth/cert | Verificar cert/credenciamento | Teste |
| 409/duplicidade | Idempotência | Consultar antes de reenviar | Teste |
| 429/5xx/timeout | Transiente | Backoff/retry/fila | Teste |

## 9. Casos de homologação (piloto enxuto)

Obrigatórios: emissão simples R$1,00 autorizada; rejeição por campo + correção; retry idempotente; consulta por chave; cancelar; substituir; DANFSe oficial ou pendência registrada; parametrização consultada; tomada ADN NSU (se escopo mantido).  
Condicionais ao piloto: retenções, obra 07.xx, exterior/não identificado, CNPJ alfanumérico em caso real.

## 10. DoD verificável (resumo)

- DOD1 XSD real por ambiente (CI).  
- DOD2 Emissão PR autorizada com protocolo/chave reais.  
- DOD3 Idempotência sem duplicidade.  
- DOD4 Cancelar/substituir aceitos em PR.  
- DOD5 Parametrização rastreável no snapshot.  
- DOD6 IBS/CBS correto para cenário do piloto, validado pelo contador.  
- DOD7 DANFSe oficial integrada; falha gera fila/pendência, entrega bloqueada.  
- DOD8 Tomadas NSU deduplicadas/arquivadas.  
- DOD9 UI/status real, sem simulado hardcoded.  
- DOD10 RBAC/SoD por perfil.  
- DOD11 CNPJ alfanumérico preservado.  
- DOD12 Runbook go/no-go assinado Contador+TI+Direção; kill-switch e restore testados.

## 11. Cronograma enxuto (12–16 semanas)

| Fase | Semanas | Saída |
|---|---:|---|
| F0a Contratos/qualificação | 1 | Manifesto versões/hash, Swagger congelado, município qualificado, taxonomia rejeições |
| F0b Cert/credenciamento (paralelo) | 1-4 | A1 válido, mandato, credenciamento PR |
| F1 XSD/fiscal/RBAC base | 2-4 | Validador, builder, IBS/CBS cenário piloto, golden cases |
| F2 Emissão PR real | 2-3 | Primeira nota autorizada R$1,00 em PR |
| F3 Eventos | 1-2 | Cancelar/substituir aceitos |
| F4 Parametrização | 1-2 | Fonte rastreável |
| F5 DANFSe+Tomadas | 1-2 | DANFSe oficial/fila; NSU básico |
| F6 UX/Homologação | 1-2 | Diagnóstico, homologação, RBAC completo |
| F7 Piloto produção | 1-2 | Go/no-go assinado, kill-switch testado |

## 12. Pendências imediatas (preciso destes dados)

1. ~~CNPJ da SIGMA SERVIÇOS CONTÁBEIS~~ — recebido: **53.795.990/0001-68** (confirmar titular/cadastro).  
2. ~~Município/IBGE/UF da emissão~~ — recebido: **Fortaleza / 2304400 / CE** (confirmar adesão SEFIN/parametrização; observar SEFIN 06/2026).  
3. ~~Regime tributário da SIGMA~~ — recebido: **Simples Nacional** (confirmar anexo/faixa/sistemática).
4. ~~Endereço~~ — confirmado: Rua Cônego de Castro, 5185, Canindezinho, CEP 60763-433, Fortaleza/CE, cMun 2304400, sem complemento, mesmo endereço SIGMA/Aurum bit.
5. ~~Mapeamento fiscal~~ — confirmado pelo contador: cTribNac **17.02.02**, cTribMun **170202003**, NBS **118064000**, CST **000**, cClassTrib **000001**, cIndOp **100302**; Simples **6%**; ISS **2,01%**; ISS não retido; sem retenções federais/municipais (R$1,00, Fortaleza 2304400).
6. ~~Certificado A1 no cofre~~ — confirmado: válido e credenciado no PR (reconfirmar validade/mandato/habilitação efetiva no gate F2).
7. ~~Efeito fiscal real~~ — homologação primeiro.
8. ~~Responsáveis/datas-alvo~~ — contador confirmou não vincular agora; decisão registrada. Papéis Contador/TI/Direção permanecem obrigatórios no go/no-go D12.
