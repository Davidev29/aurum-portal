# Fluxo SIGA de saída multiempresa

> **Proposta.** Desenho consolidado do fluxo de coleta automática das notas de SAÍDA via
> SIGA/SEFAZ-CE. A maior parte ainda não está implementada. O estado atual do código está
> descrito na seção 2 e o mapeamento de gaps de calibração em
> [siga-calib-gaps](../knowledge/siga-calib-gaps.md).

Mapa técnico completo do fluxo silencioso de coleta: sessão SIGA invisível → seleção do
contribuinte → exportação analítica XLSX → fila durável → download mTLS no portal CE →
ingestão XML → documento fiscal, para todas as empresas PJ ativas com e-CNPJ vinculado.

---

## 1. Objetivo e escopo

- A coleta das notas EMITIDAS (SAÍDA/EMISSOR) deve rodar 100% por dentro do software,
  sem tela, sem seção ativa e sem que o usuário veja o mecanismo.
- Vale para toda empresa PJ ativa com e-CNPJ vinculado no cofre. O CNPJ RR FRIOS
  (54509552000159) é apenas a empresa-teste do portal.
- O fluxo termina com o XML completo arquivado e o documento em status final. A chave
  sozinha não é o documento fiscal.

## 2. Estado atual do código

| Peça | Estado | Onde |
| --- | --- | --- |
| Parser XLSX | Implementado (Indicadores = oráculo; analítico = chaves) | `electron/main/dfe/dfe-siga-xlsx.ts` |
| Orquestração da coleta | Implementada com fonte injetável | `electron/main/dfe/dfe-siga-coleta.ts` |
| Tick automático | Implementado e ligado, sem fonte | `electron/main/dfe/dfe-siga-automatica.ts`, `dfe-siga-automatica-worker.ts`, `electron/main/index.ts` |
| Fonte SIGA real | Implementada sobre a sessão (a calibrar no portal real) | `electron/main/dfe/dfe-siga-sessao-fonte.ts` |
| Sessão SIGA invisível | Ligada ao worker pelo `SessionManager` | `electron/main/sessions/manager.ts`, `electron/main/index.ts` |
| UF da empresa | Campo `uf` no cliente (migração v50); coleta só CE | `electron/main/db/schema.ts`, `src/components/clients/client-form.tsx` |
| Fila do portal CE | Implementada | `dfe_portal_jobs`, `dfe-portal-worker.ts` |
| Download mTLS por chave | Implementado, não calibrado na página real | `nfe-portal-ce-client.ts`, `dfe-portal-download.ts` |
| Ingestão XML | Implementada com XMLDSig obrigatório | `dfe-saida-ingest.ts` |

## 3. Fluxo alvo

```text
worker SIGA (tick, background)
  → fila durável de exportação (empresa × CNPJ × modelo × período)
  → lease por certificado + lease por empresa
  → sessão Electron invisível builtin-siga-sefaz-ce
  → /ui/selecao-contribuinte → CNPJ exato da empresa
  → Informações Fiscais > NF-e/NFC-e > Emissor → modelo 55/65 → período → Baixar Tabela
  → polling da tela Downloads → download XLSX capturado em pasta privada
  → parseSigaXlsx fail-closed (DV mod-11, modelo, competência, emitente ∈ empresa)
  → enqueue idempotente em dfe_portal_jobs + documentos COLETANDO/DENEGADO/CANCELADO
  → portal worker (mTLS por certificado) baixa o XML por chave
  → ingestEmittedBatch (XMLDSig) → documento COMPLETO
  → conciliação: oráculo Indicadores × chaves × jobs × documentos → cobertura
```

## 4. Sessão SIGA invisível

- A sessão é um `BrowserWindow` real com `show:false` e `background:true`; não existe
  modo offscreen no repositório. A view do portal nasce 0×0 em sessão por certificado e
  nunca é revelada enquanto o fluxo roda em background (`electron/main/sessions/manager.ts`).
- A receita `builtin-siga-sefaz-ce` (`shared/builtins.ts`) clica uma única vez em
  `#social-certificado-digital` no SSO e termina em `/ui/selecao-contribuinte`.
