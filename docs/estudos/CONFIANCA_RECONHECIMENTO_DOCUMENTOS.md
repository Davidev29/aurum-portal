# Confiança e precisão no Robô de leitura

> **Status:** proposta · **Data:** 20/12/2026 · **Público:** arquitetura, produto e QA ·
> **Fonte de verdade:** `src/lib/document-recognition.ts`, `electron/main/documents/automation.ts`,
> `electron/main/documents/anchor-suggestions.ts`, `shared/lexical/index.ts`
> **Complementa:** [Plano do motor lexical](../PLANO_MOTOR_LEXICAL_RECONHECIMENTO_2026-12-19.md)
> (infraestrutura F0–F6) e [Reconhecimento de Documentos](../../knowledge/reconhecimento-documentos.md).

Estudo do caminho de confiança do reconhecimento de documentos e do que precisa mudar para que
"100%" signifique **prova verificável**, não um número fixo. Mapeia o motor atual, os modos de
falha conhecidos, uma definição operacional de 100% e um plano priorizado com matriz de testes.

---

## 1. Objetivo e escopo

O pedido do dono é "aumentar a confiança na leitura para que sempre seja 100%". Tomado ao pé da
letra, o número não pode ser sempre 100 sem deixar de ser informação: um valor constante não
ordena, não alerta e não decide. Este estudo propõe a leitura compatível com o objetivo de negócio:

- **curto prazo:** selo ordinal verificável (N0–N4) + abstenção explícita; nunca aceitar
  automaticamente sem prova determinística; nunca exibir certeza que não existe;
- **médio prazo:** capturar o ground truth na conferência humana e telemetria real, formando o
  corpus rotulado;
- **longo prazo:** confiança calibrada por campo **somente com volume suficiente**, e precisão no
  limiar de auto-protocolo medida e mantida por molde.

Fora de escopo: OCR real (apenas mencionado como P2), novos portais e o fluxo de protocolo em si.

---

## 2. Mapa do fluxo atual

### 2.1 Cadeia da confiança

```text
PDF → pdfjs (texto + bbox) → estratégia da âncora → AnchorHit.confidence
  → templates:extractPreview (média dos hits)
  → evaluateTemplate (identidade, cobertura, score)
  → recognitionConfidence (bônus/clamp)          ─┐
  → prepareArchive (média + composto booleano)    ├→ fila da conferência
  → document_files.confidence / protocolConfidence┘
  → guardrail ≥ 90 → auto-protocolo ou atenção
```

### 2.2 Onde cada número nasce

| Número | Fórmula | Evidência | Quem consome |
| --- | --- | --- | --- |
| `hit.confidence` | `{high:95, medium:80, low:60}`, −15 em `label-*` sem `anchorText`, regex limitado a 90; **0 apenas sem texto na região** | `anchor-suggestions.ts:24`, `:225-255` | reconhecimento e prévia |
| `identityScore` | média das âncoras de identidade **somente se todas** foram lidas; senão 0 | `document-recognition.ts:187-198` | score e confiança |
| `averageConfidence` | média simples de **todas** as âncoras (não lidas entram com 0) | `document-recognition.ts:234` | score, fila, banco |
| `score` de evidência | `1000 + identidade*4` + bônus (CNPJ 120, cliente 240, nome 90, competência 80, obrigação 40…) | `document-recognition.ts:239-249` | ordenação e empate |
| `recognitionConfidence` | `identidade*0.45 + média*0.35 + 20` + bônus, clamp 0..100 | `document-recognition.ts:304-312` | **só testes** |
| `item.confidence` (fila) | `best.averageConfidence` | `conference-dropzone.tsx:605` | tabela e banco |
| `protocolConfidence` | `preview.protocolConfidence ?? (reconhecido ? 100 : undefined)` | `conference-dropzone.tsx:719-720`, `:1014` | selo "direto" |
| `verifiedProtocolConfidence` | `100` se molde+layout+CNPJ↔cliente+nome+competência+todas as âncoras ≥ 80; **senão a média** | `automation.ts:514-528` | `classifyAttention` |
| `document_files.confidence` | `preview.confidence` (média) no commit | `automation.ts:873` | guardrail de protocolo |
| Guardrail | `confidence < 90` ⇒ `low-confidence` | `protocol.ts:63-64`, `shared/constants.ts:360` | protocolo |
| Limiares | revisão 80 · auto 90 | `shared/constants.ts:358-361` | UI e Main |

### 2.3 Onde a decisão nasce

