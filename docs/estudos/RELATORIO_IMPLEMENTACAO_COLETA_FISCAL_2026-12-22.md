# Relatório de implementação da coleta fiscal

> **Documento histórico.** Registra o estado em 22 de dezembro de 2026. Não descreve
> necessariamente o comportamento atual; consulte [Módulo DF-e](../../knowledge/modulo-dfe.md) e
> [Orquestrador da coleta de saída](../../knowledge/orquestrador-coleta-saida.md) para o presente.

Implementação em fluxo agêntico do orquestrador da coleta fiscal: núcleo, ingestão, filas,
orçamento, controles de runtime, painel de autonomia e prova de liveness, com duas revisões
independentes e todos os gates do repositório verdes.

---

## 1. Objetivo e escopo

Fechar a distância entre a fundação do orquestrador autônomo e um sistema operável: nenhuma nota
sem estado, dono ou próximo passo, orçamento medido por dimensão real, uma única torneira para o
SVRS, captcha com dono explícito, ingestão de XML verificada no caminho único e autonomia provada
por efeito externo.

O escopo cobre a coleta de saída (SIGA → chaves → SVRS → XML), a entrada DF-e e os pontos de
NFS-e/ADN apenas como consumidores das mesmas garantias de estado e evidência.

## 2. Método

- Reconhecimento paralelo por três subagentes de exploração (orquestrador, UI/testes, ingestão).
- Backlog priorizado por invariante quebrado, não por arquivo.
- Frentes de implementação em paralelo, com donos de arquivo disjuntos para evitar conflito.
- Revisão independente de segurança e de QA sobre o que cada frente entregou.
- Correção dos achados de volta na mesma frente, com teste por achado.
- Verificação final na árvore estável: format, lint, typecheck, unit, stress e liveness.

## 3. Entregas por frente

### 3.1 Núcleo do orquestrador

- `podeAgir` honrado antes de lease, orçamento ou invocação.
- Lease com fencing: validação antes de cada chamada externa ou escrita, heartbeat,
  aborto ao perder, `AbortSignal` e prazo propagados, `lease_token` exigido nas transições.
- Monotonicidade: `xml_recebido`, `ingerido` e `conciliado` não regridem.
- `resolvido` exige evidência; `estacionado` exige motivo.
- Recurso terminal (competência `sem-dados`, chave `nao_encontrado`/`cancelado`) estaciona
  sete dias sem reservar orçamento nem invocar especialista.
- Censo e transição de falha na mesma transação; erros não são engolidos.
- Reconciliação de boot chamada pelo worker; materialização paginada sem teto fixo; reaper
  estendido.
- Guardião valida hash, parse seguro, DV, posse e XMLDSig; verificador recebe protocolo.
- Oráculo stub removido do registro em vez de despachar conciliação falsa.

### 3.2 Ingestão de XML

- Ponto único em `dfe-ingestao.ts`: formato e DV módulo-11, limites, DOCTYPE/ENTITY, parse
  seguro, XMLDSig de documento e evento, posse, gravação por repositório e status pela política.
- Parse amarrado à subárvore assinada; um único `infNFe`/`infEvento` por bloco assinado.
- Evento só é aceito se a assinatura cobre o `infEvento` do bloco; evento embutido em NF-e
  não vira cancelamento.
- `resEvento`, `resNFe`, `resCTe` e `resMDFe` são tratados como resumos sem XMLDSig por natureza.
- Evento de qualquer modelo assinável (NF-e, CT-e, MDF-e, GTV-e) exige assinatura.
- Efeito de evento só com `retEvento` de sucesso; evento rejeitado ou sem retorno não altera status.
- Autor legítimo por tipo: cancelamento/inutilização pelo emitente, manifestação pelo destinatário.
- Quarentena idempotente com motivo, sem descarte silencioso, com retomada explícita.
- Tetos de bytes e de inflate por resposta e agregado; `updateStatus` guardado pela política.
- `MANIFESTADO` no rank de status; CAS no reparo do worker de integridade.

### 3.3 Filas, orçamento e coordenação

- Contador único do SVRS em `dfe_orcamentos` (dimensão `svrs`, chave por IP), com
  `dfe_portal_consumo` aposentado como fonte e preservado como histórico.
- Breaker alimentado por 429/656.
- `dfe-company-lease` vira fachada do lease durável; disparo manual e worker compartilham a
  mesma linha.
- Captcha migrado para `requer-humano` com motivo e próxima verificação; sem retry automático.
- Reaper de `consultando`, portal `pendente/baixando` e documentos `COLETANDO` sem job.
- Histórico append-only por tentativa em `dfe_fila_tentativas`, imutável por trigger.
- `ambiente` entra na identidade de `dfe_documents` e `dfe_chave_jobs`.
- `ipPortal` resolvido por `AURUMBIT_SVRS_IP`, IPv4 local primário ou `desconhecido`.

### 3.4 Controles de runtime e UI

- Mandato persistido em `settings`, auditado, com pausa global e por cliente lida a cada tick.
- Modo efetivo por empresa (`on`/`shadow`/`off`) com teto global do boot.
- Regra única `resolverEstadoEmpresa` aplicada a todas as lanes: portal, chave, SIGA, status e
  orquestrador. Empresa pausada não faz claim, não reserva orçamento, não abre sessão e não
  consome tentativa; recheck de 15 min.
