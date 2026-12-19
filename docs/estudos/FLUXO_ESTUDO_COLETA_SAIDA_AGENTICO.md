# Fluxo de estudo agêntico: coleta de notas de saída

> **Proposta.** Plano de estudo ainda não executado por completo. O estado atual
> das fontes de XML está em [Módulo DF-e](../../knowledge/modulo-dfe.md) e
> [Portal SIGA CE e NF-e por chave](../../knowledge/portal-siga-ce-nfe-chaves.md).

> **Status:** proposta · **Data:** 18/12/2026 · **Público:** arquitetura, QA,
> segurança e produto · **Fonte de verdade:** `electron/main/dfe/`

Uma sequência de fases com agentes especializados para tornar a coleta de notas
de saída autônoma, idempotente e mensurável, sem pedido manual no SIGA.

---

## 1. Objetivo

Toda nota de saída da empresa deve terminar com o XML completo arquivado, ou com
um motivo auditado que o sistema tente resolver sozinho depois. O usuário não
pede, não clica e não escolhe portal: o sistema escolhe a fonte, respeita os
limites e retoma o que faltar.

Metas propostas:

| Indicador | Meta |
| --- | --- |
| Notas de saída com XML completo em 30 dias | ≥ 99% |
| Notas em `COLETANDO` sem motivo visível após 48 h | 0 |
| Duplicidade de documento/job ao rodar duas vezes | 0 |
| Bloqueio de IP em uso normal | 0 |
| Captcha resolvido automaticamente | 0 (nunca) |
| Notas canceladas refletidas na Central em 24 h | ≥ 99% |

---

## 2. Princípios que o estudo não pode violar

1. **O sistema é o único operador.** A coleta de chaves no SIGA, a consulta
   ao portal e a ingestão são feitos por código. O usuário só vê o resultado.
2. **Idempotência total.** A identidade é empresa + chave + ambiente. Rodar de
   novo nunca duplica XML, job ou evento.
3. **Fail-closed.** Captcha, termo, DAE ou desafio humano nunca são resolvidos
   automaticamente. O sistema registra o motivo e tenta outra fonte.
4. **Um orçamento por limite real.** A cota do DF-e é por CNPJ; a do portal SVRS
   é por IP. Cada uma tem um contador único e durável.
5. **Terminal não regride.** `CANCELADO` e `DENEGADO` não voltam a autorizado
   por re-coleta. Divergência vira evidência, não correção silenciosa.
6. **Nenhum segredo em log.** Token, senha, PFX e chave completa ficam fora da
   trilha.
7. **Duas fontes para a saída: SIGA e SVRS.** O acervo local do emissor e a
   importação manual não fazem parte do fluxo automático.

---

## 3. Estado atual (ponto de partida)

O que já funciona:

- Chaves de saída coletadas pelo SIGA, competência por competência, na fila
  durável `dfe_siga_competencias` (v52). O SIGA é fonte de **chaves**, nunca de
  XML.
- NF-e de entrada por distribuição DF-e (lotes de 50 XMLs), com ciência
  automática do destinatário.
- Nota própria, NFC-e, CT-e e MDF-e pelo Portal SVRS por certificado
  (`svrs-download-xml-client.ts`), validado ao vivo em NF-e e NFC-e reais.
- Verificação de status por `NFeConsultaProtocolo4` (`dfe_status_checks`, v53).
- Ingestão de XML com validação de posse, hash e idempotência
  (`ingerirXmlCompletoDfe`).

Fora de escopo por decisão do dono: o acervo local do emissor e a importação
manual de XML/ZIP como fonte do fluxo automático. A coleta de saída usa o SIGA
para as chaves e o Portal SVRS para o XML por certificado.

O que ainda é incerto:

- Qual é o limite real do Portal SVRS? O oficial não é publicado.
- A sessão SIGA renova sozinha quando o SSO expira? Há recondução automática
  pelo certificado, sem prova de ponta a ponta.

---

## 4. Fluxo de estudo agêntico

