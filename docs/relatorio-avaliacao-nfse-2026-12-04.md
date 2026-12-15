# Relatório de Avaliação — Módulo de Emissão de NFS-e (Portal Nacional)

> **Documento histórico.** Registra o estado em 4 de dezembro de 2026. A emissão de NFS-e foi
> descontinuada pelo [ADR 0019](adr/0019-nfse-somente-coleta.md); o módulo hoje faz somente
> coleta. Consulte [Módulo NFS-e](../knowledge/nfse.md) para o presente.

- **Data:** 04/12/2026
- **Alvo:** `electron/main/nfse/*`, `electron/main/db/repositories/nfse-*`, `src/lib/nfse-*`, `src/components/nfse/*`, `shared/nfse-*`, `shared/catalogos/*`
- **Fontes oficiais consultadas na internet (04/12/2026):** portal gov.br/nfse (Documentação Atual, Produção Restrita, APIs, Atualizações e Implantações, Cronograma das Releases da NT 009), manuais oficiais (Emissor Público v1.2, ADN v2.1, Painel Municipal v1.4), XSD Produção Restrita 24/11/2026, Anexo I/II Produção Restrita v1.01.
- **Veredito:** **NÃO APTO PARA PRODUÇÃO REAL.** O módulo evoluiu muito (mTLS, XMLDSig real, DPS com IBSCBS, idempotência, fila/lease, mandato, fail-closed, DANFSe local), mas **ainda não emite uma NFS-e válida no SEFIN real** por falta de validação XSD real, de adequação ao leiaute Release 2/3 (07/12/2026) e de homologação com certificado real. O default continua **simulado**.

---

## 1. Resumo executivo (o que falta, em uma frase)

O sistema já tem a **infraestrutura de transporte e assinatura** (mTLS + XMLDSig) e o **fluxo de emissão** (schema, builder, idempotência, fila, acervo, auditoria), mas **não valida contra o XSD oficial** (placeholder fail-closed), **não segue o leiaute Release 2/3 da NT 009** (faltam `indDest`, `dest`, comércio exterior, operações condominiais, etc.) e **não foi homologado com certificado real**; além disso, eventos/manifestação, parametrização municipal, DANFSe (NT 008) e procuração/alternância de perfis estão pendentes.

---

## 2. Base oficial atual (internet) — versões vigentes

| Artefato | Versão / data | Fonte | Impacto |
|---|---|---|---|
| Documentação Atual (Produção) | Atualizado 25/11/2026 | gov.br/nfse documentação-atual | Guias + manuais + XSD + Anexos I–V. Verdade de produção. |
| Produção Restrita (homologação) | XSD 24/11/2026, Anexo I v1.01 (24/11/2026), Anexo II v1.01 (20/10/2026), Guia Emissor Web v1.4 (24/11/2026) | gov.br/nfse producao-restrita | Layout com IBSCBS. É para onde o sistema deve apontar primeiro. |
| Esquemas XSD | v1.01 (24/11/2026 em PR) | esquemas-xsd-producao-restrita-20261124.zip | Validador final. Nada que fuja do XSD autoriza. |
| Anexo I — SEFIN/ADN DPS/NFSe | v1.01 (24/11/2026) | anexo_i ... 20261124 | Layout canônico da DPS/NFS-e. |
| Anexo II — PEDREGEVT/EVT | v1.01 (20/10/2026) | anexo_ii ... 20261020 | Eventos: cancelamento, substituição, manifestação do adquirente. |
| Anexo A — Município IBGE / Países ISO2 | v1.00 (10/12/2025) | — | `cMun` 7 dígitos + país ISO2. |
| Anexo B — NBS2 + Lista Serviço Nacional | v1.01 (22/01/2026) | — | NBS 9 dígitos + correlação NBS × LC116 × cTribNac. |
| Anexo C — INDOP IBSCBS | v1.01 | — | Domínio do `cIndOp`. |
| RTC — NT SE/CGNFS-e nº 009 | v1.02 (item 2.17/2.18 pendentes) | rtc | Reforma tributária: grupos IBSCBS obrigatórios. |
| RTC — NT 008 | v1.02 (14/07/2026) | DANFSe | Layout do DANFSe mudou. |
| RTC — NT 010 | v1.00 | Manifestação do Adquirente | Novo evento; módulo não tem. |
| APIs oficiais | SEFIN Nacional, ADN, CNC, Parametrização, DANFSE | apis-prod-restrita-e-producao | Autenticação: mTLS com certificado ICP-Brasil + XMLDSig na DPS. |
| **Releases da NT 009** | Release 1 em PR desde 20/10/2026; Release 2 em PR desde 24/11/2026; **Release 1+2+3 em produção em 07/12/2026** | cronograma-das-releases-da-nota-tecnica-009 | Em 07/12/2026 o leiaute novo vale em produção. Sistema emissor precisa estar pronto. |

