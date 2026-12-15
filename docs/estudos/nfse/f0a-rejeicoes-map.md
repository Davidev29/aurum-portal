# F0a — Mapa de rejeições e erros (NFS-e Nacional)

> **Documento histórico.** Estudo datado de 3 de dezembro de 2026. A emissão de NFS-e foi
> descontinuada e removida do código ([ADR 0019](../../adr/0019-nfse-somente-coleta.md)); hoje o
> módulo NFS-e faz somente coleta de documentos do ADN Contribuintes. Este texto não descreve o
> escopo atual; consulte [Módulo NFS-e](../../../knowledge/nfse.md) para o presente.

- **Data:** 2026-12-03
- **Status:** Rascunho F0a. **Causas, campos e ações oficiais devem ser confirmados no manual/Swagger/NT oficial e em evidência de Produção Restrita.**
- **Fontes:** `docs/estudos/nfse/01-atualizacoes-e-implantacoes.md`, `08-plano-aptidao-producao.md`, `electron/main/nfse/application/emission-service.ts`, `electron/main/nfse/application/status-worker.ts`, `shared/nfse-emissao.ts`.
- **Comportamento atual do código:** `normalizePortalError` preserva `codigo/mensagem/campo` quando disponíveis; falhas de emissão são persistidas como `nfse_note.situacao=rejeitada` com `erroNormalizado` e `draftPayload`.

## Tabela de rejeições / códigos