- Reconhecimento: `identityRead` + margem `RECOGNITION_TIE_EPSILON = 40`
  (`document-recognition.ts:122`, `:427-440`).
- Protocolo: guardrails determinísticos em `protocol.ts:47-67` (auto-protocolo, mandato,
  conflito, protocolo oficial, confiança).
- Sugestão lexical: paralela e informativa, nunca altera o desfecho
  (`handlers.ts:1308-1359`, `conference-dropzone.tsx:572-582`).

---

## 3. Diagnóstico

### 3.1 Por que o número atual não é calibrado

"Calibrado" significa: entre os documentos que recebem 90, cerca de 90 de cada 100 estão
corretos. Nada no desenho atual estabelece isso.

| # | Problema | Evidência |
| --- | --- | --- |
| C1 | A confiança da âncora vem de **configuração do molde**, não da frequência de acerto: um `high` vale 95 mesmo errando sempre. | `anchor-suggestions.ts:24` |
| C2 | **Média não é probabilidade de conjunção.** Com 8 campos a 0,95, a chance de todos estarem certos é ~66%, mas o sistema mostra 95. | `document-recognition.ts:196`, `:234` |
| C3 | Erro de valor não move a média: CNPJ lido na região errada recebe 95 se há texto. | `anchor-suggestions.ts:208-218` |
| C4 | Bônus e pesos arbitrários (`+20`, `*4`, `+240`) saturam em 100. | `document-recognition.ts:239-249`, `:304-312` |
| C5 | Sem verossimilhança negativa: a nota não cai porque outro layout também casa. | `document-recognition.ts:432-440` |
| C6 | Sem noção de fora da distribuição: layout desconhecido ganha nota parcial pela cobertura. | `document-recognition.ts:240` |
| C7 | **Três números com o mesmo nome** (95 média, 100 heurístico, 100 booleano) chegam à mesma tela. | `conference-dropzone.tsx:605`, `:720`; `automation.ts:527` |
| C8 | Nenhum teste mede calibração; o único valor de confiança testado exige `> 0`. | `document-recognition.test.ts:139` |

### 3.2 Caminhos de falso positivo

| ID | Caminho | Por que passa | Sinal que falta |
| --- | --- | --- | --- |
| FP-1 | **Identidade sobre texto comum** (cabeçalho/brasão da prefeitura) | `region-text` aceita tudo que intersecta a região e `identityRead` só exige texto não vazio | texto-âncora literal na região; validação de forma por papel |
| FP-2 | **CNPJ de terceiro** (tomador/prestador) vira "cliente encontrado" | DV e unicidade passam; não há checagem de quem é o CNPJ no documento | CNPJ↔obrigação, CNPJ↔razão social mesmo sem âncora, CNPJ↔departamento |
| FP-3 | **Competência de uma data qualquer** (rodapé) | parser aceita qualquer `MM/AAAA` entre 1990 e ano+5 | competência única + faixa + coerência com emissão/vencimento |
| FP-4 | **"100%" fabricado e verde circular** | `protocolConfidence = 100` quando reconhecido; o selo "direto" exige 100 | status de evidência; nunca 100 por booleano |
| FP-5 | **Queda para a média** anula "todas as âncoras fortes" | composto é `verificado ? 100 : média`; 8×95+1×60 ainda dá 91 | portão duro: falhou prova ⇒ revisão |
| FP-6 | **Duas portas de confiança** | banco guarda a média, mas o direto usa `protocolConfidence` | uma única evidência persistida |
| FP-7 | **Ambiguidade só se o segundo leu identidade** e epsilon arbitrário | `second.identityRead` exigido; 39 é empate, 41 não | conflito por nº de layouts com identidade lida |
| FP-8 | **Molde só de identidade** continua candidato | `templateStructure` exige apenas 1 identidade | cobertura mínima de papéis |
| FP-9 | **Regex sem unicidade** pega o primeiro match do documento | `anchor-suggestions.ts:243-256` | exigir ocorrência única para protocolo/competência |

Também confirmados como lacunas estruturais:

- `recognitionConfidence` não é consumida em produção; a fila usa `averageConfidence`.
- O `CaseIndex` nunca é populado em produção; `recognition:similarCases` sempre devolve vazio.
- `ExtractionCache` é TTL + FIFO (não LRU), `extractPages` ignora TTL e `inFlight` é código morto.
  Isso **contradiz o invariante declarado** de que layouts idênticos extraem uma vez: numa fila
  grande, o mesmo documento pode ser extraído em paralelo. Ou se implementa single-flight de
  verdade, ou se remove o campo e se declara que a dedupe é apenas sequencial. Hit sem checar TTL
  também exige invalidação exaustiva quando o parser muda.