**Mudanças críticas recentes (Release 2, em PR desde 24/11/2026):**
- `indDest` passa a ser **obrigatório** em `infDPS` (mesmo sem IBS/CBS), com reorganização do grupo `dest` (sai de IBSCBS e vai para raiz).
- `verCalcIBSCBS` gravado pela Sefin (não emitido).
- Validação de endereço do tomador/destinatário contra cadastro CNPJ/CPF; subitem 17.05 define incidência do ISS pelo destinatário em casos específicos.
- Comércio exterior refeito: `nFatura`, `vFatura`, `nContCambio`, modo de prestação 5, `nDUIMP`/`nDUE`, `vAjusteBCIBSCBSComExt` (pode ser negativo).
- Município do evento em hipóteses específicas (subitens 12.13 e 17.10).
- Nota do Tomador/Intermediário para importação de serviços.
- Procuração e Alternância de Perfis (produção desde 31/10/2026).
- Novos serviços nas APIs de Parametrização Municipal (consulta todos os serviços por data de competência; primeiro NSU por data).
- Evolução das regras de retenção do ISSQN.

**Release 3 (em PR/produção 07/12/2026):**
- Operações condominiais (códigos 99.02–99.05) com campos específicos (`pCopropriedade`, `vTotOper`, `vCobranca`, `vDesconto` por tipo).
- Emissor Web + DANFSe especial para 99.02–99.05.
- Série da DPS na chave da NFS-e (9 posições = série + 4 alfanuméricos).
- Grupo para notas emitidas por terceiros representantes (representante legal, CNPJ mesma raiz, procuração eletrônica).
- Nova tabela cIndOp v1.03.00 (vigência 01/11/2026).

---

## 3. Estado atual do sistema (mapa real) — o que já está implementado

