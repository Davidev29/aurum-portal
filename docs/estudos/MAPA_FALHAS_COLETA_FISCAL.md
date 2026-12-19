# Mapa de falhas da coleta fiscal (saída SIGA e NFS-e)

> **Documento histórico.** Registra o diagnóstico de 17/12/2026 a partir de logs, banco de
> desenvolvimento, código e mapeamento multiagente. Não descreve necessariamente o
> comportamento atual; consulte [Módulo DF-e](../../knowledge/modulo-dfe.md),
> [Módulo NFS-e](../../knowledge/nfse.md) e
> [Calibração da fonte SIGA](../../knowledge/siga-calib-gaps.md) para o presente.

Consolida, em um só lugar, onde a coleta de notas de saída (SIGA/SEFAZ-CE) e a coleta
NFS-e (ADN Contribuintes) podem falhar, o que já está corrigido e o que ainda depende de
execução real para ser confirmado.

---

## 1. Como o mapa foi levantado

- **Logs reais de dev** (`%LOCALAPPDATA%\aurumbit-portal-dev\logs\aurumbit-portal.log`),
  das execuções de 17/12/2026 entre 19:04 e 20:04.
- **Banco de dev** (`aurumbit-portal.db`): `nfse_nsu_control`, `dfe_portal_jobs`,
  `dfe_chave_jobs`, `dfe_documents`, `sessions` e `audit_events`.
- **Código** dos dois fluxos, do worker de sessões e da fila do portal.
- **Contratos públicos** da SPA do SIGA (`main-QYO5RRLQ.js`) para confirmar endpoints e
  parâmetros.
- Mapeamento por subagentes nas áreas: SIGA, NFS-e, segurança e QA.

## 2. Evidência das falhas encontradas

| Fluxo | Sintoma observado | Causa raiz | Estado |
| --- | --- | --- | --- |
| SIGA | `HTTP 404 {"detail":"No static resource v1/unidades/54.509.552/0001-59/..."}` | CNPJ formatado com barra no path da API | Corrigido (só dígitos) — confirmado ao vivo: o 404 sumiu |
| SIGA | `HTTP 401` na exportação e na fila de downloads | `fetch` intra-página sem o Bearer que a SPA usa | Captura no main implementada; o 401 caiu na execução seguinte |
| SIGA | `HTTP 400 {"detail":"Failed to convert 'tipo-operacao' with value: 'EMITENTE'"}` | A API usa `SAIDA`/`ENTRADA`; `EMITENTE`/`EMISSOR` são rótulos de UI | Corrigido (`tipo-operacao=SAIDA`) |
| SIGA | `HTTP 401` na primeira empresa da rodada, na fila de downloads | Token ainda não observado no instante da chamada | Corrigido: navega à página de Downloads (gatilho da SPA), espera o Bearer e re-semeia em 401 |
| SIGA | `session.recipe_failed` em `/ui/#state=...` | Aviso modal (OK) antes da seleção do contribuinte | Corrigido (dispensa automática) |
| SIGA | Zero notas com sessão autenticada | Lista de solicitações falha virava snapshot vazio; erro por empresa só em `console.warn` | Corrigido (erro nomeado + resumo/auditoria) |
| NFS-e | `Busca de tomadas recusada: HTTP 404` (RR Frios, NSU 201) | ADN responde 404 com `LoteDFe` vazio | Corrigido — confirmado ao vivo: cursor limpo em 20:24 |
| Fila do portal | Job em `erro`/`captcha` nunca voltava | `listDue` só aceitava `pendente` | Corrigido (retry vencido volta) |
| Sessões | Cartão de automação visível em Sessões e toast de erro | `list()` sem filtro e `onSessionError` sem guarda | Corrigido (`listVisible` + supressão) |

## 3. Mapa por estágio

### 3.1 Saída pelo SIGA (NF-e/NFC-e)