Cada fase tem agentes, perguntas, entregáveis e um critério de saída. Uma fase
só começa quando a anterior fecha o critério.

### Fase 0 — Linha de base (1 dia)

**Agentes:** `qa-compliance` + `general` (consulta ao banco).

Perguntas:

- Quantas notas de saída existem por empresa, modelo e competência?
- Quantas têm XML completo, resumo, só chave ou nenhum documento?
- Quantas estão canceladas ou denegadas e sem evento?
- Qual é a idade das pendências?

**Entregáveis:** `docs/estudos/` com a matriz de cobertura e a lista das dez
maiores pendências por empresa.

**Critério de saída:** números acordados com o dono e meta por empresa.

### Fase 1 — Descoberta de contratos (2 a 3 dias)

**Agentes:** `certificados-portais-gov` (capitão) + `arquitetura-terminal`.

Frentes:

1. SIGA: confirmar a listagem de chaves por competência, o formato aceito e a
   renovação da sessão quando o SSO expira. Testar NF-e, NFC-e, CT-e e MDF-e de
   uma empresa real.
2. SVRS: medir o limite de consultas com uma janela conservadora e documentar o
   comportamento (429, mensagem de IP, tempo de bloqueio).
3. DF-e: confirmar os cStat que ainda faltam (632, 640, 653, 654) e a cota por
   CNPJ.
4. Varredura do bundle público de cada portal por endpoints não usados.

**Entregáveis:** contrato de fontes versionado (URL, formulário, campos,
classificação de resposta) e evidências sanitizadas.

**Critério de saída:** toda nota possível tem ao menos uma fonte automática, ou
um motivo nomeado do porquê não tem.

### Fase 2 — Arquitetura do orquestrador (2 dias)

**Agentes:** `arquitetura-terminal` + `seguranca-auditoria`.

Decisões:

- Fila única por nota com identidade `(empresa, chave, ambiente)` e fonte
  preferencial calculada, não digitada.
- Orçamentos: `dfe_nsu_control` (por CNPJ) e `dfe_portal_consumo` (por IP).
- Circuit breakers, leases, retomada após crash e teto de tentativas.
- Prioridade: mês corrente primeiro; canceladas antes das autorizadas; mais
  antigas desempatam.
- Trilha por operação: fonte, cStat, hash do XML, protocolo, tentativa.
- O SIGA entra como fonte em lote (um pedido por mês), nunca como 3 mil jobs.

**Entregáveis:** ADR, diagrama de estados e esquema de dados.

**Critério de saída:** revisão de segurança aprovada e nenhum caminho que exija
decisão humana.

### Fase 3 — Protótipo vertical (3 a 5 dias)

**Agentes:** `general` (implementação) + `qa-compliance`.

Escopo: uma empresa, um mês, todos os modelos.

Passos:

1. Rodar o fluxo completo duas vezes seguidas.
2. Provar que a segunda execução não duplica nada.
3. Derrubar o app no meio e provar a retomada.
4. Comparar o XML arquivado com o XML do portal (hash e chave).

**Entregáveis:** evidência ao vivo e testes de idempotência, retomada e falha
isolada.

**Critério de saída:** 100% das notas do mês com XML ou motivo auditado.

### Fase 4 — Escala e caos (3 a 5 dias)

**Agentes:** `qa-compliance` + `seguranca-auditoria`.

Cenários:

- 3 mil notas sintéticas em um mês (banco real de teste).
- Bloqueio 656, 429 do SVRS e bloqueio de IP simulados.
- Certificado errado, expirado e ausente.
- Duas lanes ao mesmo tempo (portal, chave e status).
- Reinício no meio de um lote e lease vencido.

**Entregáveis:** relatório de stress com números e correções aplicadas.

**Critério de saída:** nenhum job perdido, nenhuma duplicidade e nenhum bloqueio
novo provocado pelo próprio teste.

### Fase 5 — Produto e UX (1 a 2 dias)

**Agentes:** `ux-terminal-controlado` + `general`.