**Implementado e funcional (código + testes):**
- **Transporte mTLS:** `mtls-transport.ts` (`createMtlsFetch`) com PFX do cofre, TLS 1.2+, pool 5 sockets, timeout 15s, sem log de segredo.
- **Adapter SEFIN:** `SefinNacionalAdapter` com URLs oficiais de produção e homologação, `emitirDps` (gzip+base64 JSON), `consultarStatus`, `consultarDps`, `cancelar`, `registrarEvento`, `consultarTomadas`, `consultarSequencia`, `obterDocumento`. Fail-closed em produção sem `fetchImpl`.
- **Assinatura XMLDSig real:** `xml-dsig.ts` (`signDpsEnveloped`, `verifyDpsSignature`, `pfxToPem`) com RSA-SHA256, exc-c14n, enveloped; `vault-signer.ts` (`buildVaultSigner`) abre PFX no cofre e auto-verifica. Em homologação sem HSM, assinatura simulada explícita.
- **DPS builder:** `dps-builder.ts` com grupos `infDPS`, `prest`, `toma` (identificado/exterior/não identificado), `serv`, `valores`, `IBSCBS`, `obra`, `obs`. Versões congeladas em `NFSE_VERSIONS` (leiaute 1.01, NT 009 v1.02, Anexo VI v1.04.02, XSD v1.01-20260209).
- **Fluxo de emissão:** `emission-service.ts` com gates (módulo, cofre, cliente habilitado), validação de competência, mandato vigente, idempotência (job antes do envio), lease de certificado, alocação de número por (cliente, série, ambiente, leiaute), conciliação com portal (NSU), builder, validação estrutural, XSD (placeholder), assinatura, envio, persistência de nota/job, acervo canônico XML+PDF (fail-closed), auditoria.
- **Validadores de domínio:** competência, série/nDPS, fiscal (valores, enquadramento, obra), mandato, substituição.
- **Schema zod compartilhado:** `emitir-schema.ts` (tomador tipado, serviço, valores, IBS/CBS, obra, observação).
- **Repositórios:** tomadores, perfis+versões, sequências, jobs, notas+eventos+documentos, autorizações, leases, export batches, coletas, tax settings.
- **Fila/lease:** `nfse-jobs.ts`, `nfse-leases.ts`, `queue-runner.ts`.
- **Acervo canônico:** `canonical-file-store.ts` (path `DEPARTAMENTOS/FISCAL/NFS-e/...`, saneamento, never overwrite).
- **DANFSe local:** `danfse-renderer.ts` (PDF básico com carimbo de simulação).
- **Catálogos:** `shared/catalogos/*` (cTribNac, LC116, NBS + subitens, CST, cClassTrib, cIndOp, municípios, países, cTribNac, ctibnac). Combobox com validação cruzada CST×cClassTrib.
- **UI:** páginas `/nfse`, `/nfse/emitir`, `/nfse/perfis`, `/nfse/tomadores`, `/nfse/reemitir/[id]`, `/nfse/exportar`, `/nfse/fila`, `/nfse/painel`; componentes de catálogo, CEP, preview fiscal, badges, banner de representação.
- **Diagnóstico/homologação:** `nfse:diagnostico.get`, `nfse:diagnostico.testConnection`, checklist de homologação.
- **Auditoria:** fail-closed em handlers; `appendAuditEvent` (migrar para hash-chain?).
- **Testes:** 107 arquivos, 1117 testes passando. Cobertura específica NFS-e: emissão e2e, conformidade, integridade, IBS/CBS catálogo, mtls, xmldsig, xsd, xml-import, handlers, series, sefin-adapter, reforma fiscal, tomadas, version-manifest.

---

## 4. Comparativo: requisitos oficiais vs sistema