| Estágio | O que pode falhar | Estado |
| --- | --- | --- |
| Disparo | Worker automático silencioso; resultado descartado | Corrigido (resumo no log) |
| Elegibilidade | UF≠CE, sem e-CNPJ, sem âncora: empresa some sem motivo | Aberto (motivo não exposto) |
| Sessão | Limite de sessões, serviço, cliente, carga do portal | Tratado |
| Autenticação | Modal OK, captcha/2FA, timeout de boot 60 s, SSO mudou | Parcial (modal corrigido) |
| Bearer | Token nunca capturado, expirado ou de outra audiência | Parcial (escopo corrigido; expiração aberta) |
| Seleção | Contribuinte não oferecido; rota em formato diferente | Parcial (aceita formatado/dígitos) |
| API | CNPJ no path, endpoint, parâmetros, 401/403/429/5xx | Parcial (path e auth corrigidos) |
| Lista | Shape JSON, corte de 50 itens, falha de lista | Corrigido (shape tolerante; falha não vira vazio) |
| Download | Solicitação presa, download vazio, status desconhecido, expiração | Corrigido (só baixa pronto; timeout) |
| Fallback | `itens` parcial silencioso, heurística da maior lista | Parcial (parcial vira aviso) |
| Parser | XLSX agregado, coluna ausente, chave numérica, DV, emitente, período | Tratado |
| Enfileiramento | Um modelo falha e deixa job órfão sem documento | Aberto |
| Fila | Job em erro/captcha sem retry; `attempts` acima do teto | Corrigido parcial (retry; teto no claim ainda aberto) |
| Portal CE | mTLS, captcha, 429, ViewState, XML errado | Parcial (sem circuit breaker) |
| Protocolo NF-e | SVRS sem captcha; devolve só protocolo/eventos, não o XML completo | Implementado (`nfe-consulta-protocolo-client.ts`): status, cancelamento e ingestão de `nfeProc` se vier |
| Ingestão | XMLDSig, emitente, duplicata, evento | Tratado |
| Acervo | Documento `COLETANDO` eterno; job sem reabertura | Aberto |

#### Camada adaptativa do SIGA (SigaDriver)

`electron/main/dfe/siga-driver.ts` conduz a sessão em ciclo fechado:

- **Perceber**: fase pela URL (SSO, broker, callback com `code` ou `#state`, seleção,
  contribuinte, downloads), bloqueios tipados (diálogo, termo, captcha, sessão
  expirada), contribuintes, competências e menus.
- **Decidir**: política pura e conservadora. Só clica em diálogo; só rótulos
  `OK`/`Entendi`/`Ciência`/`Fechar`/`Continuar`; diálogo perigoso só aceita botão
  neutro; nunca aceita termo, resolve captcha ou paga DAE.
- **Agir**: uma ação por ciclo, clique agendado quando pode navegar, contribuinte por
  igualdade exata de CNPJ e hit-test antes do clique.
- **Verificar**: re-percebe após cada ação; desiste com traço de diagnóstico.

A fonte ainda reabre a sessão uma vez quando o erro é transitório (autenticação, fila
ou timeout), sempre fechando o que abriu.

#### Fila durável por competência

`dfe_siga_competencias` (migração v52) guarda uma linha por empresa+modelo+mês, com
índice único, status, tentativas, retry, contagens e lock. O planejador expande o
período AAAA-MM mês a mês (teto de 240, nunca o futuro). O runner processa por
empresa com **uma sessão SIGA**, grava o status de cada mês, marca o mês corrente
como `parcial` (reconsulta no dia seguinte) e aplica backoff por mês. O worker
automático planeja o mês corrente e drena a fila; o IPC manual segue síncrono. O
lease da empresa é compartilhado com o worker do portal e renovado a cada mês.

O período da UI aceita ISO e `DD.MM.AAAA`/`DD/MM/AAAA`, ordena intervalo invertido e
rejeita mês inválido em vez de cair no mês corrente em silêncio.

#### Fonte de chaves do SIGA

