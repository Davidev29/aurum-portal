# F0a — Plano de execução enxuto (F0a / F0b / F1)

> **Documento histórico.** Estudo datado de 3 de dezembro de 2026. A emissão de NFS-e foi
> descontinuada e removida do código ([ADR 0019](../../adr/0019-nfse-somente-coleta.md)); hoje o
> módulo NFS-e faz somente coleta de documentos do ADN Contribuintes. Este texto não descreve o
> escopo atual; consulte [Módulo NFS-e](../../../knowledge/nfse.md) para o presente.

- **Data:** 2026-12-03
- **Status:** Rascunho operacional F0a. Baseado no Plano v4 (`docs/estudos/nfse/08-plano-aptidao-producao.md`) e estudos 01-07.
- **Objetivo:** preparar o piloto enxuto (1 empresa / 1 município) para emissão real em Produção Restrita, com gate formal antes de qualquer produção.
- **Veredito atual:** **NÃO APTO PARA PRODUÇÃO**. F0a pode iniciar; F2 permanece bloqueado por pendências de credenciamento/certificado/dados fiscais.

## Decisões v4 incorporadas

| # | Decisão | Valor |
|---|---|---|
| D1 | Cenário | Piloto enxuto (12–16 semanas) |
| D2 | Go-live | Produção real piloto (P1), após gate PR |
| D3 | Eventos | Emissão+consulta MVP; cancelar/substituir antes da produção |
| D4 | DANFSe | API oficial; falha = bloquear entrega, registrar pendência, retry/fila; sem PDF local |
| D5 | Tomadas | Conciliação completa ADN NSU (MVP confirmado; pode ser faseada internamente, mas dentro do piloto enxuto) |
| D6 | IBS/CBS | Cálculo completo + XML completo para cenários do piloto |
| D7 | Certificado | A1 no cofre local |
| D8 | Deployment | Desktop local controlado |
| D9 | Ambiente/versões | PR padrão, produção dupla trava/admin; pacote do ambiente alvo |
| D10 | Parametrização indisponível | Bloquear produção; PR com justificativa auditada |
| D11 | CNPJ alfanumérico | Suportar e validar ponta a ponta |
| D12 | RBAC/SoD | RBAC por perfil + SoD crítico; assinatura go/no-go: Contador + TI + Direção |
| D13 | NT 010 | Fora do piloto, bloqueio explícito na UI |
| D14 | Retenção/LGPD | >=5 anos, PII mascarada, backup e teste de restore |

## Plano por fase

| Fase | Objetivo | Dependências | Responsáveis sugeridos | Artefatos de saída | Critério de aceite | Janela sugerida |
|---|---|---|---|---|---|---:|
| F0a | Contratos, versões e qualificação do piloto | Acesso ao portal gov.br, dados do piloto, estudos 01-07 | TI (lead), Contador/Fiscal, Admin | `f0a-matriz-versoes-ambiente.md`, `f0a-checklist-contratos.md`, `f0a-rejeicoes-map.md`, `f0a-checklist-piloto.md`, este plano; espelho Swagger/XSD com hash | Município qualificado, Swagger/XSD congelados com hash, taxonomia inicial de rejeições, pendências críticas nomeadas | 1 semana |
| F0b | Certificado, credenciamento e mandato | F0a iniciado; certificado A1 no cofre; dados empresa | TI/Admin (lead), Direção, Contador | Evidência de certificado válido, credenciamento PR, mandato/procuração, runbook de acesso | A1 válido para 53.795.990/0001-68, credenciamento/mandato confirmado em PR; dupla trava e kill-switch documentados | 1-4 semanas (paralelo) |
| F1 | XSD/fiscal/RBAC base do cenário piloto | F0a concluído; F0b em andamento; mapeamento fiscal exato | TI/Dev (lead), Contador/Fiscal, QA | Validador XSD, builder DPS aderente, golden cases, matriz de rejeições refinada, RBAC mínimo | XML valida no XSD do ambiente alvo; golden cases do piloto aprovados pelo contador; RBAC/SoD críticos ativos | 2-4 semanas |

## Dependências detalhadas