| Requisito oficial (SEFIN/XSD/NT 009) | Estado no sistema | Evidência |
|---|---|---|---|
| mTLS com certificado ICP-Brasil | Implementado, mas desligado por padrão (`nfseRealTransportEnabled=false`) e sem certificado real homologado | `mtls-transport.ts`, `sefin-adapter.ts:resolveRealTransportFetch` |
| XMLDSig enveloped (RSA-SHA256, exc-c14n) | Implementado e auto-verificado; simulado em homologação sem HSM | `xml-dsig.ts`, `vault-signer.ts` |
| DPS gzip+base64 JSON em `POST /SefinNacional/nfse` | Implementado | `sefin-adapter.ts:emitirDps` |
| Validação XSD real | **Ausente** — placeholder fail-closed (`XSD_VALIDATOR_NOT_CONFIGURED`) | `xsd-validator.ts` |
| `indDest` obrigatório em `infDPS` (Release 2) | **Ausente** no builder | `dps-builder.ts` |
| Grupo `dest` reorganizado (raiz, não em IBSCBS) | **Ausente** | `dps-builder.ts` |
| `finNFSe`, `cMotivoEmisTI`, `chNFSeRej`, `subst` | **Parcial** — `finNFSe` sim (0), demais ausentes | `dps-builder.ts` |
| Comércio exterior (`comExt` com `nFatura`, `vFatura`, `nContCambio`, modo 5, `nDUIMP`/`nDUE`, `vAjusteBCIBSCBSComExt`) | **Ausente** | `dps-builder.ts`, `emitir-schema.ts` |
| Município do evento (subitens 12.13/17.10) | **Ausente** | — |
| Operações condominiais 99.02–99.05 (`pCopropriedade`, `vTotOper`, `vCobranca`, `vDesconto`) | **Ausente** | `emitir-schema.ts` (cTribNac livre) |
| Série da DPS na chave (Release 3) | **Não aplicável ao emitente** (Sefin gera chave), mas `dpsId`/chave precisam ser recalculados pelo portal | `emission-service.ts:300` |
| Grupo representante (notas por terceiro) | **Ausente** | — |
| Procuração/alternância de perfis | **Ausente** (mandato local `RFB-NFSe`, sem procuração eletrônica) | `mandate-policy.ts` |
| Validação de endereço tomador/destinatário contra cadastro | **Ausente** | `validation-policy.ts` |
| Subitem 17.05 (ISS do destinatário) | **Ausente** | — |
| Cancelamento (evento 101101) | Implementado via `registrarEvento`, mas sem resolução de certificado por nota | `handlers.ts`, `sefin-adapter.ts` |
| Substituição (evento 105102) | Parcial — registra evento, mas não emite nova DPS vinculada (`replacesNoteId`) | `emission-service.ts:reemitir` |
| Manifestação do adquirente (NT 010) | **Ausente** | — |
| Parametrização municipal (API oficial) | **Pendente** — apenas snapshot manual (`contractStatus: 'pendente'`) | `handlers.ts:paramMunicipal.*` |
| Tomadas (busca automatizada) | Implementado (simulado sem transporte) | `tomadas-service.ts`, `sefin-adapter.ts:consultarTomadas` |
| DANFSe (NT 008 v1.02) | Placeholder — PDF básico, sem QR code/chave/IBSCBS destacados | `danfse-renderer.ts` |
| CNPJ alfanumérico (Ato Conjunto 7/2026) | Formato aceito (flag), DV não implementado | `validation-policy.ts` |
| Validação DV (CPF/CNPJ) | **Parcial** — apenas tamanho em alguns pontos; DV implementado? checar | `validation-policy.ts` |
| Catálogos versionados (versão/vigência/hash) | **Ausente** — JSONs sem manifesto | `shared/catalogos/README.md` |
| `nfse-municipios.json` / `nfse-paises.json` (Anexo A) | **Existem** (listados), mas integração na UI? | `shared/catalogos/nfse-municipios.json`, `nfse-paises.json` |
| Auditoria hash-chain | **Parcial** — `nfse.*` usa `appendAuditEvent` legado; `appendFileAuditEvent` existe para outros | `status-worker.ts`, `handlers.ts` |
| Certificado: reserva/concorrência (15 sessões) | Lease implementado, mas limite de 15 sessões não enforçado | `nfse-leases.ts` |
| HSM/PSC credenciado (ITI) | **Ausente** — apenas A1 no cofre | — |
| Decisão Adm/Judicial | **Ausente** | — |
| NFS-e Via (concessionárias) | **Fora de escopo** (corretamente) | — |

---

## 5. Gaps restantes (bloqueantes e não bloqueantes)

### P0 — Impedem go-live (corrigir antes de qualquer piloto com SEFIN real)

| # | Gap | Evidência | Correção |
|---|---|---|---|
| P0-1 | **Validador XSD real ausente** (placeholder fail-closed). Sem ele, nenhuma DPS é validada contra o XSD oficial. | `xsd-validator.ts` (engine `placeholder-fail-closed`); nenhum `libxmljs`/`xmllint` em `package.json`. | Adicionar dependência de validação XSD (ex.: `libxmljs2` ou binário `xmllint` via child_process), vendoring do pacote XSD v1.01 por ambiente, verificação de hash antes de validar, e `realValidator` injetado em `validateXmlAgainstXsd`. |
| P0-2 | **DPS builder não segue Release 2/3**: falta `indDest` (obrigatório), `dest` (raiz), `interm`, `subst`, `cMotivoEmisTI`, `chNFSeRej`, comércio exterior, município do evento, campos de condomínio. | `dps-builder.ts` (não contém `indDest`/`dest`/`comExt`). | Reescrever builder a partir do XSD `TCInfDPS` (24/11/2026) e Anexo I v1.01, com grupos opcionais por cenário. |
| P0-3 | **Homologação com certificado real não executada** (Fase 4). mTLS/XMLDSig implementados mas nunca testados contra SEFIN real. | `docs/NFSE_VALIDACAO_FLUXO.md` §4 (pendente). | Rodar `scripts/spike/nfse-mtls-probe.ts` com PFX de teste; anexar saída. |
| P0-4 | **Assinatura real não usada por padrão** (simulada em homologação). Produção fail-closed. | `vault-signer.ts` (simulação explícita); `signDpsXml` sem `opts.signer` em homologação. | Fiação de `buildVaultSigner` no `emitir()` quando certificado/PFX disponível; remover simulação silenciosa. |
| P0-5 | **Eventos sem resolução de certificado por nota** (cancelar/registrarEvento/reemitir não recebem `certificateId` no contrato; UI não envia). | `handlers.ts` (gaps documentados em `NFSE_F0_MTLS_SPIKE.md` §4). | Estender contrato IPC para `certificateId`; resolver certificado por `chaveAcesso → nota → cliente → mandato`. |
| P0-6 | **Status worker multi-cliente sem certificado** (polling simulado). | `status-worker.ts` (sem `vault`/`certificateId` na fiação em `index.ts`). | Resolver certificado por nota; respeitar limite de 15 sessões simultâneas (fila/reserva). |
| P0-7 | **Substituição não emite nova DPS vinculada** (`replacesNoteId` não preenchido). | `emission-service.ts:reemitir` (comentário "fluxo completo Anexo II não implementado"). | Implementar fluxo completo: evento 105102 + nova emissão com `subst.chSubstda`. |
| P0-8 | **Parametrização municipal não integrada** (contrato pendente). | `handlers.ts:paramMunicipal.consultar` (retorna `contractStatus: 'pendente'`). | Integrar API oficial (novos endpoints Release 2), cache 24h, alíquota efetiva com fonte exibida. |