- Em `rankTemplates`, `shadow` e `advisory` têm o mesmo efeito na UI.
- Não há OCR real: o rótulo `ocr` deriva apenas de confiança < 80.

---

## 4. O que "100%" pode significar

### 4.1 Por que "sempre 100%" é contraproducente

Qualquer limiar produz um par **cobertura × precisão**. Forçar o número a 100 é o caso degenerado:
ou a cobertura vai a zero (abstenção total), ou o número é redefinido para que tudo seja 100 e o
selo perde qualquer informação. O objetivo útil é maximizar valor esperado:

```text
Aceitar automaticamente somente se P(correto | evidência) > 1 − c_revisão / c_erro
```

Se um protocolo errado custa 100× mais que uma conferência humana, o limiar ótimo fica em ~99%,
não em 100%. Um sistema com 99,5% de precisão e 15% de abstenção vale mais que um "100%" com erro
escondido.

### 4.2 Definição operacional proposta: **Verificado**

> **"100%" = "Verificado": todas as provas determinísticas que o documento pode oferecer passaram e
> nenhum sinal de incerteza conhecido está presente.** É um certificado de checagens, não uma
> probabilidade 1.

Critérios do selo **Verificado** (`nivel: 4`):

1. `layoutSignature` recalculada idêntica à do molde.
2. 100% das âncoras obrigatórias (identidade, CNPJ, competência, quando configuradas) lidas com
   valor não vazio e validador de forma aprovado.
3. CNPJ com 14 dígitos, DV válido, ocorrência única no campo, exatamente um cliente ativo e razão
   social estrita quando configurada.
4. Competência com candidato único, parseada, em `[1990-01, mês atual]` e coerente com a data de
   emissão quando houver.
5. Protocolo oficial e único quando o molde tem âncora de protocolo.
6. Sem duplicidade SHA-256 para cliente+obrigação+competência e sem protocolo conflitante sem
   decisão humana registrada.
7. Camada de texto presente e qualidade de extração acima do piso (ou OCR com qualidade medida e
   teto menor).
8. Nenhum layout concorrente com identidade lida para alvo distinto.
9. Decisão registrada com autor, evidência (flags/hashes, nunca valores em claro) e timestamp.

O selo **não espera corpus**: é determinístico. O histórico de confirmações pertence ao status
**`auto`**, não ao nível 4. Para `auto` (aceite sem revisão) soma-se: molde com histórico suficiente
de confirmações e limite inferior de precisão ≥ alvo; molde novo fica no máximo em revisão.

O que "100%" **nunca** significa: probabilidade 1 de o documento ser o que se pensa; ausência de
erro de cadastro do cliente; que a região da âncora aponta para o campo semanticamente certo; que a
camada de texto do PDF não está mentindo.

Exibição recomendada: **"Verificado · 5/5 provas"**, com denominador variável e nível ordinal
derivado das provas aplicáveis:

| Nível | Significado |
| --- | --- |
| N0 | Sem layout reconhecido |
| N1 | Layout reconhecido (identidade lida) |
| N2 | Cliente resolvido por CNPJ (e razão social quando configurada) |
| N3 | Obrigação e competência resolvidas |
| N4 | **Verificado**: todas as provas determinísticas aplicáveis passaram |

O vetor de provas usa `'pass' | 'fail' | 'unknown' | 'n/a'` e o contrato grava `applicable:
ProofId[]`. A regra tolerante (âncora não configurada não descarta o layout) exige essa distinção:
"não configurado" é `n/a`; "não lido" é `unknown`. Sem isso, um molde enxuto e um documento mal lido
colapsam no mesmo estado e o N4 vira refém do molde mais exigente do sistema.

Probabilidade contínua só aparece na fase de calibração, com intervalo e gatilho de volume (P1).

---

## 5. Propostas priorizadas

Legenda: **P** ≤ 1 dia · **M** 2–5 dias · **G** > 1 sprint.

### 5.1 P0 — selo verificável, abstenção e verdade capturada

O P0 **não** entrega probabilidade calibrada. Entrega um selo discreto, abstenção explícita e a
captura do ground truth que torna a calibração possível depois. Calibrar sem rótulo real e volume
por estrato (layout, idealmente campo) produz um número calibrado que é overfitting vestido de
rigor. A ordem abaixo é a ordem de execução.

