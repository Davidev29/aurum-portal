# F0a — Checklist de qualificação do piloto (NFS-e Nacional)

> **Documento histórico.** Estudo datado de 3 de dezembro de 2026. A emissão de NFS-e foi
> descontinuada e removida do código ([ADR 0019](../../adr/0019-nfse-somente-coleta.md)); hoje o
> módulo NFS-e faz somente coleta de documentos do ADN Contribuintes. Este texto não descreve o
> escopo atual; consulte [Módulo NFS-e](../../../knowledge/nfse.md) para o presente.

- **Data:** 2026-12-03
- **Status:** Rascunho F0a. Usar como checklist operacional antes de F2 (primeira emissão real em Produção Restrita).
- **Regra:** item só pode ser marcado como concluído com evidência (print/log/snapshot/hash/data/responsável).

## 1) Identificação do piloto

| Item | Valor conhecido | Status | Evidência / responsável | Data |
|---|---|---|---|---|
| Empresa emissora | SIGMA SERVIÇOS CONTÁBEIS | Informado | PENDENTE CONFIRMAÇÃO (cadastro/contrato social) | PENDENTE |
| CNPJ emissora | 53.795.990/0001-68 | Informado | PENDENTE CONFIRMAÇÃO (Receita/portal) | PENDENTE |
| Município / IBGE / UF | Fortaleza / 2304400 / CE | Informado (confirmar) | PENDENTE CONFIRMAÇÃO | PENDENTE |
| Regime tributário | — | **PENDENTE (bloqueador F1)** | Contador/Fiscal | PENDENTE |
| Serviço principal | Serviços de contabilidade | Informado | PENDENTE CONFIRMAÇÃO | PENDENTE |
| Valor nota teste | R$ 1,00 | Informado | PENDENTE CONFIRMAÇÃO | PENDENTE |
| Efeito fiscal real | Homologação primeiro (sem efeito fiscal real no piloto inicial) | Informado | PENDENTE CONFIRMAÇÃO | PENDENTE |
| Volume mensal / SLA | — | PENDENTE | TI/Direção | PENDENTE |
| Datas alvo PR / produção | — | PENDENTE | TI/Direção | PENDENTE |

## 2) Tomador e dados da nota piloto

| Item | Valor conhecido | Status | Evidência / responsável | Data |
|---|---|---|---|---|
| Tomador | Aurum bit | Informado | PENDENTE CONFIRMAÇÃO (razão social completa) | PENDENTE |
| Documento tomador | 44.366.379/0001-23 (CNPJ) | Informado | PENDENTE CONFIRMAÇÃO | PENDENTE |
| Município tomador | Fortaleza/CE | Parcial | PENDENTE CONFIRMAÇÃO | PENDENTE |
| Endereço completo tomador | — | **PENDENTE** | Logradouro, número, bairro, CEP, cMun IBGE 7 dígitos | PENDENTE |
| E-mail/contato tomador | — | PENDENTE CONFIRMAÇÃO | Cadastro tomador | PENDENTE |
| Cenário piloto | Emissão simples R$ 1,00 | Informado; demais não confirmados | Definir: rejeição/correção, cancelar, substituir, tomada ADN | PENDENTE |

## 3) Mapeamento fiscal (bloqueador F1)

| Item | Valor conhecido | Status | Evidência / responsável | Data |
|---|---|---|---|---|
| cTribNac | — | **PENDENTE** | Contador/Fiscal; validar Anexo B vigente | PENDENTE |
| NBS | — | **PENDENTE** | Contador/Fiscal; validar Anexo B | PENDENTE |
| cClassTrib | "conforme serviços de contabilidade" (código exato pendente) | **PENDENTE validação contador/fiscal** | Código 6 dígitos exato + CST pai | PENDENTE |
| CST IBS/CBS | — | **PENDENTE** | Contador/Fiscal | PENDENTE |
| cIndOp | — | **PENDENTE** | Contador/Fiscal; validar Anexo VII/C vigente | PENDENTE |
| Alíquota ISS / retenções | — | PENDENTE | Parametrização municipal + cadastro fiscal | PENDENTE |
| Regime/Simples/MEI | — | **PENDENTE** | Contador/Fiscal | PENDENTE |
| Campos IBS/CBS completos do cenário | — | PENDENTE | Golden case validado pelo contador | PENDENTE |