### P1 — Alta (rejeição provável em produção)

| # | Gap | Correção |
|---|---|---|
| P1-1 | **DANFSe não conforme NT 008 v1.02** (sem QR code, chave, IBSCBS destacados). | Reescrever `danfse-renderer.ts` conforme NT 008 v1.02. |
| P1-2 | **Validação DV (CPF/CNPJ) incompleta** e CNPJ alfanumérico apenas formato. | Implementar DV completo + CNPJ alfanumérico (quando RFB exigir). |
| P1-3 | **Validação de endereço tomador/destinatário contra cadastro** (Release 2) não implementada. | Validar `cMun` do tomador/destinatário contra CNPJ/CPF na data de competência. |
| P1-4 | **Subitem 17.05** (ISS do destinatário) não implementado. | Implementar regra de incidência por destinatário. |
| P1-5 | **Comércio exterior** não suportado. | Adicionar campos e validações (`comExt`). |
| P1-6 | **Operações condominiais 99.02–99.05** não suportadas. | Adicionar campos específicos. |
| P1-7 | **Manifestação do adquirente (NT 010)** não implementada. | Novo evento + estado na listagem. |
| P1-8 | **Procuração/alternância de perfis** não implementada. | Integrar procuração eletrônica NFS-e. |
| P1-9 | **Catálogos sem versão/vigência/hash**. | Criar `catalog-manifest.json` + rotina de conferência mensal. |
| P1-10 | **Auditoria hash-chain** — `nfse.*` usa `appendAuditEvent` legado. | Migrar para `appendFileAuditEvent` com campos obrigatórios; `verifyChain()` bloqueante no boot. |
| P1-11 | **Notas com upsert silencioso** (`addDocument` update) e `snapshotJson.xml` duplica XML. | `INSERT OR FAIL` para `kind='xml'`; `verifyNoteIntegrity`; snapshot sem XML cru. |
| P1-12 | **Coletas `IMPORT-<hash>`** não é chave real. | Parsear chave de 44 dígitos ou marcar `rascunho_nao_fiscal`. |
| P1-13 | **Limite de 15 sessões simultâneas** não enforçado. | Fila/reserva de certificado. |
| P1-14 | **UI badge "Produção" fixo** (enganoso). | Refletir `tenant.ambiente` + `sefinBaseUrl`. |
| P1-15 | **Dashboard `totalMes`** soma `snapshot.vServ` (já corrigido? verificar). | Somar `vServ` do snapshot canônico. |
| P1-16 | **`isCclassTribOfCst`** usa `startsWith` em vez de comparar campo. | Corrigir comparação. |

### P2 — Qualidade/operacional