| ID | Proposta | O que muda | Onde entra | Esforço |
| --- | --- | --- | --- | --- |
| P0-1 | **Um contrato, uma UI, zero 100 fabricados**: `RecognitionEvidence { nivel: 0..4, provas: Record<ProofId, 'pass' \| 'fail' \| 'unknown' \| 'n/a'>, applicable: ProofId[], status: 'verificado' \| 'auto' \| 'review' \| 'rejected', reasons, templateId, engineVersion }`; `protocolConfidence` só vem da prévia do Main e o selo "direto" exige `status === 'auto'`, nunca `=== 100` | Acaba com os três números concorrentes e com o verde circular. A parte de matar o 100 é **incondicional** (só reduz aceite); a flag serve para o contrato alimentar fila e ordenação | `document-recognition.ts`, `shared/types.ts`, `conference-queue.ts`, `conference-dropzone.tsx:719-720`, `:1014`, `:1756-1757`, `automation.ts:521-528` | M |
| P0-2 | **Portão de provas + `needs-review` + âncora ponderada por raridade**: provas obrigatórias (assinatura do layout, âncoras obrigatórias com validador de forma, CNPJ válido/único/do cliente, nome, competência parseada e na faixa, protocolo oficial único, sem duplicidade SHA); peso da âncora proporcional ao quanto o texto dela discrimina entre moldes (âncora presente em todos os moldes vale pouco); falhou prova ⇒ `needs-review` com motivo | Nenhum aceite sem prova; "sei o molde, mas não afirmo cliente/competência" deixa de virar verde. A ponderação por raridade muda a escala do score: ele é **normalizado antes de qualquer comparação** e o `RECOGNITION_TIE_EPSILON = 40` absoluto é substituído pela regra de conflito (≥ 2 layouts com identidade lida e alvo distinto ⇒ revisão). Limiar absoluto sobrevivente precisa ser recalibrado | `document-recognition.ts:103-119`, `:180-271`, `:418-440`, `automation.ts:521-555`, `protocol.ts`, `conference-queue.ts:246-267` | M |
| P0-3 | **Persistir evidência e marcar o passado por estrutura**: gravar `evidence_json` (vetor de provas) + decisão + `engine_version` (e versão do índice/tokenizador); o nível é derivado na leitura. A coorte antiga recebe **duas marcas**: `engine_version = 'legacy'` **e** `evidence_status = 'legacy'` — `legacy` é política (documento antigo, decisão antiga, legítima no seu tempo), `missing` é defeito (documento novo cuja evidência não foi gravada); só a marca de legado esconderia um bug de gravação dentro da coorte. A separação é **estrutural**: a tabela base serve UI/rastreabilidade e a camada de análise (calibração, precisão@auto, breaker, painel) lê apenas uma **view** que já exclui `evidence_status <> 'present'` ou `engine_version` ausente | Histórico reanalisável para linhas novas; auditoria de graça. Com a view, esquecer a exclusão exige apagar código; com filtro solto, esquecer é o caminho natural | `automation.ts:873`, migração aditiva em `schema.ts`/`migrations.ts`, `protocol.ts:240-266`, `handlers.ts:1741-1755` | M |
| P0-4 | **Ground truth da revisão humana + CaseIndex com recuperação dupla**: cada aceite, rejeição ou correção na Conferência alimenta `recognition_labels { previsto, aceitos, corrigidos, motivos, ator, snapshot da evidência }` e o índice com a chave exata `(layoutSignature, clientId, competence) → desfecho` (sem corpo). A recuperação é **dupla**: exata pela chave (calibração) e por similaridade montada a partir dos **nomes das âncoras** (sugerir molde para documento novo) — ranquear texto sobre hash de layout é ruído, não similaridade. Competência vira inteiro `AAAAMM` no índice, nunca string. Antes de confiar na privacidade da assinatura, provar que ela deriva só de nomes/regiões de âncora e nunca dos valores lidos | Torna `similarCases` real e o corpus rotulado útil; destrava o resto | `conference-dropzone.tsx` (decisões), `electron/main/lexical/case-index.ts`, repositório de labels no Main | M |
| P0-5 | **Semântica real de shadow + telemetria de resultado**: `shadow` fica **invisível** ao usuário e grava sugestão × decisão × acerto, tempo e contagens; `advisory` mostra sugestão rotulada sem tocar na decisão | Shadow deixa de gastar CPU sem provar nada; advisory deixa de ser indistinguível | `handlers.ts:1308-1359`, `conference-dropzone.tsx:572-582`, `template-index.ts:47-74` | M |
| P0-6 | **Fixture dourada pequena + harness de degradação**: 15 casos no CI = 1 por família de falso positivo (FP-1..FP-9) + 6 positivos limpos; a amplitude (ruído, adversariais, duplicidade, ambiguidade) fica para o P2. O harness mutila o texto (derruba 10–30% das âncoras, aplica confusões de OCR O/0, I/1, l/1, trunca), **fixa `engine_version` e a versão do índice** e exige que a decisão **só enfraqueça** — nunca fortaleça, nunca troque de destino, nunca resolva ambiguidade em aceite | Pega a classe de erro que mata o sistema sem esperar o corpus completo. O primeiro build vermelho será a degradação destruindo a âncora do layout concorrente e "resolvendo" a ambiguidade sozinha: isso é falha, não aprovação — não relaxe o invariante | `tests/unit/document-recognition.test.ts`, `tests/recognition/` | M |
| P0-7 | **Corrigir a contradição do cache**: single-flight de verdade no `ExtractionCache` (ou remover `inFlight` e declarar que a dedupe é só sequencial), TTL checado também em `extractPages` e versão do parser/tokenizador na chave | "Layouts idênticos extraem uma vez" passa a valer de fato; hit velho não sobrevive a mudança de parser | `electron/main/lexical/extraction-cache.ts:35`, `:49-61`, `:118-127` | P |
| P0-8 | **Auditoria pós-protocolo com sorteio determinístico**: o sorteio acontece **no evento de protocolo**, nunca no reconhecimento (ali o documento ainda pode ir para a Conferência, e amostrar reintroduz o viés). O item sorteado **não volta para revisão** — já foi enviado; a auditoria é fila posterior paralela. Sorteio determinístico por `hash(documento, engine_version)`, e cada linha guarda a taxa usada (sem ela não há peso). Revisor **cego à predição**: preenche cliente/obrigação/competência antes de comparar. Estratos com piso e censo quando pequenos; agregado com peso inverso da probabilidade de seleção (IPW) | Torna a precisão@auto estimável e reproduzível; sem isso a amostra mede concordância com o sistema ou só o rejeitado | Nova tabela de auditoria no Main, `conference-dropzone.tsx` (decisões), `shared/constants.ts` | M |