## 4) Certificado, credenciamento e mandato

| Item | Valor conhecido | Status | Evidência / responsável | Data |
|---|---|---|---|---|
| Certificado A1 | No cofre | Informado | Confirmar importação, thumbprint, validade | PENDENTE |
| Titular do certificado | — | **PENDENTE** | Deve cobrir 53.795.990/0001-68 ou procurador autorizado | PENDENTE |
| Validade do certificado | — | **PENDENTE** | Data início/fim, alerta renovação | PENDENTE |
| Credenciamento SEFIN Nacional | — | **PENDENTE (bloqueador F0b/F2)** | Evidência no portal/ambiente PR | PENDENTE |
| Mandato/procuração no portal | — | **PENDENTE** | Evidência de procuração eletrônica/mandato válido | PENDENTE |
| Responsável técnico pelo certificado | — | PENDENTE | TI/Admin | PENDENTE |

## 5) Ambiente, adesão e parametrização

| Item | Valor conhecido | Status | Evidência / responsável | Data |
|---|---|---|---|---|
| Adesão Fortaleza ao SEFIN Nacional | — | **PENDENTE CONFIRMAÇÃO (bloqueador F0a)** | Consulta oficial/portal/parametrização | PENDENTE |
| Parametrização municipal disponível (Fortaleza 2304400) | — | **PENDENTE CONFIRMAÇÃO** | Consulta API Parametrização Municipal | PENDENTE |
| Regra Fortaleza SEFIN 06/2026 | Competência mínima por regime (ME/EPP Simples: 2026-11; demais: 2026-12) | **CONFIRMAR APLICABILIDADE/VIGÊNCIA** | Comunicado oficial SEFIN 06/2026; validar antes de emissão | PENDENTE |
| Ambiente alvo inicial | Homologação/Produção Restrita primeiro | Informado | `nfseRealTransportEnabled` controlado; produção bloqueada | PENDENTE |
| Kill-switch e dupla trava produção | Definidos no plano v4 | Parcial | Teste de configuração | PENDENTE |

## 6) Responsáveis e governança

| Papel | Nome / cargo | Responsabilidade | Status | Data |
|---|---|---|---|---|
| Contador / Fiscal | PENDENTE | Validar mapeamento fiscal, IBS/CBS, cenários, aceite fiscal | PENDENTE | PENDENTE |
| TI / Admin | PENDENTE | Certificado, cofre, mTLS, flags, logs, backup/restore | PENDENTE | PENDENTE |
| Direção / Aprovador | PENDENTE | Go/no-go, risco, autorização de piloto produção | PENDENTE | PENDENTE |
| Operador emissor | PENDENTE | Executar casos de homologação e registrar evidências | PENDENTE | PENDENTE |

## 7) Critérios de aceite do checklist de piloto

- [ ] Município Fortaleza/2304400 confirmado com adesão SEFIN Nacional e parametrização disponível.
- [ ] Regra SEFIN 06/2026 validada para o regime da SIGMA e competência do teste.
- [ ] CNPJ 53.795.990/0001-68 e tomador 44.366.379/0001-23 confirmados com cadastro completo.
- [ ] Endereço completo do tomador preenchido (logradouro, número, bairro, CEP, cMun).
- [ ] Mapeamento fiscal exato validado pelo contador (cTribNac, NBS, cClassTrib, CST, cIndOp).
- [ ] Certificado A1 válido, credenciamento e mandato/procuração confirmados.
- [ ] Casos mínimos PR executados com evidência: emissão R$1,00, consulta, rejeição/correção, cancelar/substituir (se no escopo), DANFSe oficial ou pendência, tomada NSU (se no escopo).
- [ ] Assinaturas Contador + TI + Direção coletadas no runbook go/no-go.
