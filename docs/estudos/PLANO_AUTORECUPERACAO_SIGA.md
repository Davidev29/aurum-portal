# Autorrecuperação da sessão SIGA (zero ação do usuário)

> **Status:** histórico (plano original) · **Data:** 19/12/2026 · **Público:** arquitetura,
> segurança, QA e produto · **Fonte de verdade:** `electron/main/sessions/manager.ts`,
> `electron/main/dfe/dfe-siga-sessao-fonte.ts` e `electron/main/dfe/siga-driver.ts`
>
> Documento histórico: registra o plano de 19/12/2026 e não descreve sozinho o estado
> atual. A implementação em andamento (classe de falha, agendamento por `proximaEm`,
> orçamento de reinício por partição) e o que segue pendente (soak de 72 h, itens F0–F5)
> estão em [Calibração da fonte SIGA](../../knowledge/siga-calib-gaps.md) e
> [Portal SIGA CE e NF-e por chave](../../knowledge/portal-siga-ce-nfe-chaves.md).

O sistema deve reconduzir sozinho a sessão do SIGA quando o SSO, o token ou o certificado
falham, sem abrir janela, sem pedir clique e sem parar a fila; quando o desafio exigir mesmo
um humano (captcha/2FA), o caso é estacionado e retentado automaticamente depois.

---

## 1. Problema e evidência

Na execução ao vivo de 19/12/2026 (perfil de dev, `npm run dev`), as competências do SIGA
falharam repetidamente com dois sintomas:

- `Sessão SIGA terminou em "manual" (certificado, captcha ou desafio do portal).`
- `A fila de downloads do SIGA não respondeu (HTTP 401, Bearer ausente). Listagem por
  documento: HTTP 401.`

O código explica por que isso não se recupera:

| Ponto | Comportamento hoje | Consequência |
| --- | --- | --- |
| `esperarAutenticada` (`dfe-siga-sessao-fonte.ts`) | Sessão em `manual` lança na hora | A sessão pode ainda autenticar (pós-login SIGA chega a 120 s), mas é descartada |
| Partição da sessão | `persist:` por cliente+certificado | O SSO velho sobrevive; a nova tentativa herda o mesmo estado |
| `limparArmazenamento` | Só é chamado quando falta token, nunca em `manual` | A partição envenenada nunca é limpa no caminho de falha |
| `armBootSafetyTimer` | `BOOT_AUTH_TIMEOUT_MS = 60 s` e `requiresHumanAction` suspende o veredito | Worker em segundo plano espera por um humano que não existe |
| `garantirToken` | Espera 8 s (e 12 s após limpeza) e segue para a chamada | Gasta uma chamada garantida em 401 em vez de tratar como falha de sessão |
| `pickOnlyCertificate` | Mais de um certificado elegível lança `VALIDATION` | Empresas com matriz/filial param sem tentativa automática |
| `limparArmazenamento` | Sem trava por partição | Duas lanes na mesma partição podem limpar/recarregar ao mesmo tempo |

## 2. Objetivo e não-objetivos

Objetivo: a coleta do SIGA termina sem nenhuma ação do usuário. Toda falha tem próximo
passo automático, e o que não puder ser resolvido sozinho fica estacionado com retomada
agendada.

Não-objetivos: resolver captcha, aceitar termo, pagar DAE ou abrir janela para o operador.
Desafio humano nunca é contornado por automação; ele só não bloqueia nada.

Metas mensuráveis (72 h de soak no dev):

| Indicador | Meta |
| --- | --- |
| Competências que saem de `manual`/`erro` sem ação humana | ≥ 95% |
| Janelas abertas para o usuário | 0 |
| Falhas com classe e próximo passo gravados na trilha | 100% |
| Token em log, banco ou renderer | 0 ocorrências |
| Filas paradas mais de 1 h sem retomada agendada | 0 |

## 3. Princípios

1. Recuperar antes de desistir; desistir com prazo, nunca sem próximo passo.
2. Reinício duro é sequencial e exclusivo por partição (nunca dois ao mesmo tempo).
3. Token vive só em memória; métricas e trilha guardam apenas classe e contagem.
4. Certificado é escolhido por regra determinística, não por pergunta.
5. Cada camada tem orçamento e backoff; nada vira loop quente.
6. Captcha estaciona; nunca resolve.

## 4. Arquitetura proposta

### 4.1 Recuperação em camadas

```
L0 pré-voo → L1 renovação leve → L2 reinício duro → L3 reciclagem com backoff → L4 estacionar
```

| Camada | Ação | Orçamento |
| --- | --- | --- |
| L0 pré-voo | Lê status da sessão, validade e expiração do Bearer, certificado escolhido | a cada mês/empresa |
| L1 leve | `location.reload()` → conduzir até Downloads → esperar Bearer (até 20 s) | 1× por coleta |
| L2 duro | Fechar a sessão, limpar a partição isolada, abrir nova sessão, refazer login por A1 | 2× por empresa/hora |
| L3 reciclagem | Backoff 5 min → 15 min → 1 h → 6 h, com censo do motivo | 4 ciclos/hora por empresa |
| L4 estacionar | Grava motivo durável e retoma sozinho no prazo; nunca pede ao usuário | até resolução |

### 4.2 Uma sessão viva, não `manual` prematuro