> **Nota de sequenciamento.** A flag lexical `off` continua correta e nenhum item acima depende de
> ligá-la: são do caminho de reconhecimento/protocolo, não do motor lexical.

### 5.2 P1 — calibração e sinais (somente após o gatilho de volume)

| ID | Proposta | Resumo |
| --- | --- | --- |
| P1-1 | **Calibração contínua por campo, com gatilho derivado do alvo** | Features objetivas (`anchorTextPresent`, validador por tipo, área/densidade, camada de texto, sobreposição, truncamento) → regressão isotônica versionada (`calibrator.v1`). **Gatilho pelo alvo, não por "dezenas":** com zero erros, a regra de três (IC95) exige ~300 aceitos por molde para sustentar 99% e ~600 para 99,5% — com 30 casos o limite inferior fica em ~88–90%. Então: ou o alvo inicial aceita intervalo largo e aperta com o volume, ou a calibração espera meses de operação. Antes do gatilho, fica o nível ordinal. Medir ECE/Brier com k-fold e intervalo. |
| P1-2 | **Validação cruzada entre campos** | `cnpj_name_consistent`, `cnpj_obligation_expected`, `competence_issue_date`, faixa real da competência, candidato único |
| P1-3 | **Limiar hierárquico com encolhimento (3 níveis)** | A célula por competência encolhe para o cliente no molde, que encolhe para o comportamento global do molde. Abaixo do piso de casos a célula mostra **contagem crua** ("três casos, dois corrigidos"), nunca porcentagem — 1 caso com 1 correção não pode virar "100% de erro". Sem o prior do nível acima, o limiar por molde não tem de onde tirar o número |
| P1-4 | **Qualidade de extração explícita** | `text_layer_present`, `chars_in_region`, `alnum_ratio`, `truncated`, sobreposição entre âncoras, página ausente; teto de confiança quando baixa |
| P1-5 | **Análise offline dos rótulos capturados** | Matriz de confusão, precisão por molde, drift e sugestões de ajuste com suporte estatístico; limiar só muda por configuração revisada |
| P1-6 | **Circuit breaker por precisão observada** | Precisão auditada caiu ⇒ congela `auto` do molde/global e manda para revisão |
| P1-7 | **Reexecução shadow da coorte legada** | Roda o motor novo em shadow sobre os documentos antigos e grava o resultado como **linha nova**, nunca sobrescrevendo: dá a decisão da política antiga e da nova sobre o mesmo documento, evitando comparar coortes distintas no tempo (onde mudança de motor e de população se confundem) |