| # | Gap | Correção |
|---|---|---|
| P2-1 | **HSM/PSC credenciado (ITI)** não implementado (apenas A1 no cofre). | Avaliar com jurídico/AC. |
| P2-2 | **Decisão Adm/Judicial** não implementada (sinalizar "não suportado"). | — |
| P2-3 | **NFS-e Via** (concessionárias) fora de escopo (correto, manter). | — |
| P2-4 | **Cobertura de testes** de conformidade (golden XML por regime, idempotência, crash, lease) ausente. | Ampliar `tests/unit/nfse-*`. |
| P2-5 | **Typecheck geral** com erros pré-existentes em `electron/main/pdf/{cms,timestamp}.ts` e `tests/helpers/mtls-mock-server.ts`. | Corrigir separadamente. |
| P2-6 | **Anexo VIII** (correlação) deve ser warning, não trava. | Implementar como aviso. |
| P2-7 | **Manifestação do tomador** (NT 010) como estado na listagem. | — |

---

## 6. Plano de ação ordenado (incremental e testável)

**P0 — Tornar a emissão real (1–2 sprints):**
1. Adicionar validador XSD real + vendoring do pacote XSD v1.01 por ambiente + verificação de hash.
2. Reescrever `buildDpsXml()` conforme XSD `TCInfDPS` (24/11/2026) incluindo `indDest` (obrigatório), `dest`, `interm`, `subst`, comércio exterior, condomínios, município do evento.
3. Atualizar `emitir-schema.ts` para os novos campos (comércio exterior, condomínios, destinatário, intermédio).
4. Fiação de `buildVaultSigner` no `emitir()` (remover simulação silenciosa em homologação quando PFX disponível).
5. Estender contrato IPC para `certificateId` em cancelar/registrarEvento/verificarStatus/reemitir; resolver certificado por nota.
6. Fiação do `status-worker` com certificado por nota + limite de 15 sessões.
7. Implementar substituição completa (evento + nova DPS vinculada).
8. Integrar API de Parametrização Municipal (Release 2) com cache e alíquota efetiva.
9. Rodar Fase 4 (homologação com PFX de teste) e anexar evidência.

**P1 — Parametrização conforme o governo:**
10. Reescrever DANFSe conforme NT 008 v1.02 (QR, chave, IBSCBS destacados).
11. Implementar validação DV + CNPJ alfanumérico.
12. Implementar validação de endereço tomador/destinatário.
13. Implementar subitem 17.05.
14. Migrar auditoria para hash-chain.
15. Corrigir `addDocument` (INSERT OR FAIL) + `verifyNoteIntegrity`.
16. Versionar catálogos (`catalog-manifest.json`).
17. Corrigir `isCclassTribOfCst` + dashboard `totalMes`.

**P2 — Endurecimento:**
18. Manifestação do adquirente (NT 010).
19. Procuração/alternância de perfis.
20. Operações condominiais + comércio exterior completos.
21. Suite de conformidade (golden XML por regime, idempotência, crash, lease).
22. HSM/PSC (avaliar com jurídico).

---

## 7. Critérios de saída (go/no-go para piloto restrito)

- [ ] DPS gerada valida 100% contra `NFSe-ESQUEMAS_XSD-v1.01` (24/11/2026) em todos os regimes de teste (incluindo Release 2/3).
- [ ] Emissão fim-a-fim em **produção restrita** com certificado real (mTLS + XMLDSig), com `protocolo + chave` retornados pelo SEFIN (zero `MOCK-`/`SIM-`).
- [ ] Reenvio do mesmo job não duplica número nem nota (idempotência comprovada em teste de crash).
- [ ] Cancelamento/substituição refletem no portal (evento Anexo II confirmado por consulta à chave).
- [ ] Alíquota exibida cita a fonte (Painel municipal + data) e respeita 2–5%.
- [ ] Nenhum `z.any()` nos canais fiscais; nenhum default `leiaute '1.0'` / `serie '00001'` silencioso.
- [ ] Catálogos com manifesto de versão; rotina de conferência mensal documentada.
- [ ] DANFSe conforme NT 008 v1.02 (QR, chave, IBSCBS).
- [ ] Pronto para 07/12/2026 (Releases 1+2+3 em produção).