- O único caminho sancionado para executar código na página é
  `SessionManager.executeInSession(id, script)`, que usa `executeJavaScript` no
  webContents da view com timeout duro. Não há IPC genérico para o renderer.
- `fetch` intra-página herda cookies e a sessão mTLS. Para XLSX binário, a página deve
  converter o corpo para base64 antes de retornar.
- A partição é `persist:client:<clientId>:cert:<certificateId>`: cookies sobrevivem ao
  fechamento da janela e ao reinício do app.
- Riscos medidos: o timer de boot (60 s, teto 180 s) pode derrubar a sessão para
  `manual` antes do pós-login SIGA (até 120 s); o reuso de sessão não distingue
  background (o worker DT-e contorna com `forceNew:true`); cada sessão oculta conta no
  `sessionLimit`.

## 5. Seleção de contribuinte e coleta XLSX

- A coleta só roda para empresa PJ ativa com `uf = CE`. Outra UF (ou UF ausente) não
  consulta o SIGA: o portal estadual de saída é o da UF do endereço da empresa.
- O modal "Buscar novas notas" separa as escolhas por direção: Entrada (NF-e/CT-e pela
  distribuição DF-e), NFS-e no meio e Saída (NF-e 55/NFC-e 65 pelo SIGA). Marcar tudo
  executa todos os fluxos; cada passo só roda o que foi marcado. A Saída fica
  desabilitada para empresa com UF≠CE e dispara `dfe:saidas:sigaRunNow`, que repassa
  empresa, modelos e período ao tick e devolve as contagens por empresa para o dock.
- A seleção é por CNPJ exato do conjunto de posse da empresa (`companySaidaCnpjSet`),
  nunca por razão social, índice ou primeiro item da lista.
- A URL resultante deve ser `/ui/contribuinte/<cnpj>/...`. Se o CNPJ não for oferecido,
  a empresa falha fechada (`contribuinte-nao-oferecido`), sem tentar outro.
- Modelos em prioridade: NF-e (55) antes de NFC-e (65).
- A fonte recebe `{companyId, cnpj, modelo, periodoIni, periodoFim}` e devolve
  `{bytes, nomeArquivo}[]`. O tick automático hoje não passa período; o ano de
  referência cai no ano corrente.
- O parser rejeita chave numérica, tamanho ≠ 44, DV inválido, modelo não aceito,
  competência inválida, fora do período e emitente divergente. O XLSX bruto nunca é
  persistido: só hash e contagens.

## 6. Pipeline de chaves até o documento

- Chaves autorizadas e canceladas entram em `dfe_portal_jobs` (origem `siga-xlsx`,
  `sourceRef` com sha256 curto). Chaves denegadas não são enfileiradas.
- O worker do portal drena a fila com lease por empresa, backoff 1h→72h, máximo de 5
  tentativas e captcha nunca resolvido (6 h de espera).
- Cada chave é baixada no portal CE por mTLS com o certificado do cofre ou do store
  Windows. O emitente da chave precisa pertencer à empresa.
- O XML passa por XMLDSig obrigatório na ingestão e vira documento `COMPLETO` ou
  `CANCELADO`. `CANCELADO` e `DENEGADO` são terminais e nunca regridem.
- O documento `COLETANDO` é criado pelo tick SIGA e evolui quando o XML chega.

## 7. Concorrência e leases

- A sessão é por (cliente, certificado), não por empresa. A empresa é processada
  serialmente dentro da sessão.
- O lease atual é em memória por `companyId`. O desenho exige lease por certificado,
  adquirido por todas as lanes (SIGA, portal, captura de download, assinatura), com TTL,
  renovação e ordem fixa cert→empresa para evitar deadlock.
- Semáforo global: uma sessão SIGA por padrão, reservando vagas para sessões humanas.
- Justiça entre empresas por rodízio de uma ação por empresa.
- Retomada após crash: `recoverStale` dos jobs no início do tick, como na fila do portal.

## 8. Idempotência e reconciliação