### 5.3 P2 — motor e operação

| ID | Proposta | Resumo |
| --- | --- | --- |
| P2-1 | **Lexical como feature calibrada** | `lexical_rank1_margin`, `matched_tokens`, `trigram_ratio`, `near_duplicate_template` entram no calibrador depois que ele existir; a flag mantém `off/shadow/advisory` |
| P2-2 | **Painel de confiabilidade** | Precisão@auto, abstenção, ECE, erros por motivo e latência; só códigos, flags e hashes |
| P2-3 | **Corpus adversarial permanente** | Amplia a fixture do P0-6 com cada família FP-1..FP-9 e desfecho esperado em CI |
| P2-4 | **Fila de revisão priorizada por incerteza** | Ordenar pela força da evidência, agrupar por molde/motivo, confirmar em 1 clique |
| P2-5 | **OCR real com qualidade medida** | Flag própria, teto menor por campo; nunca auto-protocolar só com OCR |

### 5.4 Flags e sinais propostos

| Flag/sinal | Valores | Padrão | Para quê |
| --- | --- | --- | --- |
| `AURUMBIT_RECOGNITION_LEXICAL` | `off`/`shadow`/`advisory` | `off` (mantido) | conselho lexical; `shadow` invisível com telemetria, `advisory` rotulado |
| `AURUMBIT_RECOGNITION_EVIDENCE` | `off`/`shadow`/`enforce` | `shadow` | contrato de evidência na fila e na ordenação; matar o 100 fabricado é incondicional e não depende desta flag |
| `AURUMBIT_RECOGNITION_CALIBRATOR` | `off`/`v1` | `off` | calibração por campo; só liga com o gatilho de volume cumprido |
| `AURUMBIT_RECOGNITION_TEMPLATE_THRESHOLD` | `off`/`on` | `off` | limiar por molde com encolhimento |
| `AURUMBIT_RECOGNITION_BREAKER` | `off`/`on` | `on` no `enforce` | circuito por precisão observada |
| `AURUMBIT_OCR_REAL` | `off`/`on` | `off` | OCR real (P2) |

---

## 6. Corpus dourado e matriz de testes

O plano lexical já pede um corpus (F0), mas ele não existe em uso: dos fixtures versionados, só
`anchor-basic.pdf` é exercitado (num teste de stress que confere hash). A regressão começa pequena
(15 casos no P0-6: 1 por família de falso positivo + 6 positivos limpos) e cresce: esperar o corpus
completo para soltar o selo **Verificado** troca um ganho barato de confiança por semanas de
trabalho. Meta de maturidade:

| Grupo | Mínimo | Tipos |
| --- | ---: | --- |
| Positivos limpos | 10 | Certificado de escrituração, DAS/PGDAS, guia ISS com protocolo, recibo de declaração, certidão negativa (5 famílias × 2) |
| Positivos com ruído | 8 | OCR com letra trocada/faltando, acento, CNPJ formatado vs dígitos, CNPJ quebrado em 2 linhas, competência em formatos variados |
| Negativos difíceis | 8 | Mesmo layout de outra prefeitura/obrigação/cliente, molde inativo, layout quase igual |
| Campos ausentes/ilegíveis | 6 | Sem CNPJ/competência/identidade, razão social divergente, CNPJ inválido, competência ambígua |
| Adversariais | 8 | Criptografado, corrompido, imagem sem texto, página inteira, âncora de 1 caractere, âncoras sobrepostas, 50 páginas, `stagingPath` inseguro |
| Duplicidade/conflito | 4 | Mesmo SHA protocolado, mesmo protocolo, competência já protocolada, substituição |
| Ambiguidade operacional | 4 | 2 clientes com mesmo CNPJ, 2 layouts empatados, 2 obrigações, cliente sem cadastro |
| Multi-layout mesma obrigação | 2 | Duas prefeituras válidas |
| **Total da matriz completa (P2)** | **50** | |

Testes que hoje faltam e devem entrar no CI (detalhe completo no relatório de QA):

- **Degradação (harness de mutação):** mutila o texto do caso dourado (derruba 10–30% das âncoras,
  aplica confusões de OCR O/0, I/1, l/1, trunca valores) e afirma que a decisão **só piora**: nunca
  fortalece, nunca troca de destino, nunca sobe de nível e nunca resolve ambiguidade em aceite. O
  caso em que a degradação destrói a âncora do layout concorrente e "resolve" a ambiguidade é
  falha, não aprovação.
