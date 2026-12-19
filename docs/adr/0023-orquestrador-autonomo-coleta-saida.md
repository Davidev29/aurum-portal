# ADR 0023 — Orquestrador autônomo da coleta de saída com especialistas limitados

- **Status:** Aceita
- **Data:** 19/12/2026
- **Decisores:** Dono do produto
- **Relacionados:** ADR 0013 (fila persistente com lease e idempotência), ADR 0017
  (fail-closed e auditoria bloqueante), ADR 0022 (reconciliação com autorremediação),
  [estudo do orquestrador](../estudos/ORQUESTRADOR_AUTONOMO_COLETA_SAIDA.md)

## Contexto

A coleta de XML de saída (NF-e/NFC-e emitidas) depende hoje de estados que só um humano
resolve: teto de tentativas que para o job, `captcha` eterno, sessão SIGA em `manual`,
competência em erro perpétuo, documento `COLETANDO` sem reaper, empresa inelegível em
silêncio e divergência local × SEFAZ apenas logada. As filas mantêm relógios, tentativas e
terminais próprios; o mesmo A1 é disputado por lanes que não compartilham exclusão; e os
testes provam peças, não o sistema sem humano.

A avaliação completa, com evidência de arquivo e linha, está no estudo referenciado.

## Decisão

1. **Dono único do agendamento.** O ledger `dfe_coleta_casos` decide quando e qual
   especialista roda. As filas existentes viram registros de tentativa subordinados e a
   sua projeção é escrita pelo orquestrador, nunca decidida por elas.
2. **Especialistas com contrato fechado.** Cada especialista tem percepção, política,
   uma ação por ativação, verificação e evidência. Desfecho é vocabulário fechado
   (`resolvido`, `progresso`, `aguardar`, `delegar`, `estacionar`, `falha`); toda exceção
   vira `falha` e a política sempre mapeia o próximo passo.
3. **Materialização total e máquina de estados guardada.** Toda linha não-terminal de
   fila tem caso ativo; transições impossíveis são recusadas; `resolvido` é terminal para
   o sistema e só o dono reabre.
4. **Lease por certificado com fencing.** Ordem certificado → partição de sessão →
   empresa → caso; heartbeats, token monotônico e aborto ao perder o lease; todas as lanes
   e disparos manuais passam pelo mesmo despachante.
5. **Orçamento por dimensão.** SEFAZ/CNPJ, SVRS/IP, sessão SIGA, certificado e empresa têm
   contadores separados com débito atômico condicional, breaker e justiça por empresa.
6. **Trilha de evidência encadeada.** `dfe_coleta_eventos` é append-only com hash
   encadeado, autoria, correlação e âncora externa diária; a ingestão fiscal é o único
   caminho de escrita e continua fail-closed (XMLDSig, posse, chave, DV).
7. **Censo de erros.** Todo desfecho desconhecido vira fingerprint normalizado e triável;
   nenhum erro desconhecido é terminal sem triagem.
8. **Reparação só aditiva e segura.** O que exige julgamento vira caso estacionado com
   motivo, nunca correção heurística de dado fiscal (ADR 0022).
9. **Prova antes de promessa.** Crash injection, concorrência multi-processo, caos,
   simulação de capacidade, canário real, soak de 72 h com taxa de resolução e mutation
   testing. Soak com tudo estacionado reprova.

## Consequências

**Positivas**

- Nenhum caso fiscal fica sem próximo passo automático por mais de um prazo.
- O mesmo certificado deixa de ser usado por duas lanes; o orçamento passa a refletir o
  limite real.
- Falhas deixam de ser silenciosas: toda ativação tem evidência encadeada e todo erro
  desconhecido tem linha no censo.
- O sistema aceita mudança de portal como caso estacionado que retoma, em vez de perder
  notas.
- A autonomia é mensurável e a meta de 99% pode ser provada ou reprovada por simulação.

**Negativas**

- Mais uma tabela de estado para manter; exige reconciliação no boot enquanto a migração
  das lanes antigas não termina.
- A triagem do censo e a promoção de contrato para efeito fiscal continuam sendo
  decisões humanas.
- Um adversário com controle total do processo e do banco limita a garantia da trilha a
  detecção, não prevenção.
- O ganho de automação depende de o app rodar continuamente numa sessão interativa.

## Alternativas consideradas

1. **Manter as filas como agendadores e só adicionar retry infinito** — rejeitada: não
   elimina o limbo nem a divergência entre relógios; o retry infinito consome cota sem
   provar progresso.
2. **Reescrever tudo numa fila única de casos** (big bang) — rejeitada: descartaria a
   idempotência, a ingestão endurecida e os clientes já validados; o ledger sobre as filas
   chega ao mesmo invariante de forma incremental.
3. **Deixar a correção a cargo do operador** — rejeitada: é exatamente o que o produto não
   quer.
4. **Usar um modelo de linguagem como executor do loop** — rejeitada: o caminho fiscal é
   determinístico e auditável; um modelo pode, no máximo, sugerir hipótese em modo
   `advisory`, nunca executar ação.