| Dependência | Tipo | Impacto se ausente | Dono sugerido | Status |
|---|---|---|---|---|
| Adesão SEFIN Nacional + parametrização Fortaleza/2304400 | Externa | Bloqueia F0a/F4/F2 | TI + Contador | PENDENTE CONFIRMAÇÃO |
| Regra Fortaleza SEFIN 06/2026 (competência mínima por regime) | Externa/fiscal | Risco de rejeição ou emissão indevida por competência | Contador | PENDENTE CONFIRMAÇÃO |
| Regime tributário da SIGMA | Fiscal | Bloqueia F1 e regras IBS/CBS | Contador | PENDENTE |
| Mapeamento fiscal exato (cTribNac, NBS, cClassTrib, CST, cIndOp) | Fiscal | Bloqueia golden case e emissão PR | Contador | PENDENTE |
| Endereço completo tomador Aurum bit | Cadastro | Bloqueia validação de DPS/tomador | TI/Operação | PENDENTE |
| Certificado A1 válido + credenciamento + mandato | Externa/infra | Bloqueia F2 | TI/Admin | PENDENTE |
| Swagger/XSD/NT oficiais congelados com hash | Documental | Risco de implementar contrato errado | TI | PENDENTE |
| Responsáveis e datas-alvo nomeados | Governança | Bloqueia F7/go-no-go | Direção | PENDENTE |

## Artefatos mínimos por fase

### F0a
- Matriz de versões por ambiente com SHA-256.
- Checklist de contratos com rotas ASSUMIDO - CONFIRMAR.
- Mapa de rejeições com status de confirmação.
- Checklist de piloto com pendências.
- Espelho local de Swagger/OpenAPI e XSD/anexos usados (fora deste arquivo, com hash).

### F0b
- Evidência de importação/validade do A1 no cofre.
- Evidência de credenciamento/mandato em PR.
- Procedimento de rotação/revogação de certificado.
- Teste de mTLS/handshake sem logar segredo.

### F1
- Validador XSD integrado ao pré-assinatura (fail-closed).
- Builder DPS por versão de ambiente.
- Golden cases: emissão simples R$1,00; rejeição; correção; campos IBS/CBS do piloto.
- Registro de versões congeladas no snapshot (leiaute, NT, anexos, XSD hash, ambiente).

## Critérios de aceite (gate)

| Gate | Critério objetivo | Evidência |
|---|---|---|
| F0a | Matriz de versões e contratos criada; hashes calculados para artefatos baixados; pendências críticas identificadas | Arquivos F0a + checksums + links oficiais |
| F0b | Certificado A1 utilizável em PR; credenciamento/mandato confirmados; dupla trava produção ativa | Log seguro de handshake/teste, print portal, config auditada |
| F1 | DPS do cenário piloto valida no XSD do ambiente alvo; cálculo IBS/CBS validado pelo contador; sem placeholder/mock | Relatório XSD, golden XML, aprovação contador |

## Riscos e mitigação

| Risco | Impacto | Mitigação |
|---|---|---|
| Contrato SEFIN/ADN assumido divergir do Swagger real | Alto | Congelar Swagger antes de codar; marcar ASSUMIDO - CONFIRMAR |
| XSD/NT diferente entre PR e produção | Alto | Matriz por ambiente; validar contra pacote do ambiente alvo |
| Regra Fortaleza SEFIN 06/2026 mal aplicada | Alto | Validar regime/competência antes de emitir; teste negativo |
| Certificado sem credenciamento/mandato | Bloqueador | Resolver em F0b antes de F2 |
| CNPJ alfanumérico corrompido por normalização | Alto | Auditoria ponta a ponta; testes com vetor oficial |
| DANFSe local confundido com oficial | Médio | D4: API oficial; PDF local proibido no piloto |

## Próximas ações imediatas (ordem)

1. Confirmar adesão/parametrização Fortaleza 2304400 e regra SEFIN 06/2026 para o regime da SIGMA.
2. Obter regime tributário e mapeamento fiscal exato do serviço de contabilidade.
3. Completar cadastro do tomador Aurum bit (endereço completo).
4. Confirmar titularidade/validade/credenciamento/mandato do A1 no cofre.
5. Baixar e hashear Swagger/XSD/anexos oficiais do ambiente alvo.