- Mandato ilegível é fail-closed com motivo visível.
- UI para pausar/retomar, definir modo por empresa, ver `requer-humano` agrupado e retomar
  quarentena com confirmação e auditoria.

### 3.5 Painel de autonomia

- Canal de leitura `dfe:orquestrador:autonomia` com snapshot agregado.
- Medidos: K3 limbo e terminais sem evidência, K4 duplicidade, K6 MTTR p50/p90 por classe,
  K7 orçamento por dimensão reconciliado com a janela, K8 bloqueios 429/403, K9 captcha
  resolvido como asserção estática.
- Não medidos com motivo, nunca zero falso: K1, K2, K5 e K10.
- Contrato Zod recusa KPI medido em zero sem evidência e `nao-medido` com valor.

### 3.6 Prova de liveness

- Harness determinístico: banco em memória migrado, clock falso, RNG semeado, especialistas
  fake com roteiro, checkpoints de crash, falha de banco injetada.
- Soak multi-tick com 429, 656, captcha, sessão, certificado, janela esgotada,
  `SQLITE_BUSY`, cofre bloqueado, crash/resume e censo agrupado.
- Asserções no efeito externo: terminal ou estacionado com motivo, limbo por tick com
  horizonte de um tick, identidade única, censo sem fingerprint duplicado, cenário saudável
  com 100% resolvido e zero pendente/estacionado, e controle anti-greenwashing que reprova
  quando tudo estaciona.
- Passo próprio no CI com `if: always()`.
- Escopo declarado: prova I1, I4 (sem concorrência real), I6/I13 por projeção, I8 e I9; não
  prova I2, I3, I7, I10/I14, I11, I16, concorrência real de I12 nem mandato de I15.

## 4. Migrações

| Versão | Nome | Conteúdo |
| --- | --- | --- |
| v67 | `svrs_contador_unico` | `ultimo_erro` no orçamento e cópia do consumo legado; tabela antiga preservada |
| v68 | `dfe_fila_tentativas` | histórico append-only com triggers |
| v69 | `portal_requer_humano` | história e migração de `captcha` para `requer-humano` |
| v70 | `dfe_coleta_casos_terminal_write_once` | terminal não muda de estado |
| v71 | `dfe_documents_chave_jobs_ambiente` | ambiente na identidade e unicidade |

## 5. Revisões independentes

**Segurança da ingestão.** 6 achados P0 e 6 P1 corrigidos com teste: parse amarrado à
assinatura, evento embutido, `resEvento`, evento de outros modelos, CNPJ do retEvento, falha de
arquivamento, autor por tipo, efeito com retorno de sucesso, quarentena sem perda, retomada,
tetos agregados, rank de status e CAS. A2 (cadeia ICP-Brasil não validada) e A4 (protocolo não
assinado) foram mitigados e documentados; F1 corrigido.

**QA da prova de liveness.** Limbo vácuo, tolerância de um deadlock no limiar, espera de janela
não asserida, passo de CI sem `if: always()` e escopo não declarado foram corrigidos e
reexecutados.

## 6. Verificação final

Executada na árvore estável, depois de todas as correções:

```
npm run format:check   → All matched files use Prettier code style
npm run lint           → 0 erros (158 avisos pré-existentes)
npm run typecheck      → sem erros nos dois tsconfig
npm test               → 259 arquivos · 2225 testes · todos passando
npm run test:stress    → 7 arquivos · 26 testes · todos passando
npm run test:liveness  → 1 arquivo · 5 testes · todos passando
```

O stress de 20 mil documentos pegou uma regressão real: resumos `resNFe` passaram a exigir
XMLDSig e a chave sintética não tinha DV válido. Corrigido no ponto único (resumos não assináveis)
e no fixture (DV módulo-11), com teste unitário do `resNFe`.

## 7. Limites externos

Estes itens não são pendências de código: exigem credencial, serviço externo ou decisão jurídica.

- Calibração ao vivo da listagem analítica do SIGA e do portal CE com certificado e chave reais.
- Medição do limite real do SVRS.
- Soak real de 72 h e canário mTLS diário.
- Decisões do dono: captcha estacionado × autenticação assistida, host de 24 h, limite do
  SVRS, promoção de contrato, XLSX bruto, janela de coleta, retenção LGPD, A3, certificado
  compartilhado e reserva humana.
- Cadeia ICP-Brasil e revogação na verificação da assinatura (hoje o certificado embutido é a
  âncora).
- Desafio humano do SSO do SIGA e captcha: o sistema agora os representa como
  `requer-humano` com motivo e retomada, nunca como limbo silencioso.

## 8. Conclusão

O fluxo normal da coleta não depende mais de humano para progresso: pausa, modo, lease,
orçamento, terminal, evidência e retomada têm regra única e teste. O que exige humano por
natureza fica explícito, com estado e motivo, em vez de travar a fila em silêncio.

---

- [Plano de melhoria da coleta fiscal](PLANO_MELHORIA_COLETA_FISCAL.md)
- [Diagnóstico da coleta de saída](DIAGNOSTICO_COLETA_SAIDA_2026-12-22.md)
- [Orquestrador autônomo da coleta de saída](ORQUESTRADOR_AUTONOMO_COLETA_SAIDA.md)
- [Módulo DF-e](../../knowledge/modulo-dfe.md)
- [Estilo da documentação](../ESTILO_DOCUMENTACAO.md)