- Unicidade por (empresa, chave) em `dfe_portal_jobs` e em `dfe_documents`.
- O oráculo Indicadores (quantidades por competência × tipo × situação) é conciliado
  com as chaves extraídas, os jobs e os documentos. Divergência gera cobertura
  `divergente` e nova exportação limitada, nunca "0 notas" silencioso.
- Recomenda-se cobertura própria do SIGA para não disputar linhas com o caminho
  DT-e/SIGET.
- Só declarar 100% quando extraído = esperado e todos os jobs não-terminais tiverem
  documento final ou justificativa terminal.

## 9. Segurança e auditoria

Já cumprido no código:

- cofre cifra PFX e senha com AES-256-GCM e AAD por certificado;
- candidatos a certificado são filtrados por vínculo explícito ou CNPJ exato;
- ingestão valida emitente, chave e XMLDSig da NF-e;
- DOCTYPE/ENTITY recusados no XML e teto de inflate no ZIP;
- parser XLSX fail-closed;
- fila idempotente com lease CAS e recuperação de crash;
- cookie jar escopado por host;
- partição por cliente+certificado e seleção mTLS por allowlist.

Gaps MUST antes de ligar a fonte real:

1. Situação do XLSX não pode gravar status terminal sobre documento existente.
2. Eventos XML precisam passar por XMLDSig.
3. XLSX precisa recusar DOCTYPE/ENTITY, ter limites próprios e tratar entrada
   descartada no unzip como erro fatal (evita "0 chaves" silencioso).
4. `createMtlsFetch` precisa de allowlist de hosts para não apresentar o certificado a
   qualquer host HTTPS.
5. Auditoria DF-e precisa da cadeia append-only com autoria (hoje usa o caminho legado
   sem cadeia).
6. Lease por certificado durável, compartilhado entre lanes.
7. `dfe_portal_jobs` precisa de `certificate_id`/thumbprint, CNPJ efetivo e solicitante.
8. Captura de download com teto de tamanho antes de `readFile`.
9. Autorização deve checar cliente existente, não arquivado e certificado vinculado em
   todos os canais.

Critérios de aceite de segurança propostos: XLSX zip bomb, XLSX truncado, DOCTYPE,
chave de terceiro sem rede, replay de "Cancelada" sobre documento completo, evento
forjado, lease entre lanes, atribuição na cadeia de auditoria, redaction, allowlist
mTLS, cofre bloqueado, breaker de rate limit, download gigante e imutabilidade.

## 10. Observabilidade silenciosa

- Log estruturado com empresa, modelo, competência, estágio e contagens; chave sempre
  mascarada; nunca cookie, token, PFX ou senha.
- Auditoria append-only: tick, exportação solicitada, XLSX baixado (sha256, bytes,
  layout, contagens), rejeições, contribuinte selecionado, sessão encerrada.
- `dfe_saida_runs` (ação `siga`) registra ok/erro/manual/ocupado/skipped com motivo.
- Painel de diagnóstico interno na tela DF-e: estágio, último erro, próximo retry,
  tentativas. Sem toast de sucesso.
- Falha por empresa não pode ficar só em `console.warn`; precisa de registro durável e
  auditado.

## 11. Contratos do SIGA mapeados

Descobertos em 17/12/2026 lendo o JS público da SPA (`main-QYO5RRLQ.js`) e o
`assets/app.config.json` de produção. A base da API é `https://siga.sefaz.ce.gov.br`
(mesma origem da SPA).

| Passo | Contrato |
| --- | --- |
| Seleção de contribuinte | SPA em `/ui/selecao-contribuinte` → `/ui/contribuinte/:cnpj/...`; API `GET /api/v1/unidades-resumo-malha` e `GET /api/v1/unidades/{id}` |
| Resumo por mês (Indicadores) | `GET /api/v1/unidades/{cnpj}/documentos-fiscais/nf-e/resumos/eventos?dat-referencia=AAAA-MM&tipo-operacao=EMITENTE` |
| Solicitar XLSX (Baixar Tabela) | `POST /api/v1/unidades/{cnpj}/documentos-fiscais/nf-e/resumos/eventos/download?formato-arquivo=XLSX&dat-referencia=AAAA-MM&tipo-operacao=EMITENTE` com body `{descricao}` |
| Detalhamento por documento | `GET /api/v1/unidades/{cnpj}/documentos-fiscais/nf-e/itens?size=&page=&dat-referencia=&tipo-operacao=EMITENTE` |
| Fila de downloads | `GET /api/v1/solicitacoes?sort=criacao,desc` |
| Baixar o arquivo | `GET /api/v1/solicitacoes/{id}/download` (blob) |