A listagem por documento (`GET /api/v1/unidades/{cnpj}/documentos-fiscais/{modelo}`,
página 1-based, `sort=datEmissao,desc`) é a fonte primária: é o mesmo JSON que alimenta a
tabela da SPA (`chaveAcesso`, `numDocumentoFiscal`, `datEmissao`, `vlrDocumento`,
`vlrIcms`, `contribuinteEnvolvido.{cpfCnpj,nome}`). A camada tenta tamanhos de página
100 → 50 → 10 e página base 1 → 0 até uma variante responder. A exportação XLSX
assíncrona (`POST .../download` + fila `/api/v1/solicitacoes`) fica como fallback. O path
da API usa o CNPJ em 14 dígitos e `tipo-operacao=SAIDA`.

### 3.2 NFS-e (ADN Contribuintes)

| Estágio | O que pode falhar | Estado |
| --- | --- | --- |
| Flags | Módulo/passo/transporte desligados; produção sem flag | Tratado (mensagem clara) |
| Certificado | Sem PFX, expirado, cofre bloqueado, PFX inválido | Parcial (simulado silencioso em homologação) |
| Transporte mTLS | CA, timeout, DNS, PDF binário como string | Parcial (PDF corrompido possível) |
| ADN | 404 sem/vazio `LoteDFe`, 401/403/429/5xx | Corrigido o 404; demais com backoff |
| Corpo | 200 não-JSON tratado como sucesso | Aberto |
| Lote | Sem XML, DPS/resumo, chave ilegível, evento divergente | Parcial (contadores no `raw`) |
| Eventos | Evento sem nota-pai; falha de arquivamento aborta a página | Parcial |
| Cursor | Regressão, corrompido, duas linhas por ambiente | Tratado |
| Backoff | Manual não aplica backoff; 1ª coleta sem cursor não grava erro | Aberto |
| Acervo | `filesRoot` ausente: nota no banco sem par no disco | Aberto |
| PDF | Oficial desativado, renderer fail-closed | Tratado (fallback auxiliar) |
| UI | Rodadas limitadas; passo "ok" com empresas em erro; período não vai ao ADN | Aberto |

## 4. O que ainda precisa de execução real

Prioridade alta:

1. Confirmar a coleta de chaves pelo SIGA no fluxo diário (XLSX/JSON) e a
   renovação automática da sessão quando o SSO expira: o driver reconduz pelo
   botão de certificado, mas falta prova de ponta a ponta. O SIGA é fonte
   apenas de chaves; o XML de saída sai do Portal SVRS por certificado.
2. Rodar uma empresa real com a verificação de status (consSitNFe) e conferir
   `dfe_status_checks` + eventos de cancelamento absorvidos.
3. Comparar as chaves coletadas com o oráculo de Indicadores.
4. Propagar contadores ignorados do ADN (`ignoradosSemChave`, eventos divergentes).
5. Corrigir o transporte para não devolver PDF binário como string UTF-8.

Prioridade média:

7. Reabrir jobs após o teto de tentativas ou documentar que são terminais.
8. Expor o motivo de empresas não elegíveis no resumo do tick.
9. Aplicar backoff também na coleta manual e registrar a 1ª recusa sem cursor.

## 5. Segurança e privacidade

Corrigido nesta rodada: `background`/`injectScripts` fora do contrato do renderer;
filtro de sessão revelada na lista; supressão de notificações e downloads de worker;
decisão de popup pelo dono da sessão; hook do Bearer restrito à origem e `/api/v1`;
mascaramento de tokens/cookies no corpo de erro; auditoria com `background` e
`injectedScripts`; fechamento apenas de sessão própria.

Aberto: retenção da partição persistente (cookies fora do cofre) exige decisão de
privacidade/jurídico; limpeza do token e rearma do hook em navegação; script `evaluate`
vindo de receita salva pelo renderer é um caminho pré-existente por desenho do gravador.

## 6. Funcionalidades conhecidas e desconhecidas

Estado medido no dev em 17/12/2026:

- **Coleta de chaves pelo SIGA: funcional.** RR Frios somou 402 chaves (94 NF-e +
  308 NFC-e), outra empresa 443 NFC-e e outra 88 NF-e. Desde 18/12/2026 as chaves
  entram em `dfe_chave_jobs` (DF-e por chave), não mais direto na fila do portal
  com captcha; o worker fiscal drena as duas filas em série.
