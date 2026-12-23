# Pesquisa: bloqueio de IP no Portal SVRS (23/12/2026)

> **Proposta.** Pesquisa feita em 23/12/2026 (evidência local + consulta ao especialista em IA
> do Adapta ONE). Ainda não implementada; o dono decide o que entra. O estado atual do fluxo
> está em [Fluxo de coleta de saída pelo SIGA](FLUXO_COLETA_SAIDA_SIGA.md).

O bloqueio "IP não autorizado devido múltiplas consultas" no download de XML por chave não é uma
cota publicada: o portal é um canal manual, limitado por IP e por antiabuso. A saída para volume é
tirar as chaves do portal (distribuição por CNPJ e exportação do emissor/SIGA) e usar o portal só
no resíduo, a ≤ 1 consulta/h.

---

## 1. Evidência local (banco e logs reais de dev)

- Bloqueio é **por IP** e reaparece em qualquer horário, inclusive de madrugada: o run noturno
  rendeu ~1 XML/h, igual ao run diurno. **Noite não baixa melhor.**
- Em 23/12, após o lock vencer, a lane baixou **1 XML** e a consulta seguinte foi recusada; o
  orçamento registrou `recusas: 1` e novo lock de 1 h com apenas **2 consultas** na janela.
  Isso indica tolerância baixíssima (ou bloqueio residual do servidor), não cota de 10/h.
- Fila na data: **859 chaves pendentes**, 31 bloqueadas, 1.267 jobs legados do portal,
  890 documentos em `COLETANDO`.
- O limite real do SVRS **não é publicado**; a janela de 10/h é uma margem conservadora nossa.

### Triagem das filas (23/12/2026, banco real de dev, só agregados)

- **859 chaves pendentes**: todas de **notas próprias** (emitente da chave = CNPJ da
  empresa), **764 NFC-e** e 95 NF-e, de 4 empresas, com 0 tentativas e 1–7 dias de idade.
  Todas já têm documento em `COLETANDO` **com `xml_path`** (resumo arquivado): o alvo é o XML
  completo.
- **1.267 jobs legados do portal**: **todos** já estão na fila de chaves (nenhum trabalho
  exclusivo do legado).
- **886 documentos em `COLETANDO`**: todos com job e `xml_path` (nenhum órfão).
- Consequência: não há nota de terceiro na fila, então a distribuição por NSU não resolve
  este passivo; para as próprias, as vias são o portal (resíduo) ou a exportação do
  emissor/SIGA.

## 2. Consulta ao especialista em IA (resumo fiel)

Pergunta enviada: como maximizar a vazão sem agravar o bloqueio, avaliando (a) reduzir para 1/h,
(b) só à noite, (c) múltiplos IPs, (d) keep-alive/sessão, (e) outras fontes de XML, (f) protocolo.

Diagnóstico do especialista:

1. O portal por chave tem **antiabuso**, não cota; se a janela é deslizante, tentar durante o
   bloqueio reinicia a contagem.
2. O contador pode ser **CNPJ/certificado + IP**, não só IP (NT 2014.002).
3. O IP pode ser **compartilhado** (CGNAT/nuvem) e sofrer com o vizinho.
4. Timeout que gera retry conta como **nova consulta**; vale instrumentar antes de concluir.

## 3. Opções avaliadas

| Opção | Veredito | Por quê |
| --- | --- | --- |
| (a) Reduzir para 1/h | Paliativo | Seguro, mas 859 chaves ≈ 36 dias; serve de teto do resíduo |
| (b) Só à noite | Ineficaz | Não há cota por horário; o bloqueio ocorre de madrugada também |
| (c) Múltiplos IPs | Descartado | Contorna controle de acesso, risco de termos e de punição ao CNPJ/certificado |
| (d) Keep-alive/sessão | Fazer | Reduz retry duplicado e latência, não aumenta limite |
| (e) Outras fontes | **Solução** | Distribuição por NSU (cota por CNPJ, 50 por chamada) e emissor/SIGA para notas próprias |
| (f) Headers/protocolo | Não é alavanca | Seguir o fluxo real do formulário, 1 requisição por chave, sem paralelismo |