- A Central mostra cobertura por empresa, fase real da coleta, fonte usada e
  pendências com motivo.
- Nenhuma ação obrigatória: no máximo “tentar agora” e “cancelar”.
- Faixa viva e spinner reativo já implementados na listagem.

**Entregáveis:** spec de UX e critérios de legibilidade.

**Critério de saída:** um usuário entende o estado de mil notas sem abrir job
por job.

### Fase 6 — Operação contínua (30 dias)

**Agentes:** `qa-compliance` + `arquitetura-terminal`.

- Reconciliação diária entre chaves, documentos, XML e status.
- Alerta quando a cobertura cair de 99%.
- Runbook para quando um portal mudar de layout.
- Atualização do contrato de fontes na mesma mudança de código.

**Critério de saída:** 30 dias acima da meta com bloqueios explicados.

---

## 5. Arquitetura alvo em uma imagem

```text
chave coletada (SIGA) ou documento do DF-e
        │
        ▼
dfe_chave_jobs  ──►  orquestrador de fontes (por direção)
        │
        ├─ ENTRADA (empresa é destinatária/tomadora)
        │     1. DF-e por NSU ou por chave ──► lote de até 50 XMLs
        │     2. resumo pendente ──► ciência automática ──► reconsulta
        │
        ├─ SAÍDA (empresa é emitente)
        │     1. SVRS por chave ──► unitário (nota própria, NFC-e, CT-e, MDF-e)
        │     2. portal CE com captcha ──► NUNCA automático
        │
        ▼
ingerirXmlCompletoDfe (posse, hash, upsert, PDF)
        │
        ▼
dfe_status_checks (consSitNFe) ──► cancelada/denegada/divergência
```

O orquestrador grava por empresa/modelo qual fonte funcionou, com data e
evidência. Fonte que parou de funcionar volta para a fila com motivo, sem
intervenção.

---

## 6. Riscos e mitigação

| Risco | Impacto | Mitigação |
| --- | --- | --- |
| Bloqueio de IP no SVRS | Alto | Orçamento por IP, breaker e backoff escalonado |
| Consumo indevido 656 no DF-e | Alto | Cota por CNPJ compartilhada entre lanes |
| SSO do SIGA expirado | Alto | Recondução automática por certificado; se exigir humano, motivo claro |
| Layout do portal mudar | Médio | Parser tolerante + contrato versionado + teste ao vivo |
| Certificado de filial errado | Médio | Escolha por polo e vínculo explícito de certificado |
| Volume de milhares de notas | Alto | Lote (SIGA/NSU) antes de chave; app contínuo ou serviço |

---

## 7. Ordem de execução e esforço

| Fase | Esforço | Depende de |
| --- | --- | --- |
| 0 Linha de base | 1 dia | banco de dev com dados |
| 1 Contratos | 2–3 dias | certificado de uma empresa real |
| 2 Arquitetura | 2 dias | Fase 1 |
| 3 Protótipo | 3–5 dias | Fase 2 |
| 4 Escala | 3–5 dias | Fase 3 |
| 5 Produto | 1–2 dias | Fase 3 |
| 6 Operação | 30 dias | Fase 4 e 5 |

Total de trabalho ativo: cerca de 2 semanas; a meta de 99% só se prova nos 30
dias de operação.

---

## 8. Decisões que dependem do dono

1. Aceitar que, se o SSO expirar e exigir captcha, o sistema pausa a empresa e
   retoma depois, sem intervenção imediata?
2. Aceitar rodar o app de forma contínua nas empresas de alto volume?
3. O limite conservador do SVRS fica em 10/h até haver evidência de que o
   portal tolera mais?

---

## 9. Referências

- [Módulo DF-e](../../knowledge/modulo-dfe.md)
- [Portal SIGA CE e NF-e por chave](../../knowledge/portal-siga-ce-nfe-chaves.md)
- [Calibração da fonte SIGA](../../knowledge/siga-calib-gaps.md)
- [Mapa de falhas da coleta fiscal](MAPA_FALHAS_COLETA_FISCAL.md)