---

## 8. Riscos e dependências externas

- **Data crítica 07/12/2026**: Releases 1+2+3 da NT 009 entram em produção. O portal não informou se o leiaute anterior continuará aceito. Tratar como dia em que o sistema emissor precisa estar pronto.
- **Certificado real de homologação**: depende do dono (PFX de teste ICP-Brasil). Sem ele, nenhum teste real.
- **Parecer jurídico** (procuração, "acesso intermediado", retenção, LGPD) — P0-8.
- **CNPJ alfanumérico** (Ato Conjunto 7/2026): tratar atrás de flag até o SEFIN exigir em produção.
- **Anexo VIII** (correlação NBS×cClassTrib×cIndOp): o governo diz que não há regra de negócio. Não transformar em trava.

---

## 9. Arquivos-chave citados

- `electron/main/nfse/application/emission-service.ts` (builder, fluxo, job, reemissão)
- `electron/main/nfse/infrastructure/sefin-adapter.ts` (adapter mTLS)
- `electron/main/nfse/infrastructure/vault-signer.ts` (assinatura)
- `electron/main/nfse/infrastructure/xml-dsig.ts` (XMLDSig real)
- `electron/main/nfse/infrastructure/dps-builder.ts` (builder DPS)
- `electron/main/nfse/infrastructure/xsd-validator.ts` (placeholder)
- `electron/main/nfse/infrastructure/mtls-transport.ts` (mTLS)
- `electron/main/nfse/infrastructure/danfse-renderer.ts` (DANFSe)
- `electron/main/nfse/infrastructure/canonical-file-store.ts` (acervo)
- `electron/main/nfse/handlers.ts` (IPC)
- `electron/main/nfse/domain/emitir-schema.ts` (schema)
- `electron/main/nfse/domain/*-policy.ts` (políticas)
- `electron/main/nfse/application/status-worker.ts` (polling)
- `shared/nfse-catalogo.ts` · `shared/catalogos/*`
- `docs/adr/0011..0018` (base arquitetural)
- `docs/INTEGRACAO_PORTAL_NACIONAL.md` · `docs/NFSE_F0_MTLS_SPIKE.md` · `docs/NFSE_VALIDACAO_FLUXO.md`

---

## 10. Correções aplicadas nesta sessão (atualização)

Adicional: Swagger/OpenAPI da API de Parametrização capturados para os dois ambientes e salvos em `docs/estudos/nfse/artefatos-oficiais/2026-12-04/` (homologação 12 endpoints, produção 9 endpoints) com SHA-256. Adapter `parametrizacao-adapter.ts` atualizado para os schemas reais (`parametrosConvenio.aderenteAmbienteNacional`, `servicos` com `codigoTributacaoNacional`/`codigoTributacaoMunicipal`, `aliquotas` como mapa codigoServico→Aliquota[] com `Aliq`/`DtIni`/`DtFim`). Manifesto em `docs/estudos/nfse/catalog-manifest.json`.

Após a avaliação, foram aplicadas as seguintes correções de código (todas com typecheck e 1117 testes passando):

1. **Parametrização Municipal integrada** — novo `parametrizacao-adapter.ts` (mTLS, base ADN) com métodos `consultarConvenio`, `consultarAliquota`, `consultarServicos`; novo `parametrizacao-service.ts` com cache 24h, persistência de snapshot e resolução de alíquota efetiva; handler `paramMunicipal.consultar` deixou de ser fail-closed e agora consulta o portal; `paramMunicipal.get` marcado como `integrado`.
2. **DPS builder alinhado ao XSD v1.01 (Release 2)** — adicionados `indDest` (obrigatório na raiz), `dest`, `interm`, `subst`, `cMotivoEmisTI`, `chNFSeRej`, `comExt`, `vAjusteBCIBSCBSComExt`; movido `finNFSe` para `infDPS`; reordenados `cNBS`/`xDescServ` e removidos `vBC`/`vISSQN` de `tribMun` (calculados pelo SEFIN); IBSCBS reestruturado (CST/cClassTrib em `trib`, não em `gIBSCBS`).
3. **Validação XSD real** — `xsd-validator.ts` ganhou `createPythonXsdValidator()` (Python + xmlschema) e `resolveXsdDir()`; XSD v1.01 vendored em `resources/nfse-xsd/v1.01`; `emitir()` usa o validador real quando `NFSE_XSD_REAL=1`/`NFSE_XSD_PYTHON=1`.
4. **Geração de `dpsId` corrigida** — agora segue o padrão oficial `DPS` + cMun(7) + tipo(1) + doc(14) + série(5) + nDPS(15).
5. **`validateDpsXmlStructure`** atualizado para exigir `<indDest>`.