| Código / situação | Classe | Causa provável (hipótese operacional) | Campo provável | Ação UI | Auto-retry | Fonte | Status confirmação |
|---|---|---|---|---|---|---|---|
| E1577 | Validação fiscal / IBSCBS | Regra de alíquota efetiva/IBSCBS ajustada em 01/07/2026; divergência de campos efetivos ou cálculo | PENDENTE CONFIRMAÇÃO (provável: pAliqEfetUF/pAliqEfetMun/pAliqEfetCBS ou grupo IBSCBS) | Exibir erro normalizado, destacar campo provável, orientar correção fiscal e revalidar prévia | Não | Estudo 01 (01/07/2026), Plano v4 | **PENDENTE CONFIRMAÇÃO** |
| E1549 | Validação fiscal / IBSCBS | Ajuste de regra IBSCBS/compartilhamento ADN; campo obrigatório ou incoerente | PENDENTE CONFIRMAÇÃO | Mensagem + campo + correção guiada; bloquear reenvio cego | Não | Estudo 01, Plano v4 | **PENDENTE CONFIRMAÇÃO** |
| E1554 | Validação fiscal / IBSCBS | Ajuste de regra IBSCBS; alíquota efetiva igual à alíquota quando sem redutor (hipótese) | PENDENTE CONFIRMAÇÃO | Mensagem + campo + correção guiada | Não | Estudo 01, Plano v4 | **PENDENTE CONFIRMAÇÃO** |
| E1000 | Calculadora RTC / validação | Erro retornado pela Calculadora RTC; remapeamento de códigos em 24/04/2026 | PENDENTE CONFIRMAÇÃO (depende do cálculo RTC) | Mostrar erro real da calculadora, mapear CST/cClassTrib/cIndOp/base/alíquota, sugerir revisão fiscal | Não (após correção de dados) | Estudo 01 (24/04/2026), Plano v4 | **PENDENTE CONFIRMAÇÃO** |
| RNG6110→E1235 | Mapeamento de erro | Código antigo remapeado para novo código oficial | PENDENTE CONFIRMAÇÃO | Normalizar para código novo e exibir mensagem orientativa | Não | Estudo 01 | **PENDENTE CONFIRMAÇÃO** |
| E6151→E1634 | Mapeamento de erro | Código antigo remapeado | PENDENTE CONFIRMAÇÃO | Normalizar e orientar | Não | Estudo 01 | **PENDENTE CONFIRMAÇÃO** |
| E6152→E1200 | Mapeamento de erro | Código antigo remapeado | PENDENTE CONFIRMAÇÃO | Normalizar e orientar | Não | Estudo 01 | **PENDENTE CONFIRMAÇÃO** |
| E6154→E1229 | Mapeamento de erro | Código antigo remapeado | PENDENTE CONFIRMAÇÃO | Normalizar e orientar | Não | Estudo 01 | **PENDENTE CONFIRMAÇÃO** |
| E6155→E1228 | Mapeamento de erro | Código antigo remapeado | PENDENTE CONFIRMAÇÃO | Normalizar e orientar | Não | Estudo 01 | **PENDENTE CONFIRMAÇÃO** |
| E6157→E1225 | Mapeamento de erro | Código antigo remapeado | PENDENTE CONFIRMAÇÃO | Normalizar e orientar | Não | Estudo 01 | **PENDENTE CONFIRMAÇÃO** |
| 14.14 | Validação / local de incidência ISSQN | Ajuste de compartilhamento ADN/local de incidência para subitem 14.14 (13/03/2026) | PENDENTE CONFIRMAÇÃO (provável: local de prestação/incidência/serviço) | Exibir validação de local de incidência; exigir revisão do serviço/endereço | Não | Estudo 01 (13/03/2026), Plano v4 | **PENDENTE CONFIRMAÇÃO** |
| E1543 | Regra legada desligada | Regra desligada em 13/03/2026; não deve bloquear localmente | N/A | Não impor validação local equivalente sem confirmar vigência; logar se recebido | Não | Estudo 01, Plano v4 | **PENDENTE CONFIRMAÇÃO** (confirmar desligamento vigente) |
| E1547 | Regra legada desligada | Regra desligada em 13/03/2026 | N/A | Não depender/bloquear localmente | Não | Estudo 01, Plano v4 | **PENDENTE CONFIRMAÇÃO** |
| E1552 | Regra legada desligada | Regra desligada em 13/03/2026 | N/A | Não depender/bloquear localmente | Não | Estudo 01, Plano v4 | **PENDENTE CONFIRMAÇÃO** |
| E0675 | Regra legada desligada | Desligamento para tributos federais por prestador/fornecedor PF (13/03/2026) | N/A | Não depender/bloquear localmente | Não | Estudo 01, Plano v4 | **PENDENTE CONFIRMAÇÃO** |
| HTTP 401 | Autenticação / certificado | Certificado ausente, inválido, expirado, sem mTLS ou credenciamento | certificado/thumbprint/ambiente | Orientar verificar certificado A1, senha, validade, credenciamento e ambiente; bloquear emissão | Não automático (após correção infra) | Comportamento HTTP genérico; código trata status não-2xx | **PENDENTE CONFIRMAÇÃO** (mensagem oficial) |
| HTTP 403 | Autorização / procuração / credenciamento | Sem permissão, mandato/procuração inválida, CNPJ não credenciado | mandato/certificado/CNPJ | Verificar credenciamento SEFIN, procuração eletrônica, certificado correto | Não | Comportamento HTTP genérico | **PENDENTE CONFIRMAÇÃO** |
| HTTP 409 | Duplicidade / conflito | DPS já existente, idempotência/chave conflitante | idDPS/chaveAcesso/idempotencyKey | Consultar DPS/chave antes de reenviar; reconciliar status local | Não cego; usar consulta/reconciliação | Código já consulta DPS pré-envio (`emission-service.ts`) | **PENDENTE CONFIRMAÇÃO** |
| HTTP 429 | Rate limit / transiente | Limite de requisições ou proteção do endpoint | N/A | Backoff exponencial, fila, retry limitado | Sim (controlado) | Plano v4 | **PENDENTE CONFIRMAÇÃO** |
| HTTP 5xx | Erro servidor / transiente | Instabilidade SEFIN/ADN/DANFSe | N/A | Retry com backoff, fila, alerta operacional | Sim (controlado) | Plano v4 | **PENDENTE CONFIRMAÇÃO** |
| Timeout / rede | Transiente infra | Falha de rede, mTLS handshake, lentidão | N/A | Não duplicar: consultar DPS/HEAD antes de reenviar; retry seguro | Sim (com consulta prévia) | Código usa timeout 15s/20s | **PENDENTE CONFIRMAÇÃO** |
| XML_SCHEMA_INVALID (local) | Validação estrutural local | DPS sem tag obrigatória ou com placeholder/mock | tag/campo local | Bloquear antes de assinar/enviar; corrigir builder | Não | `dps-builder.ts:validateDpsXmlStructure` | **CONFIRMADO NO CÓDIGO** (não é código SEFIN) |
| UNAVAILABLE_PRODUCAO | Guarda de ambiente | Produção sem flags/mtls/transporte real | ambiente/configuração | Bloquear; orientar admin/TI | Não | `sefin-adapter.ts`, `emission-service.ts` | **CONFIRMADO NO CÓDIGO** |

## Diretrizes de tratamento

| Regra | Aplicação |
|---|---|
| Não inventar causa oficial | Causa/campo só podem ser marcados como oficiais após evidência de manual/Swagger/PR. |
| Preservar erro bruto | Armazenar payload bruto/normalizado para diagnóstico (sem segredos/PII desnecessária). |
| Auto-retry seguro | Apenas erros transientes (429/5xx/timeout/rede) e sempre com consulta de idempotência antes de novo envio. |
| Erro fiscal | Nunca auto-retry cego; exigir correção guiada e nova pré-validação. |
| Regras desligadas | Não hardcode bloqueio local para E1543/E1547/E1552/E0675 sem confirmar vigência. |

## Lacunas

- Falta catálogo versionado de códigos oficiais E*/Rej* por ambiente/versão de manual.
- `normalizePortalError` não possui tabela de mapeamento detalhada por código/campo/ação.
- Não há evidência de mensagens reais de Produção Restrita no repositório.