- **Monotonicidade com versão fixada:** adicionar prova não baixa o nível; remover prova não mantém
  o selo. A asserção fixa `engine_version` e a versão do índice: como o IDF depende do corpus de
  moldes, cadastrar um molde recalcula pesos e pode mudar o nível de um documento intocado. Sem
  pinar, o teste vira flaky e o invariante é "ajustado" para passar.
- **Evidência persistida:** o vetor gravado + versão do motor derivam o mesmo nível na leitura, e
  uma mudança de versão não reescreve o passado.
- **Ground truth:** confirmação humana na Conferência cria caso no `CaseIndex` (chave estruturada) e linha em `recognition_labels`, sem corpo do documento.
- **Contrato de medição (2 testes que impedem a recaída):** (1) o cálculo de precisão@auto só
  consome linhas efetivamente amostradas e concluídas — qualquer linha legada no conjunto falha;
  (2) documento que passou por revisão humana nunca entra na amostra, testado com uma decisão de
  Conferência e uma de auto-protocolo no mesmo lote.
- **Sorteio reproduzível:** mesma entrada + mesma `engine_version` ⇒ mesma amostra; a taxa gravada
  confere com a taxa efetiva.
- **CaseIndex:** recuperação exata pela chave e por similaridade de nomes de âncora; competência como
  inteiro; assinatura derivada só de nomes/regiões, sem valores lidos.
- **Semântica dos modos:** `shadow` não aparece na UI e grava telemetria de resultado; `advisory`
  mostra sugestão rotulada sem alterar `templateId`/`clientId`/`attentionReason`.
- **Flag e paridade:** `off`/`shadow`/`advisory`/valor desconhecido; `rankTemplates` e
  `similarCases`; `stagingPath` inseguro; **paridade de decisão** do `RecognitionOutcome` nos três
  modos.
- **Adversariais:** criptografado, corrompido, imagem sem texto, competência ambígua/ausente/inválida,
  negativos de mesmo layout (outra prefeitura, outro cliente).
- **Fronteiras:** empate 39/40, 79/80, 89/90/91, clamp 0..100 e monotonicidade da confiança.
- **Chunking/cancelamento/fallback:** 161+ âncoras, cancelamento entre lotes, falha de grupo e de
  âncora individual.
- **Cache:** concorrência no mesmo `stagingPath` (1 extração), TTL em `extract` **e**
  `extractPages`, evicção, invalidação.
- **Índices:** `TemplateIndex` (top 3, invalidação) e `CaseIndex` (populado, determinístico) — hoje
  sem teste; `CaseIndex` nem é populado em produção.
- **CI:** `test:coverage` nunca roda (thresholds inertes) e o `include` exclui reconhecimento, fila,
  `lexical/**`, `automation.ts`; a Conferência não tem e2e.

---

## 7. Métricas e critérios de aceite

- **Precisão@auto** = entre os aceitos automaticamente, a fração correta por um revisor. A amostra é
  sorteada **no evento de protocolo** (nunca no reconhecimento, quando o documento ainda pode ir
  para a Conferência), de forma determinística por hash do documento + versão do motor, com a taxa
  registrada por linha. É uma fila de auditoria **posterior**: o item já foi enviado e não volta para
  revisão. O revisor é cego à predição (preenche cliente/obrigação/competência antes de comparar) e o
  agregado usa peso inverso da probabilidade de seleção (IPW). Sem isso, mede-se concordância com o
  sistema ou só o rejeitado (viés de seleção total).
- **Estratificação da amostra** = piso por estrato e censo quando o estrato é pequeno; taxa fixa
  superamostra moldes grandes e deixa moldes pequenos com dois casos no mês, sem conclusão.
- **Cobertura** = aceitos corretos / total de documentos válidos.
- **Abstenção** = enviados a revisão / total.
- **Nível ordinal** = distribuição N0–N4 e contagem de provas por documento; "Verificado com prova
  aplicável faltando" deve ser zero por construção.
- **Calibração** = Brier, ECE e diagrama de confiabilidade por campo e para "todos os campos críticos
  corretos". **Só é medida depois do gatilho de volume** (P1-1); não é critério do P0.
- **Custo por documento** = `P(erro aceito) × c_erro + P(revisão) × c_revisão`.
- Sempre com intervalo de confiança (bootstrap ou Wilson), nunca um ponto solto.