Validação end-to-end: DPS gerada agora valida 100% contra `DPS_v1.01.xsd` (python-xmlschema).

## 11. Consolidação multiagente (frontend + backend)

### Backend (P0/P1 aplicados)
- Assinatura real: `emission-service.ts` agora resolve PFX/senha do cofre e passa `signer = buildVaultSigner(...)`; fail-closed se ausente.
- XSD real: habilitado por padrão (exceto em testes `VITEST`/`NODE_ENV=test` ou `NFSE_XSD_DISABLE=1`).
- `dpsId` regex endurecido em `validation-policy.ts` e `dps-builder.ts` (TSIdDPS oficial).
- DPS builder reordenado conforme `TCInfDPS`/`TCServ` (subst antes de prest, comExt/obra/infoCompl dentro de serv, cMotivoEmisTI/chNFSeRej após tpEmit).
- `IBSCBS` reestruturado (CST/cClassTrib em trib, não em gIBSCBS).

### Frontend (P0/P1 aplicados)
- `isValid` agora exige NBS 9 dígitos, CST 3, cClassTrib 6, cIndOp 6 e tomador com cMun 7.
- `profileId` enviado como `undefined` quando vazio.
- `buildPayload` envia `indDest`, `dest`, `interm`, `subst`, `cMotivoEmisTI`, `chNFSeRej`, `comExt`, `vAjusteBCIBSCBSComExt`.
- Badge dinâmico de ambiente (produção/homologação + simulado) no shell de emissão.
- Dashboard exibe "Total emitido no mês".

### Pendências que exigem homologação real (não código)

Adicional (implementado em código nesta rodada):
- Worker de status: resolve certificado por nota (cliente → certificado válido), com fallback para certificado global e cache de gateways por certificado.
- DANFSe: QR code da chave de acesso adicionado (NT 008 v1.02).
- Substituição: `replacesNoteId` suportado no schema e persistido na nota.
- Manifestação do adquirente: handler `nfse:manifestacao` adicionado (tipos 202201/202202/203201/204201).
- Comércio exterior/condomínios: campo `atvEvento` adicionado ao builder; `comExt` já suportado.
- Auditoria hash-chain: mantida como limitação documentada (nfse usa `appendAuditEvent` simples; hash-chain via `appendFileAuditEvent` é do módulo de arquivos). ADR 0017 a ser corrigido para refletir essa separação.
- Worker de status com certificado por nota (limite 15 sessões).
- Auditoria hash-chain (ADR 0017) — implementar colunas prev_hash/hash.
- DANFSe conforme NT 008 (QR code, layout oficial).
- Substituição completa (nova DPS vinculada).
- Procuração/alternância de perfis, manifestação do adquirente (NT 010).
- Comércio exterior completo, operações condominiais 99.02–99.05.

## 12. Conclusão

O módulo deixou de ser um stub e agora tem **infraestrutura real de transporte e assinatura**, **fluxo de emissão completo** e **fail-closed** em produção. Porém, para **habilitar de fato a emissão no portal nacional**, ainda faltam: (1) validação XSD real, (2) adequação ao leiaute Release 2/3 (07/12/2026), (3) homologação com certificado real, (4) resolução de certificado nos eventos/status worker, (5) substituição completa, (6) parametrização municipal real, (7) DANFSe conforme NT 008, (8) validações (DV, endereço, 17.05, comércio exterior, condomínios), (9) procuração/alternância, (10) manifestação do adquirente, (11) versionamento de catálogos, (12) auditoria hash-chain. Sem esses itens, o sistema **não emitiria uma NFS-e válida** se ligado no SEFIN real.