`esperarAutenticada` passa a distinguir três casos:

- `manual` por desafio humano em sessão **interativa**: mantém o comportamento atual.
- `manual` em sessão **background**: não espera humano; encerra em erro de sessão
  recuperável para a camada L2.
- `manual` por tempo de boot: o prazo do worker é o teto duro (180 s), e o timer não é
  suspenso por `requiresHumanAction` de worker oculto.

### 4.3 Token como precondição, não como tentativa

- Sem Bearer após L1, a coleta lança `SESSAO` (retentável) em vez de chamar a API e colher
  401.
- Renovação proativa em `exp - 5 min` continua; `401 invalid_token` dispara L1 uma vez;
  `401 Bearer ausente` após L1 dispara L2.
- A captura no `webRequest` e o hook de página permanecem; o token nunca vai ao renderer.

### 4.4 Certificado determinístico

Para sessão de worker: escolher o e-CNPJ válido cujo CNPJ casa com a âncora da empresa
(mesma raiz-8 aceita para matriz/filial), preferindo igualdade exata e maior validade.
Sem candidato, falhar fechado com motivo nomeado (`CERTIFICADO`) e não abrir sessão.

### 4.5 Exclusão mútua por partição

O `SessionManager` ganha uma trava por partição em volta de `limparArmazenamento`,
`reload` e `reveal`. O lease do orquestrador continua sendo o dono externo; a trava é a
defesa interna contra duas lanes na mesma partição.

### 4.6 Classificação, censo e observabilidade

- Toda falha vira uma classe estável: `SESSAO`, `CERTIFICADO`, `CAPTCHA`, `CONTRATO`,
  `THROTTLE`.
- A classe e o próximo passo vão para `dfe_siga_competencias.last_error`, para a trilha de
  auditoria e para o censo de erros com fingerprint.
- A UI mostra a empresa em reparo com prazo e a nota candidata do momento (canal
  `dfe:documents:coletaCandidato`), sem detalhes de token.

## 5. Mudanças por arquivo (propostas)

| Arquivo | Mudança |
| --- | --- |
| `electron/main/sessions/manager.ts` | Trava por partição; regra de boot para worker; não suspender timer por `requiresHumanAction` de sessão oculta |
| `electron/main/dfe/dfe-siga-sessao-fonte.ts` | Camadas L0–L4; `manual` recuperável; pré-voo de token; orçamento por empresa |
| `electron/main/dfe/dfe-transport.ts` | Seleção determinística de certificado para worker |
| `electron/main/dfe/dfe-siga-competencias-runner.ts` | Backoff por classe e registro de próximo passo |
| `electron/main/dfe/orquestrador/especialistas/reparador-sessao.ts` | Consome a classe e aciona a reciclagem quando o orquestrador estiver em `on` |
| `src/components/dfe/dfe-coleta-status.tsx` | Estado “em reparo” com prazo na legenda existente |

## 6. Fases de entrega

| Fase | Entrega | Prova |
| --- | --- | --- |
| F0 | Contadores de classe + linha de base no dev | Relatório de 24 h |
| F1 | `manual` recuperável + pré-voo de token | Testes unitários e execução real |
| F2 | Trava por partição + L2/L3 | Teste de concorrência de duas lanes |
| F3 | Certificado determinístico | Teste com múltiplos certificados |
| F4 | Orquestrador em `on` no dev | Soak de 72 h com as metas |
| F5 | Padrão ligado | Revisão de segurança e QA |

## 7. Riscos e limites honestos

- Captcha ou 2FA real pode exigir humano: nesse caso a sessão fica estacionada e retenta
  sozinha; o usuário não é chamado, mas a coleta daquela empresa espera.
- O SIGA pode mudar o SSO sem aviso: o censo com fingerprint existe para isso aparecer.
- Reinícios duros repetidos custam tempo e carregam o SSO; o orçamento por empresa e o
  backoff são parte do desenho, não um detalhe.
- O limite de 10 consultas/h do Portal SVRS é independente desta sessão e continua valendo.

## 8. Critérios de aceite

- 72 h de soak no dev sem nenhuma janela revelada e sem competência parada mais de 1 h.
- Teste de concorrência: duas lanes na mesma partição nunca limpam/recarregam ao mesmo tempo.
- Teste de token: sem Bearer, nenhuma chamada à API é feita; a falha é classificada.
- Teste de certificado: dois e-CNPJ elegíveis escolhem o da âncora, sem erro.
- Trilha e UI sem token, cookie ou senha; apenas classe, contagem e prazo.
- `npm run verify` verde.

## 9. Testes previstos

- Unitários: `esperarAutenticada` com `manual` recuperável; pré-voo de token; escolha de
  certificado; trava de partição; backoff por classe.
- Integração: gerenciador falso que simula `manual` → L2 → sucesso; duas lanes concorrentes.
- Ao vivo: uma empresa com A1 real no dev, uma competência por modelo.

---

**Referências:** [Orquestrador autônomo da coleta de saída](ORQUESTRADOR_AUTONOMO_COLETA_SAIDA.md) ·
[Mapa de falhas da coleta fiscal](MAPA_FALHAS_COLETA_FISCAL.md) ·
[Calibração da fonte SIGA](../../knowledge/siga-calib-gaps.md)