## 4. Plano recomendado

1. **Parar a sangria**: congelar a fila do portal; registrar por tentativa (timestamp, chave,
   HTTP, mensagem) para separar bloqueio do portal de bloqueio inferido pelo app.
2. **Confirmar a natureza do bloqueio**: sonda controlada por dia; contar requisições reais
   enviadas antes do bloqueio e durante ele (form + download + retry).
3. **Triar as 859 chaves**: emitida/recebida pelo cliente, manifestação existente, já baixada,
   idade, UF/IE. Deduplicar. É o passo que mais reduz a fila sem custo.
4. **Migrar o volume para a distribuição por CNPJ** (já existe no repo para entrada): cursor
   `ultNSU` por destinatário, lotes de 50, espera de 1 h em 137, um único sistema por CNPJ.
5. **Fechar as emitidas próprias na origem**: exportação de XML do emissor/SIGA de cada cliente
   (decisão do dono; hoje o SIGA é só chaves) ou download por período na SEFAZ da UF.
6. **Resíduo no portal, mínimo e disciplinado**: uma conexão persistente, sessão reutilizada,
   intervalo ≥ 60 min, nenhuma tentativa durante bloqueio, parada no primeiro bloqueio.
7. **Operação contínua**: um ponto de captura por CNPJ, alerta de 656/137 e captura diária para
   a fila não voltar a centenas.

## 5. Divergências e decisões do dono

- O especialista sugere **zerar o escalonamento 1h→2h→4h→6h** para observar o portal. O repo o
  mantém como defesa: ele não envia requisição durante o bloqueio e evita marteladas. Decisão do
  dono se fica.
- O especialista aponta o **emissor/ERP** como fonte do XML das notas próprias; o repo decidiu
  que o SIGA é só chaves. Revisitar essa decisão depende do dono (existe mecanismo de exportação
  no SIGA, mas não foi adotado).
- A triagem (passo 3) e a fila por NSU (passo 4) já têm peças no repo (`dfe-nsu-control`,
  `dfe_chave_jobs`, distribuição de entrada); falta decidir o escopo.

## 6. Próximos passos

Pedir o ok do dono antes de implementar. Candidatos de primeira entrega: triagem das 859 chaves
(relatório por origem/manifestação/idade) e instrumentação de tentativas do portal.

## 7. Aplicado em 23/12/2026

- `limiteSvrsEfetivo`: a janela do SVRS cai para **1 consulta/h por 24 h** após qualquer bloqueio
  registrado (`ultimo_bloqueio_ate`) e volta ao teto padrão depois da carência. Instalação limpa
  não é penalizada (começa no teto). A linha de `dfe_orcamentos` passa a refletir o teto efetivo,
  então `reservar` e o painel concordam com o débito.
- `proximaConsultaSvrsPermitida` + `intervaloMinimoSvrs`: semáforo global por IP no ponto que fala
  com o portal (`baixarXmlSvrsComLimite`), com intervalo de **61–70 min** (jitter determinístico
  por IP) desde o último uso e dominado pelo bloqueio durável quando ele é maior. Retry, reinício
  ou segunda lane não furam a espera; a espera agenda o job (nunca sonda dentro do bloqueio).
- Clique do SIGA: a linha mais externa que casa o CNPJ é única; se houver âncora com `href`, navega
  pela URL; senão dispara a sequência completa de ponteiro no elemento mais interno interativo
  (com hit-test de interceptação) e devolve `navegou-href` / `clicado:<elemento>` /
  `interceptado:<elemento>` / `sem-alvo` no trace da sessão.
- A triagem acima foi extraída do banco real e não altera dados.

## 8. Aposentadoria da fila legada

- `dfe_portal_jobs` já não é dona de nenhuma chave: aposentar os jobs que têm a mesma chave
  em `dfe_chave_jobs` (status `cancelado`, motivo "migrado", 500/tick, idempotente). O
  histórico permanece nas duas tabelas e em `dfe_fila_eventos`; nada é apagado.
- A tabela legada `dfe_portal_consumo` continua só como histórico do orçamento antigo.