- **XML por chave (DF-e):** a distribuição entrega o XML completo ao
  destinatário/transportador/terceiro `autXML` (após manifestação, para NF-e), mas
  **nunca ao emitente**: `consChNFe` de nota própria é 641 por contrato
  (NT 2014.002, H172), e chave de NFC-e é recusada com 618. O código agora:
  classifica antes de gastar cota (emitente = CNPJ consultado → 641 conhecido),
  trata `resNFe` como "aguardando manifestação" (nunca promove a completo),
  absorve eventos de cancelamento, respeita o orçamento de 18 consultas/h por
  CNPJ e nunca deixa 656 virar terminal.
- **SIGA é fonte de chaves, não de XML (decisão do dono, 18/dez/2026):** o
  bundle da SPA expõe exportações assíncronas
  (`documentos-fiscais/{modelo}/download?formato-arquivo=...` e
  `solicitacoes/{id}/download`), mas o fluxo automático pede apenas a planilha/
  listagem de chaves. O XML de saída sai do Portal SVRS por certificado.
- **XML de nota própria pelo Portal SVRS: funcional e validado.** Com o A1, o
  portal `dfe-portal.svrs.rs.gov.br/NFESSL/DownloadXMLDFe` (e `/NFCESSL/...` para
  NFC-e) entrega o XML completo da nota emitida pela própria empresa, sem
  captcha. Cliente `svrs-download-xml-client.ts`: lê o formulário, posta a chave
  e extrai o `nfeProc` do `stringJson`; certificado sem relação com a nota é
  recusado. Integrado à recuperação por chave e à fila do portal antes do
  captcha.
- **Status das notas:** verificação autônoma via `NFeConsultaProtocolo4` por
  documento arquivado (tabela `dfe_status_checks`, v53): terminal cancelada/
  denegada nunca regride, autorizada é rechecada diariamente, 656 compartilha o
  breaker por CNPJ, e eventos devolvidos são absorvidos na trilha.
- **Portal NF-e-CE (captcha):** continua como último recurso para notas cujo XML
  não sai por nenhuma via automática; captcha nunca é resolvido automaticamente.
- **NFS-e:** o 404 do ADN virou fim de lote e o cursor da RR Frios ficou sem erro.

Liberadas com as correções: identidade mTLS no SIGA, autorização Bearer repetida da SPA,
dispensa do aviso modal, coleta anualizada (`dat-referencia` obrigatório), fallback JSON
por documento, fim de lote do ADN sem falso erro, retry dos jobs do portal e
invisibilidade total dos workers.

Bloqueadas por calibração viva: layout real do XLSX/JSON de detalhamento do SIGA;
download por chave no portal CE (mTLS real); DANFSe oficial do ADN (desativado em
10/08/2026, usa renderer local).

Desconhecidas até nova execução: shape exato de `/api/v1/solicitacoes`; regras de
rate-limit do SIGA; comportamento do ADN para NSU acima do último; se o XLSX de saída
inclui notas canceladas; reação do portal a sessões concorrentes.

## 7. Ordem recomendada

1. Repetir a busca da RR Frios e ler `dfe.siga_automatica.tick`/`dfe.siga_coleta_manual`
   na auditoria (o CNPJ e o Bearer agora estão certos).
2. Repetir a coleta NFS-e e conferir `nfse_nsu_control`: o 404 deve limpar `last_error`.
3. Se o SIGA responder com outro erro, ele agora vem com status e corpo mascarado na
   mensagem da empresa.
4. Atacar a lista de prioridade alta da seção 4.

---

## 8. Referências

- [Módulo DF-e](../../knowledge/modulo-dfe.md)
- [Módulo NFS-e](../../knowledge/nfse.md)
- [Calibração da fonte SIGA](../../knowledge/siga-calib-gaps.md)
- [Fluxo SIGA de saída multiempresa](FLUXO_SIGA_SAIDA_MULTIEMPRESA.md)
- [Padrão NFS-e atual](../NFSE_PADRAO_ATUAL.md)