| Critério | Fase | Alvo sugerido |
| --- | --- | --- |
| Verificado com prova aplicável faltando | P0 | 0 |
| Decisão que fortalece após degradação | P0 | 0 |
| Falsos aceites nas 9 famílias FP | P0 | zero na fixture de 15 casos |
| Precisão@auto | P1 | **limite superior do erro < 1%** (≈ 300 auditorias sem erro) ou intervalo bayesiano com prior explícito; 99,5% exige ~600 |
| Nenhum molde ativo | P1 | erro observado > 1% quando houver ≥ 300 amostras; abaixo disso, monitorar sem concluir |
| Abstenção | P0/P1 | ≤ 20% na fixture (ajustável pelo dono) |
| ECE (campos críticos) | P1 (após gatilho) | ≤ 0,05 |
| Regressão de cobertura | P1 | ≤ 5 pontos percentuais por mudança |
| Falsos aceites na matriz completa | P2 | zero |

**Aritmética honesta.** Com 1 erro em 100 auditados, o limite superior do erro (95%) fica em ~5,4%;
com zero erros em 100, ~3%. Para afirmar erro < 1% são necessárias ~300 auditorias sem erro; < 0,5%,
~600. Um critério de "limite inferior de precisão ≥ 99%" **não é atingível** com estimador
frequentista: com zero erros observados o limite inferior é zero por construção, e não existe tamanho
de amostra que resolva. O custo é decisão de negócio: 10% de 1.000 aceitos/mês = 100 auditorias
humanas/mês, e chegar a 0,5% leva ~6 meses.

---

## 8. Roadmap

1. **Verdade do número:** P0-1 (contrato único, UI, matar os 100 fabricados) + P0-7 (cache), que são
   baratos e independentes do motor lexical. Matar o `protocolConfidence = 100` e exigir
   `status === 'auto'` no selo direto é **incondicional** (sem flag); a flag cobre o contrato de
   evidência na fila e na ordenação.
2. **Portão:** P0-2 (provas determinísticas, `needs-review`, âncora ponderada por raridade).
3. **Schema da verdade:** P0-3 (dupla marca de legado + view de calibração).
4. **Índice estruturado:** P0-4 (chave exata + recuperação por nomes de âncora; competência inteira).
5. **Auditoria:** P0-8 (tabela de auditoria com sorteio determinístico no evento de protocolo).
6. **Telemetria e rede de segurança:** P0-5 (shadow invisível com resultado) e P0-6 (fixture
   pequena + harness de degradação).
7. **Agregação hierárquica:** P1-3 (molde → cliente → competência, contagem crua abaixo do piso).
8. **Calibração:** P1-1 só quando o volume exigido pelo alvo for cumprido (meses de operação
   acumulando aceitos auditados); depois P1-2, P1-4 a P1-7 e P2.

**Recomendação de QA:** manter `AURUMBIT_RECOGNITION_LEXICAL=off` e **não** aumentar a confiança
declarada nem remover a flag até os P0 estarem verdes no CI. Esse NO-GO vale para o motor lexical; ele
não bloqueia os itens acima, que corrigem o caminho de reconhecimento/protocolo. Com os P0 verdes,
`shadow` pode ser calibrado; `advisory` exige a matriz de sugestões sem efeito na fila.

---

## 9. Perguntas para o dono

1. Aceita o selo **Verificado** + nível ordinal (N0–N4, "X/X provas" com denominador variável) no
   P0, com probabilidade calibrada só depois do gatilho de volume?
2. Qual o alvo de precisão@auto (sugestão: 99,5%), quanta abstenção é aceitável por mês e por quanto
   tempo aceita um intervalo largo antes de exigir o número apertado?
3. O custo de um protocolo errado justifica manter o padrão conservador mesmo com mais revisão
   manual?
4. Quando o primeiro corpus dourado pode ser montado (com documentos redigidos/anonimizados)?

---

## 10. Referências

- [Plano do motor lexical](../PLANO_MOTOR_LEXICAL_RECONHECIMENTO_2026-12-19.md)
- [Reconhecimento de Documentos](../../knowledge/reconhecimento-documentos.md)
- [Protocolo e Substituição de Documentos](../../knowledge/protocolo-substituicao-documentos.md)
- [ADR 0009 — Arquivos e automação documental](../adr/0009-arquivos-automacao-documental.md)
- [Estilo da documentação](../ESTILO_DOCUMENTACAO.md)
- Código: `src/lib/document-recognition.ts`, `electron/main/documents/automation.ts`,
  `electron/main/documents/anchor-suggestions.ts`, `electron/main/documents/protocol.ts`,
  `shared/lexical/index.ts`, `shared/client-identity.ts`, `shared/constants.ts`