Parâmetros nomeados: `formato-arquivo`, `dat-referencia`, `tipo-operacao`
(`EMITENTE` = SAIDA, `DESTINATARIO` = ENTRADA), `papel-operacao`,
`resultado-processamento`, `grupo-cfop`.

### Layout real do XLSX de detalhamento (amostras de 17/12/2026)

As duas amostras reais da RR FRIOS (NF-e e NFC-e, Emissor, Dezembro de 2026) têm uma
única aba `Detalhamento` e usam `sharedStrings`:

- NF-e: A–H = CNPJ/CPF destinatário, Razão social destinatário, UF, Número da nota,
  Data de emissão, Indicadores selecionados, Valor R$, Chave NF-e.
- NFC-e: A–G = Chave de acesso, CNPJ/CPF destinatário, Número do documento fiscal,
  Data de emissão, Base de cálculo do ICMS R$, Valor do ICMS R$, Valor R$.

Não há coluna de situação: na visão Emissor as notas são autorizadas por construção e
o parser as classifica como `desconhecida`. O `parseSigaXlsx` do repo aceitou as duas
amostras por inteiro: 94 chaves na NF-e e 308 na NFC-e, sem rejeições, com DV válido.

O fluxo do operador que gerou os arquivos: login com certificado → escolher
contribuinte → Informações Fiscais → modelo → mês → Baixar Tabela → aba Downloads →
baixar a solicitação (status Concluído, expiração em 2 dias).

O probe somente-leitura `scripts/spike/siga-xlsx-probe.ts` continua sendo a ferramenta
de sondagem para novos detalhes do portal.

## 12. Decisões pendentes do dono

1. Certificado compartilhado entre matriz/filial/contador: quantas sessões e como
   serializar.
2. Uso de procuração no SIGA: qual a base jurídica.
3. Termos de uso e anti-bot do SIGA: o que fazer quando exigir humano.
4. Janela de coleta (mês corrente + 2) ou backfill completo.
5. Número de sessões SIGA simultâneas.
6. Persistir o XLSX bruto como evidência ou manter só hash.
7. Autoridade da situação do SIGA para mudar status sem XML assinado.
8. Retenção e expurgo (LGPD) do XML, runs e auditoria.
9. Notas canceladas: basta o status ou precisa do XML do evento.
10. Frequência do tick (6 h) e retries curtos.

## 13. Plano de implementação

1. Correções estruturais baratas: status do XLSX, XMLDSig de evento, hardening do XLSX,
   teto de download, allowlist mTLS.
2. Contrato da fonte SIGA: CNPJ da sessão verificado, janela de período obrigatória,
   retorno com CNPJ da sessão e data, sem persistir XLSX.
3. Lease por certificado durável e rate limiter compartilhado.
4. Auditoria encadeada do DF-e e campos de proveniência nos jobs.
5. Calibração na empresa-teste: login invisível → seleção de contribuinte →
   exportação → download → layout real do XLSX.
6. Ligar a fonte no worker, com testes de segurança e de reconciliação.

## 14. Referências

- [Módulo DF-e](../knowledge/modulo-dfe.md)
- [Portal SIGA CE e NF-e por chave](../knowledge/portal-siga-ce-nfe-chaves.md)
- [Calibração da fonte SIGA (gaps)](../knowledge/siga-calib-gaps.md)
- [Segurança e Cofre](../knowledge/seguranca-e-cofre.md)
- `electron/main/dfe/dfe-siga-coleta.ts`
- `electron/main/dfe/dfe-siga-automatica.ts`
- `electron/main/sessions/manager.ts`
- `shared/builtins.ts`
