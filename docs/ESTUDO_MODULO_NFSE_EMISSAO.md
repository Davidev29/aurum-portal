# Estudo multiagente e plano â€” MÃ³dulo de EmissÃ£o de NFS-e (SNNFS-e)

**Data:** 02/dez/2026
**Objeto:** viabilidade, arquitetura e plano de implementaÃ§Ã£o de um mÃ³dulo de emissÃ£o de
Notas Fiscais de ServiÃ§o eletrÃ´nicas (NFS-e) na suÃ­te contÃ¡bil AurumBit,
integrado ao Sistema Nacional da NFS-e (SNNFS-e) via API do Emissor PÃºblico.
**Documento de partida:** [Manual do Contribuinte â€” Emissor PÃºblico API SNNFSe v1.0
(17/03/2025)](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/manual-contribuintes-emissor-publico-api-snnfse-v1.0-20250317.pdf).
**MÃ©todo:** seis avaliaÃ§Ãµes especializadas independentes (certificados/portais
governamentais, arquitetura/concorrÃªncia, seguranÃ§a/auditoria, UX de terminal
controlado, QA/compliance e pesquisa normativa) + leitura direta do manual, dos
anexos de leiaute/regras de negÃ³cio, dos esquemas XSD e do Guia do Emissor Web
v1.3. Nenhuma linha de cÃ³digo de produÃ§Ã£o foi alterada neste estudo.

> **ConvenÃ§Ã£o:** **[O]** fato verificado em documento/cÃ³digo Â· **[H]** hipÃ³tese Â·
> **[I]** inferÃªncia dos avaliadores. Onde a evidÃªncia nÃ£o existe, isso Ã© dito
> explicitamente. Itens marcados âš  dependem de confirmaÃ§Ã£o jurÃ­dica/AC.

---

## 1. Veredito executivo

| DimensÃ£o | Veredito | Nota | Veredito do especialista |
| --- | --- | --- | --- |
| DocumentaÃ§Ã£o/norma | **NEEDS UPDATE** | â€” | o link v1.0 (2025) estÃ¡ superado por v1.01/v1.2/v1.3 |
| Certificados e autorizaÃ§Ã£o gov | **CONCERNS** | 7,0 | mTLS + XMLDSig confirmados; procuraÃ§Ã£o NFS-e Ã© o ponto crÃ­tico |
| Arquitetura e concorrÃªncia | **CONCERNS** | 7,0 | desenho sÃ³lido; depende de fila, lease e idempotÃªncia reais |
| SeguranÃ§a e auditoria | **NO-GO** (piloto) | 6,0 | trilha atual detecta, nÃ£o impede; faltam campos de autoria/mandato |
| UX de terminal controlado | **CONCERNS** | 7,0 | fluxo bem definido; depende de revogaÃ§Ã£o em tempo real |
| QA e compliance | **NO-GO** | 5,5 | nenhum caso de teste executado; tudo PENDENTE |

**RecomendaÃ§Ã£o consolidada: GO CONDICIONAL para spike e homologaÃ§Ã£o em ProduÃ§Ã£o
Restrita; NO-GO para emissÃ£o em produÃ§Ã£o atÃ© os bloqueantes P0 serem fechados e
evidenciados.**

A emissÃ£o de NFS-e Ã© uma evoluÃ§Ã£o natural da suÃ­te, e o repositÃ³rio jÃ¡ tem
quase toda a infraestrutura necessÃ¡ria: cofre AES-256-GCM/DPAPI, certificados
A1 vinculados a clientes, isolamento por cliente/certificado, auditoria com
hash chain, pastas canÃ´nicas por cliente e fila persistente com lease
(`document_jobs`, ADR 0009). O que falta Ã© o **domÃ­nio fiscal** (DPS, sÃ©rie,
competÃªncia, substituiÃ§Ã£o, eventos) e a **fronteira com a API oficial**, alÃ©m
de reforÃ§o de autoria/mandato na trilha.

### 1.1 Seis correÃ§Ãµes de premissa antes de qualquer cÃ³digo

1. **[O] O manual linkado nÃ£o Ã© a norma atual â€” e o prÃ³prio v1.01 jÃ¡ foi
   revisado.** O PDF tem apenas 6 pÃ¡ginas e remete os leiautes/regras aos
   anexos. A baseline **v1.01 + guia v1.3** Ã© apenas o ponto de partida: hÃ¡
   **CNPJ alfanumÃ©rico** em produÃ§Ã£o desde **10/08/2026** (restrita desde
   27/07), **NT 009 v1.01** com Releases 1 e 2 em produÃ§Ã£o em **07/12/2026**
   (restrita desde 20/10 e 24/11), Release 3 tambÃ©m em 07/12 e Release 4 em
   24/12, e **NT 010 (NFS-e Via)** em produÃ§Ã£o desde **19/10/2026**. A data
   inicial de 01/12/2026 foi **atualizada pelo cronograma oficial publicado
   em 27/11/2026** (ver nota de rodapÃ© em Â§3.4). A matriz de versÃµes e
   gatilhos de upgrade (P0-1a) Ã© parte obrigatÃ³ria do desenho, nÃ£o um "todo"
   posterior.
2. **[O] NÃ£o existe OAuth 2.0, access token ou escopo na API oficial.** A
   autenticaÃ§Ã£o Ã© **mTLS com certificado ICP-Brasil** + **assinatura digital
   XMLDSig** da DPS/do evento. CredenciaisBearer/API-key pertencem a camadas de
   integradores comerciais, nÃ£o ao gov.br.
3. **[O] O padrÃ£o nacional usa DPS, nÃ£o RPS.** A sÃ©rie da DPS para aplicativo
   prÃ³prio vai de `00001` a `49999`; `50000â€“69999` = emissor mÃ³vel, `70000â€“
   79999` = Emissor Web, `80000â€“89999` = transcriÃ§Ã£o manual (Anexo I).
4. **[O] Neste sistema, "cliente" = prestador de serviÃ§o.** O tomador Ã©
   cliente *do cliente* e deve ser entidade filha (`client_id`, documento),
   nÃ£o um duplicado global.
5. **[O] Desde 01/11/2026 hÃ¡ procuraÃ§Ã£o eletrÃ´nica especÃ­fica de NFS-e** no
   Portal de ServiÃ§os da RFB, que cobre emissÃ£o/distribuiÃ§Ã£o por API,
   cancelamento e substituiÃ§Ã£o; alternÃ¢ncia tambÃ©m vale para responsÃ¡vel legal
   e CNPJs de mesma raiz (8 primeiros dÃ­gitos). Sem mandato vigente, emissÃ£o
   com certificado de terceiro Ã© recusada (erro `E0718`). âš  O enquadramento do
   modelo "escritÃ³rio emite em nome de vÃ¡rios clientes" como *acesso
   intermediado* (IN RFB 2.320/2026) exige parecer jurÃ­dico.
6. **[O] CompetÃªncia (`dCompet`) governa regras e pastas; `dhEmi` Ã© campo
   obrigatÃ³rio da DPS, mas nÃ£o define a competÃªncia.** A pasta usa o ano e a
   competÃªncia **da nota**, nunca a data em que o operador clicou "emitir".
7. **[O] A data de corte do DANFSe foi prorrogada duas vezes.** NT 008 v1.00
   (05/05/2026) previa 01/07; v1.01 (30/06) passou para 15/07; v1.02
   (14/07, atualizada em 15/07) passou para **03/08/2026**; a API do DANFSe do
   ADN v1.0 foi desativada em **10/08/2026**. Registrar a cadeia normativa
   completa evita trocar uma data desatualizada por outra.

---

## 2. Base documental efetivamente lida

| Documento | O que foi extraÃ­do |
| --- | --- |
| [Manual do Contribuinte v1.0 (17/03/2025)](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/manual-contribuintes-emissor-publico-api-snnfse-v1.0-20250317.pdf) | 6 pÃ¡ginas: `POST /nfse`, `GET /nfse/{chave}`, `GET/HEAD /dps/{id}`, `POST /nfse/{chave}/eventos`, consultas de eventos, produÃ§Ã£o restrita |
| [DocumentaÃ§Ã£o Atual (ProduÃ§Ã£o)](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual) | Anexos I/II/III/IV/V, Anexo B (NBS), XSD v1.01, manuais v1.2/v1.3 |
| `ANEXO_I-SEFIN_ADN-DPS_NFSe-SNNFSe-v1.01` | Leiaute completo DPS/NFS-e (417 linhas) + 655 regras de negÃ³cio; faixas de sÃ©rie; regras de competÃªncia, duplicidade e substituiÃ§Ã£o |
| `ANEXO_II-SEFIN_ADN-PEDREGEVT_EVT-SNNFSe-v1.01` | 18 tipos de evento; `101101` cancelamento, `105102` cancelamento por substituiÃ§Ã£o |
| `NFSe-ESQUEMAS_XSD-v1.01` | `DPS_v1.01.xsd`, `NFSe_v1.01.xsd`, `tiposComplexos_v1.01.xsd`, `tiposEventos_v1.01.xsd`, `xmldsig-core-schema.xsd` |
| [Guia do Emissor Web v1.3 (31/10/2026)](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/guia-emissor-publico-nacional-web-snnfse-ern-v1.3-20261031.pdf) | Chave de acesso de 50 caracteres, nÃ­veis de acesso, GOV.BR prata/ouro, procuraÃ§Ã£o/representaÃ§Ã£o, aviso de atuaÃ§Ã£o em nome de terceiros |
| [APIs â€” ProduÃ§Ã£o Restrita e ProduÃ§Ã£o](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao) | URLs de homologaÃ§Ã£o e produÃ§Ã£o: `sefin.producaorestrita.nfse.gov.br` / `sefin.nfse.gov.br`, `adn.*`, `parametrizacao`, `danfse`, `cnc` |
| [Diretrizes Simples Nacional (29/10/2026)](https://www.gov.br/nfse/pt-br/noticias/nfs-e-informa-diretrizes-sobre-a-obrigatoriedade-da-emissao-da-nfs-e-nacional-para-optantes-do-simples-nacional) | ME/EPP devem emitir exclusivamente pelo Emissor Nacional para competÃªncia â‰¥ 01/11/2026 |
| [NT 008 / prorrogaÃ§Ãµes](https://www.gov.br/nfse/pt-br/noticias/danfse-novos-ajustes-de-leiaute-e-prorrogacao-do-prazo-para-adequacao) | Data de corte 01/07 â†’ 15/07 â†’ **03/08/2026**; API do ADN desativada em 10/08; geraÃ§Ã£o local conforme NT 008 v1.02 |
| [Cronograma oficial das Releases NT 009](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/atualizacoes-e-implantacoes/cronograma-das-releases-da-nota-tecnica-009) | Releases 1â€“3 em produÃ§Ã£o em **07/12/2026**, Release 4 em **24/12/2026**; mudanÃ§as na chave de acesso e grupo de representante no Release 3 |
| RepositÃ³rio MULTI-GOV | `README.md`, ADRs 0001â€“0010, `docs/ARQUITETURA_PASTAS_CLIENTES.md`, `docs/AVALIACAO_PROPOSTA_SISTEMA.md`, IPC Zod, `db/schema.ts`, `electron/main/files/` |

> **LimitaÃ§Ã£o:** o Swagger de homologaÃ§Ã£o respondeu `403` para consultas
> automatizadas nesta sessÃ£o (ele exige mTLS). Os campos do envelope abaixo
> foram obtidos do manual, do FAQ oficial e de um espelho do Swagger;
> **confirmar no Swagger oficial com o certificado de homologaÃ§Ã£o antes de
> codificar o adaptador**. AtenÃ§Ã£o a variaÃ§Ãµes de capitalizaÃ§Ã£o (`idDps` no
> sucesso / `idDPS` no erro; `codigo`/`Codigo`).

---

## 3. O que a API exige (fatos verificados)

### 3.1 Endpoints

| MÃ©todo | Endpoint | Finalidade | Uso no mÃ³dulo |
| --- | --- | --- | --- |
| `POST` | `/nfse` | Recepciona DPS e **gera a NFS-e de forma sÃ­ncrona**; se a DPS referenciar chave existente, gera evento de cancelamento por substituiÃ§Ã£o + nova nota | EmissÃ£o e reemissÃ£o |
| `GET` | `/nfse/{chaveAcesso}` | Consulta NFS-e por chave de 50 caracteres | Polling/conciliaÃ§Ã£o |
| `GET` / `HEAD` | `/dps/{id}` | Recupera a chave (`GET`, sÃ³ atores da DPS) ou apenas informa se a nota foi gerada (`HEAD`, qualquer certificado vÃ¡lido) | **IdempotÃªncia antes de retry** |
| `POST` | `/nfse/{chaveAcesso}/eventos` | Pedido de registro de evento (JSON + XML assinado) | Cancelamento, substituiÃ§Ã£o, manifestaÃ§Ãµes |
| `GET` | `/nfse/{chaveAcesso}/eventos[/{tipoEvento}/{numSeqEvento}]` | Consulta eventos | HistÃ³rico/auditoria |
| `GET` | `/parametros_municipais/...` (hoje em `/parametrizacao`) | ConvÃªnio, alÃ­quotas, regimes, retenÃ§Ãµes, benefÃ­cios | Onboarding e perfil de serviÃ§o |
| `GET` | `/DFe/{NSU}` (ADN) | DistribuiÃ§Ã£o de documentos por NSU | Fase 2 â€” conciliaÃ§Ã£o |
| `POST` | `/decisao-judicial/nfse` | EmissÃ£o por decisÃ£o administrativa/judicial | Fora do MVP |

**Envelope:** DPS/evento em XML assinado (XMLDSIG *enveloped*, tag com
atributo `ID`), compactado em **GZip** e representado em **Base64**, enviado em
mensagem **JSON** (`Content-Type: application/json`). Namespace alvo
`http://www.sped.fazenda.gov.br/nfse`; prefixos de namespace nÃ£o permitidos na
Ã¡rea de dados (`E1228`); UTF-8 obrigatÃ³rio (`E1229`); falha de XSD = `E1235`.

| OperaÃ§Ã£o | Campo de requisiÃ§Ã£o | Resposta | HTTP |
| --- | --- | --- | --- |
| `POST /nfse` | `dpsXmlGZipB64` | `idDps`, `chaveAcesso` (50), `nfseXmlGZipB64`, `tipoAmbiente`, `versaoAplicativo`, `dataHoraProcessamento`, `alertas` | `201` sucesso Â· `400` rejeiÃ§Ã£o Â· `403` certificado Â· `500` falha |
| `GET /nfse/{chave}` | â€” | `chaveAcesso`, `nfseXmlGZipB64` | `200`/`400`/`401`/`403`/`404` |
| `GET`/`HEAD /dps/{id}` | identificador da DPS | chave (`GET`) ou sÃ³ confirmaÃ§Ã£o (`HEAD`) | `200`/`400`/`404` |
| `POST .../eventos` | `pedidoRegistroEventoXmlGZipB64` | `eventoXmlGZipB64` | `201`/`400`/`401` |

**Transporte [I/mÃ©rcado]:** forÃ§ar **HTTP/1.1** (`ALPNProtocols:
['http/1.1']`), pois o SEFIN rejeita HTTP/2 com `HTTP_1_1_REQUIRED`; IPv4 e
timeouts explÃ­citos (~30 s conexÃ£o / 60 s requisiÃ§Ã£o) â€” validar na homologaÃ§Ã£o.
`tpAmb` deve casar com o host: trocar produÃ§Ã£o restrita/produÃ§Ã£o sem ajustar
`tpAmb` gera **`E0006`**.

### 3.2 AutenticaÃ§Ã£o e autorizaÃ§Ã£o â€” quatro portÃµes

1. **mTLS:** certificado ICP-Brasil v3, A1 ou A3 (ou PSC/HSM credenciado no
   ITI), com `OtherName` OID `2.16.76.1.3.3` (CNPJ/CPF), `KeyUsage` com
   autenticaÃ§Ã£o de cliente + assinatura digital + nÃ£o recusa,
   `BasicConstraints = false`, cadeia completa e URLs de LCR acessÃ­veis.
   Erros: `E1200` invÃ¡lido, `E1203` vencido, `E1205` cadeia, `E1206` LCR,
   `E1207` revogado, `E1208` raiz nÃ£o ICP-Brasil, `E1209` sem CNPJ/CPF.
2. **Assinatura do documento:** titular do certificado de assinatura = emitente
   da DPS, salvo procuraÃ§Ã£o/representaÃ§Ã£o vigente; sem isso, `E0718`.
3. **HabilitaÃ§Ã£o municipal:** convÃªnio ativo, `aderenteEmissorNacional = 1`,
   `cStatEmiss = 1` no CNC e Data de AutorizaÃ§Ã£o de Uso compatÃ­vel com a
   competÃªncia. Cliente cadastrado mas bloqueado pode logar e ainda assim nÃ£o
   emitir.
4. **Regras do leiaute/competÃªncia:** cÃ³digo de tributaÃ§Ã£o nacional, NBS quando
   exigido, grupos IBS/CBS nas datas aplicÃ¡veis, parÃ¢metros municipais.

> **De onde vem a confusÃ£o com OAuth [O]:** o item 16.6 do Manual Integrado
> descreve OAuth 2.0 para **autorizaÃ§Ã£o de usuÃ¡rio final** (ex.: conta
> Google/Facebook), nÃ£o `client_credentials` mÃ¡quina-a-mÃ¡quina. `client_credentials`
> + `Authorization: Bearer` aparece em **gateways de terceiros** (ACBr API,
> Notaas etc.), nunca na API governamental. O Swagger oficial nÃ£o declara
> `securityDefinitions` OAuth, nem endpoint de token.
>
> **Erros de assinatura/habilitaÃ§Ã£o a tratar no adaptador:** `E0717`
> "assinatura obrigatÃ³ria" (bloco `Signature` nÃ£o reconhecido â€” conferir escape
> do XML dentro do JSON), `E0718` (assinatura de terceiro sem procuraÃ§Ã£o),
> `E0039` (emissÃ£o dupla sistema prÃ³prio Ã— nacional na mesma competÃªncia, ou
> municÃ­pio nÃ£o parametrizado para emissores nacionais), `E0006`
> (`tpAmb` â‰  host).

**RepresentaÃ§Ã£o [O]:** Guia v1.3, itens 11.1â€“11.2 â€” o serviÃ§o especÃ­fico de
NFS-e no Portal de ServiÃ§os da RFB permite outorgar poderes a PF ou PJ; o
procurador pode usar emissÃ£o/distribuiÃ§Ã£o por API e acessar o Emissor Web em
nome do outorgante; responsÃ¡vel legal e CNPJs de mesma raiz tambÃ©m alternam
perfil. A API valida "certificado digital utilizado nas conexÃµes + assinaturas
dos emitentes". O XML **nÃ£o** registra que houve procuraÃ§Ã£o â€” a trilha interna
Ã© a Ãºnica evidÃªncia local do mandato.

### 3.3 DPS e regras crÃ­ticas (Anexo I v1.01)

| Campo | Regra que impacta o desenho |
| --- | --- |
| `infDPS/id` (45) | `DPS` + mun. emissor (7) + tipo inscriÃ§Ã£o (1) + inscriÃ§Ã£o federal (14) + sÃ©rie (5) + nDPS (15). DivergÃªncia = `E0004` |
| `tpAmb` | `1` produÃ§Ã£o, `2` homologaÃ§Ã£o â€” contadores independentes |
| `dhEmi` | ObrigatÃ³rio (1-1), UTC; gerado no ato da emissÃ£o |
| `serie` | `00001â€“49999` para aplicativo prÃ³prio; fora da faixa = `E0010` |
| `nDPS` | Sequencial crescente, 1 a 999999999999999 |
| `dCompet` | Data da competÃªncia/fato gerador; **â‰¤ `dhEmi`** (`E0015`), â‰¥ ativaÃ§Ã£o do convÃªnio (`E0016`), â‰¥ data de inscriÃ§Ã£o do CNPJ/CPF (`E0018`/`E0020`) |
| `tpEmit` | `1` prestador, `2` tomador, `3` intermediÃ¡rio â€” nesta versÃ£o, `2` e `3` sÃ£o rejeitados (`E9996`) |
| `subst.chSubstda` | Chave da NFS-e a substituir; prazo municipal = `E0050`; tomador e competÃªncia/valor podem ser imutÃ¡veis (`E0060`/`E0061`); confirmaÃ§Ã£o do tomador bloqueia (`E0070`) |
| `prest` / `toma` | CNPJ/CPF/NIF, endereÃ§o, IM, regime tributÃ¡rio (`opSimpNac`, `regApTribSN`, `regEspTrib`) |
| Duplicidade | SÃ©rie + nÃºmero + municÃ­pio + CNPJ/CPF jÃ¡ gerados = `E0014` â€” base da idempotÃªncia upstream |
| Valores | `vBC = vServ âˆ’ descIncond âˆ’ deduÃ§Ãµes âˆ’ benefÃ­cio`; alÃ­quota efetiva mÃ­nima 2% (`E1297`), teto 5% (`E1300`) |
| Identificadores | `Id` da DPS = `DPS` + 42 dÃ­gitos (**45** caracteres). Chave da NFS-e = **50** dÃ­gitos (mun. 7 + amb. 1 + tipo inscr. 1 + inscr. 14 + nNFSe 13 + AAMM 4 + cÃ³digo numÃ©rico 9 + DV 1; DV mÃ³dulo 11) |
| Assinatura | `enveloped` sobre `infDPS` (referÃªncia `#DPSâ€¦`), `Id` apenas no `infDPS`, nunca na raiz. Algoritmo **SHA-256** reportado por integradores â€” confirmar na homologaÃ§Ã£o |

**Eventos (Anexo II v1.01):** `101101` Cancelamento de NFS-e; `105102`
Cancelamento por SubstituiÃ§Ã£o; `101103` SolicitaÃ§Ã£o de AnÃ¡lise Fiscal â†’
`105104` deferido / `105105` indeferido; `305101` Cancelamento por OfÃ­cio;
`305102`/`305103` bloqueio/desbloqueio por ofÃ­cio; `202201`/`203202`/`204203`
confirmaÃ§Ã£o; `202205`/`203206`/`204207` rejeiÃ§Ã£o do tomador/intermediÃ¡rio
(**a rejeiÃ§Ã£o nÃ£o cancela a nota**, Ã© apenas manifestaÃ§Ã£o). A matriz
"RN EVENTOSxEVENTOS" do Anexo II define quais eventos sÃ£o aceitos (`V`) ou
rejeitados (`X`) apÃ³s cada evento prÃ©-existente â€” consultar antes de encadear.

**Cancelamento:** prazo municipal; se o municÃ­pio nÃ£o parametrizar, **730 dias**
Ã© o padrÃ£o. Com tributos recolhidos e parÃ¢metro "NÃ£o": `E0827` â†’ usar
`101103`. SolicitaÃ§Ã£o pendente repetida: `E0840`. A numeraÃ§Ã£o **nunca** pode
ser reutilizada, nem de nota cancelada (Decreto 12.955/2026, art. 124, Â§3Âº).

**SubstituiÃ§Ã£o:** nÃ£o Ã© evento enviado Ã  parte â€” Ã© uma **nova DPS** com
`subst.chSubstda`, `cMotivo` (`01/02` enquadramento do Simples, `03/04`
imunidade/isenÃ§Ã£o, `05` rejeiÃ§Ã£o, `99` outros) e `xMotivo` opcional; o sistema
gera `105102` na original e devolve a substituta. Travas adicionais: `E0042`,
`E0044/E0456`, `E0046`, `E0050`, `E0056`, `E0058`, `E0060`, `E0061`, `E0065`,
`E0068`, `E0070/E0072`, `E0074`, `E0076`.

### 3.4 PDF/DANFSe e reforma tributÃ¡ria

- **[O] NT 008/2026 â€” cadeia normativa completa da data de corte:** a NT 008
  v1.00 (05/05/2026) fixava **01/07/2026**; a v1.01 (publicada em 30/06)
  prorrogou para **15/07/2026**; a v1.02 (14/07, atualizada em 15/07) prorrogou
  para **03/08/2026**; em **10/08/2026** a API do DANFSe do ADN (v1.0) foi
  desativada. Ou seja, 01/07 e 15/07 sÃ£o marcos **superados**. O PDF do acervo
  Ã© **gerado localmente** pelo emissor/ERP, conforme NT 008 v1.02; o
  **documento fiscal Ã© o XML**. Citar a NT 008 diretamente, nÃ£o apenas a notÃ­cia.
- **[O]** A partir de **01/11/2026**, ME/EPP optantes do Simples Nacional devem
  emitir exclusivamente pelo Emissor Nacional (Web ou API), para competÃªncia â‰¥
  01/11/2026; competÃªncias anteriores continuam no municÃ­pio. A regra Ã© pela
  **competÃªncia**, nÃ£o pela data de emissÃ£o.
- **[O] LC 214/2025, art. 62:** municÃ­pios devem autorizar a NFS-e de padrÃ£o
  nacional **desde 01/01/2026 atÃ© 31/12/2032**; descumprimento suspende
  transferÃªncias voluntÃ¡rias. Decreto 12.955/2026 regulamenta CNC,
  compartilhamento, validade por assinatura e vedaÃ§Ã£o de reutilizaÃ§Ã£o de
  numeraÃ§Ã£o.
- **[O] Cronograma IBS/CBS â€” disponibilizaÃ§Ã£o â‰  obrigatoriedade.** O Ato
  Conjunto RFB/CGIBS **nÂº 7/2026** (11/11/2026, DOU 13/11) alterou o nÂº 4/2026
  e **postergou o que estava em 01/12/2026** para 01/01/2027 e 01/03/2027:

  | Marco | Data | Natureza | Norma/fonte |
  | --- | --- | --- | --- |
  | ServiÃ§os gerais sujeitos ao ISS (fora exceÃ§Ãµes) | **01/10/2026** | obrigatoriedade **mantida** | Ato 4/2026; confirmado pelo Ato 7/2026 |
  | Bens imateriais, condomÃ­nios, locaÃ§Ãµes, hipÃ³teses residuais e Simples alÃ­neas dâ€“h | **01/01/2027** | obrigatoriedade (antes 01/12/2026) | Ato Conjunto 7/2026 |
  | Plataformas digitais, subitens 1.03/1.05/1.09 e 16.01, demais hipÃ³teses do Simples | **01/03/2027** | obrigatoriedade (antes 01/12/2026) | Ato Conjunto 7/2026 |
  | Grupos IBS/CBS e NT 004 em produÃ§Ã£o restrita | **03/08/2026** | disponibilizaÃ§Ã£o | AtualizaÃ§Ãµes e ImplantaÃ§Ãµes |
  | NT 009 Release 1 / Release 2 em produÃ§Ã£o restrita | **20/10/2026 / 24/11/2026** (implantados) | disponibilizaÃ§Ã£o | CalendÃ¡rio oficial |
  | NT 009 Releases 1, 2 e 3 em produÃ§Ã£o | **07/12/2026** | disponibilizaÃ§Ã£o â€” data **definitiva** | CalendÃ¡rio oficial (27/11/2026) |
  | NT 009 Release 4 em produÃ§Ã£o | **24/12/2026** | disponibilizaÃ§Ã£o (evoluÃ§Ãµes do Simples Nacional) | CalendÃ¡rio oficial (27/11/2026) |
  | ProcuraÃ§Ã£o/alternÃ¢ncia de perfis | **31/10/2026** | disponibilizaÃ§Ã£o em produÃ§Ã£o (antecipada ao Release 2) | CalendÃ¡rio oficial, nota do Release 2 |
  | Tabela `cIndOp` (Anexo VII v1.03) | restrita em **27/11/2026**, vigÃªncia **01/11/2026** | disponibilizaÃ§Ã£o | CalendÃ¡rio oficial, nota do Release 3 |
  | NFS-e Via (NT 010) em produÃ§Ã£o | **19/10/2026** | disponibilizaÃ§Ã£o (obrigatoriedade da Via desde 01/01/2026) | NotÃ­cia/FAQ 24.7 |

  > **Nota de rodapÃ© â€” mudanÃ§a do cronograma NT 009:** a data de produÃ§Ã£o era
  > **01/12/2026** nas orientaÃ§Ãµes anteriores (29/10/2026, releases 1 a 3).
  > O cronograma oficial foi **atualizado em 27/11/2026** e consolidado na
  > publicaÃ§Ã£o de 01/12/2026: Releases 1, 2 e 3 em produÃ§Ã£o em **07/12/2026**
  > e Release 4 em **24/12/2026**. Essa Ã© a data de referÃªncia para o
  > planejamento de implantaÃ§Ã£o; a divergÃªncia nÃ£o Ã© erro de leitura, Ã©
  > evoluÃ§Ã£o do cronograma.

  O validador local precisa diferenciar **omissÃ£o permitida** de **omissÃ£o
  indevida** do grupo `IBSCBS` pela competÃªncia e pela natureza do serviÃ§o â€”
  nÃ£o basta "grupo presente/outro".
- **[O]** Exclusividade por competÃªncia: o mesmo contribuinte nÃ£o pode emitir
  pelo sistema prÃ³prio **e** pelo nacional na mesma competÃªncia (`E0039`);
  exceÃ§Ãµes: MEI e operaÃ§Ãµes do item 99. A emissÃ£o sÃ³ Ã© permitida a partir da
  maior data entre autorizaÃ§Ã£o individual no CNC (`dAutEmiss`) e inÃ­cio do
  convÃªnio.
- **[O]** ABRASF anunciou em **14/08/2025** que o modelo ABRASF de NFS-e nÃ£o
  receberÃ¡ mais atualizaÃ§Ãµes. Municipalidades com emissor prÃ³prio podem manter
  `ambGer=1`, mas precisam **transcrever** nota/eventos para o leiaute nacional
  antes de compartilhar com o ADN (lotes de atÃ© 50 documentos ou 1 MB, ordem
  cronolÃ³gica, certificado do municÃ­pio â€” terceiro gera `E1262`). O leiaute
  v1.01 jÃ¡ contÃ©m o grupo `IBSCBS` completo.
- **[O] CNPJ alfanumÃ©rico:** a evoluÃ§Ã£o entrou em produÃ§Ã£o restrita em
  **27/07/2026** e em produÃ§Ã£o em **10/08/2026**; a NT 009 converteu todos os
  campos CNPJ de numÃ©rico (`N`) para caractere (`C`). Impacto direto: **mÃ¡scara
  e validaÃ§Ã£o locais** devem aceitar letras, e o validador XSD precisa ser o
  pacote pÃ³s-julho/2026 â€” nÃ£o o `v1.01-20260209` baixado no inÃ­cio deste estudo.
- **[O] NT 009 v1.01 (11/09/2026):** reestruturaÃ§Ã£o de IBS/CBS â€” `CST` e
  `cClassTrib` reposicionados (item 2.16), novos fatos geradores `99.02` a
  `99.04` (NT 007 itens 2.6/2.7), criaÃ§Ã£o de `vAjusteBC` (merge de `vDedRed` e
  `gReeRepRes`, item 2.3), `verCalcIBSCBS` (Release 2, item 2.9), ajustes de
  endereÃ§o/destinatÃ¡rio e comÃ©rcio exterior. Releases 1 e 2 em produÃ§Ã£o
  restrita em 20/10 e 24/11, produÃ§Ã£o em **07/12/2026**.

  **Release 3 (07/12/2026) â€” atenÃ§Ã£o direta ao mÃ³dulo:** operaÃ§Ãµes
  condominiais (item 2.15), novos fatos geradores `99.02` a `99.05` (com
  DANFSe especial e nova NT 008), tabela `cIndOp` v1.03, **novo grupo no XML
  para notas emitidas por terceiros representantes** (representante legal,
  mesma raiz ou procuraÃ§Ã£o eletrÃ´nica) e, futuramente, **as 9 posiÃ§Ãµes
  aleatÃ³rias da chave passam a ser `serie da DPS` + 4 caracteres
  alfanumÃ©ricos** (nova NT 009 a publicar). Isso afeta validaÃ§Ã£o da chave de
  50 dÃ­gitos, nomenclatura do acervo e a evidÃªncia de mandato no XML â€” o ADR 0012
  deve versionar essas regras.

  **Release 4 (24/12/2026):** evoluÃ§Ãµes para o Simples Nacional com reflexos
  em emissores, DANFSe, leiaute e regras â€” revisar o portÃ£o de regime da Â§7.1
  nessa data.

  **O adaptador precisa suportar ambos os leiautes em leitura e envio de
  eventos** (caso FAL-007).
- **[O] NT 010 / NFS-e Via:** evoluÃ§Ãµes em produÃ§Ã£o desde **19/10/2026**;
  regulamenta a **manifestaÃ§Ã£o do adquirente/tomador** sobre a nota recebida.
  NÃ£o Ã© apenas evento `202201`/`203202`: Ã© um **canal de interaÃ§Ã£o** com a
  prÃ³pria NFS-e Via (FAQ tema 25), a considerar no desenho de status e
  notificaÃ§Ãµes.

---

## 4. DivergÃªncias entre os especialistas e resoluÃ§Ã£o

| # | DivergÃªncia | Lado A | Lado B | ResoluÃ§Ã£o adotada |
| --- | --- | --- | --- | --- |
| C1 | OAuth vs mTLS | QA: `client_credentials`, escopos, token | Certificados: Swagger nÃ£o declara OAuth | **mTLS + XMLDSig**. Remover token/escopo do desenho |
| C2 | RPS vs DPS | QA/UX: RPS | Arquitetura/Docs: DPS | **DPS**; chamar `serie` + `nDPS`; RPS sÃ³ em adaptador legado |
| C3 | `dhEmi` | Arquitetura: "nÃ£o se envia no XML" | Anexo I: `dhEmi` 1-1 obrigatÃ³rio | **Enviar `dhEmi`**; ele nÃ£o define a pasta nem a competÃªncia |
| C4 | Limite de 15 sessÃµes | AVALIACAO: 15 por contribuinte (e-CAC) | Certificados: sem nÃºmero oficial para API | NÃ£o transportar o 15 para a API; manter **fila/lease por certificado** e rate limit prudente |
| C5 | Carga 100 emissÃµes/s | QA: meta de 100/s | UsuÃ¡rio: nÃ£o especificou meta | Dimensionar por pico real do escritÃ³rio; 100/s sÃ³ como cenÃ¡rio de estresse no simulador |
| C6 | Chave provisÃ³ria | Arquitetura: gravar docs sÃ³ apÃ³s autorizaÃ§Ã£o | UX: mostrar estado processando | **Gravar PDF/XML somente apÃ³s autorizaÃ§Ã£o final**; chave Ã© estÃ¡vel |
| C7 | VersÃ£o da norma | v1.0 (link); v1.01 fixado na baseline | v1.01 revisado, NT 009, NT 010, CNPJ alfanumÃ©rico | **P0-1a: matriz de versÃµes e gatilhos de upgrade**; ADR 0012 versiona leiaute no payload/snapshot |
| C8 | Data de corte do DANFSe | 01/07/2026 (NT 008 v1.00) e 15/07 (v1.01) | v1.02 prorrogou para 03/08; API ADN desativada em 10/08 | Cadeia completa registrada em Â§3.4; **03/08/2026** Ã© a data normativa vigente de adequaÃ§Ã£o |
| C12 | Cronograma IBS/CBS | Ato 4/2026 (01/10, 01/12, 01/03/2027) | Ato 7/2026 postergou 01/12 para 01/01 e 01/03/2027 | Tabela "disponibilizaÃ§Ã£o Ã— obrigatoriedade" em Â§3.4; validador por competÃªncia |
| C9 | ReemissÃ£o | UX: "nova nota" ou "substitui" | Arquitetura: substituiÃ§Ã£o padrÃ£o | **SubstituiÃ§Ã£o fiscal padrÃ£o**; "nova" sÃ³ com justificativa, aprovaÃ§Ã£o e auditoria de exceÃ§Ã£o |
| C10 | OAuth no Manual Integrado | Item 16.6 cita OAuth 2 | Swagger nÃ£o tem `client_credentials` | OAuth ali Ã© **login de usuÃ¡rio final**; Bearer sÃ³ em gateway de terceiro |
| C11 | Algoritmo de assinatura | SHA-1 Ã© comum em NF-e/CT-e | Integradores reportam SHA-256 na NFS-e nacional | Adotar **SHA-256** como hipÃ³tese e confirmar no spike P0-2 |

---

## 5. Arquitetura alvo

### 5.1 Topologia

```mermaid
flowchart LR
  T[Terminal / Renderer Next.js] -->|IPC Zod| A[1 AutenticaÃ§Ã£o: cofre desbloqueado]
  A --> B[2 PermissÃ£o: habilitado + mandato vigente + CNC]
  B --> C[3 Reserva: lease de certificado + sÃ©rie/nDPS transacional]
  C --> D[4 ExecuÃ§Ã£o: DPS â†’ XSD â†’ assinar â†’ POST /nfse â†’ GET /dps + /nfse]
  D --> E[5 Log: auditoria append-only + correlationId]
  E --> F[6 Resultado: PDF/XML canÃ´nicos + status do job]
  D -.->|timeout/429| C
  E -.->|falha| G[DLQ / revisÃ£o humana â€” fail-closed]
```

**DecisÃ£o estruturante:** mÃ³dulo implementado no **processo principal do
Electron**, local-only (ADR 0001), sem novo servidor, sem proxy TLS de
certificado e sem Node no renderer (ADR 0002). O renderer apenas chama
`nfse:*` via IPC validado com Zod e recebe eventos de progresso.

### 5.2 Camadas

```mermaid
flowchart TB
  subgraph UI["UI â€” src/app/nfse, src/components/nfse"]
    U1[EmissÃ£o rÃ¡pida] --- U2[Perfis de serviÃ§o]
    U2 --- U3[Tomadores] --- U4[Fila/Dashboard] --- U5[Lote PDF/XML]
  end
  subgraph C["shared/ â€” contratos"]
    C1[nfse-contracts.ts: Zod, statuses, enums]
  end
  subgraph APP["Application â€” electron/main/nfse/application"]
    A1[EmissionService] --- A2[ProfileService] --- A3[ReissueService]
    A3 --- A4[ExportService] --- A5[QueueRunner + LeaseManager]
  end
  subgraph DOM["Domain â€” electron/main/nfse/domain"]
    D1[CompetenciaPolicy] --- D2[NumberingPolicy] --- D3[SubstitutionPolicy]
    D3 --- D4[ValidationPolicy: XSD + RN por competÃªncia]
  end
  subgraph INF["Infrastructure â€” electron/main/nfse/infrastructure"]
    I1[Drizzle repos] --- I2[SefinNacionalAdapter] --- I3[SefinMunicipalAdapter]
    I3 --- I4[VaultSigner] --- I5[DANFSeRenderer NT008] --- I6[CanonicalFileStore]
  end
  UI --> C --> APP --> DOM --> INF
  INF --> DB[(SQLite)] & FS[(DEPARTAMENTOS/FISCAL/NFS-e)] & API[(Sefin/ADN)] & VAULT[(Cofre/DPAPI)]
```

Regra de dependÃªncia: UI nunca acessa repositÃ³rio nem API; domÃ­nio Ã© puro e
testÃ¡vel; infraestrutura implementa portas. Reaproveitar `resolveVerified`,
`assertNoReparsePoints`, `writeUniqueFile` e o padrÃ£o de `document_jobs`
(jÃ¡ usado pelo RobÃ´ de Arquivos).

### 5.3 Fila, idempotÃªncia e retry

```mermaid
stateDiagram-v2
  [*] --> RASCUNHO
  RASCUNHO --> VALIDANDO : nfse:emitir
  VALIDANDO --> AGUARDANDO_RECURSO : XSD + RN OK
  VALIDANDO --> REJEITADA : falha local (nÃ£o consome nDPS)
  AGUARDANDO_RECURSO --> ENVIANDO : lease + nÃºmero
  AGUARDANDO_RECURSO --> AGUARDANDO_RECURSO : sem mandato/cofre (fail-closed)
  ENVIANDO --> AGUARDANDO_AUTORIZACAO : receipt
  ENVIANDO --> REJEITADA : 4xx / E0718 / regra fiscal
  ENVIANDO --> RETRY : 5xx / timeout / 429
  AGUARDANDO_AUTORIZACAO --> GRAVANDO_DOCS : autorizado
  GRAVANDO_DOCS --> CONCLUIDA
  RETRY --> ENVIANDO : mesmo idempotency_key
  RETRY --> DLQ : esgotadas as tentativas
  CONCLUIDA --> SUBSTITUIDA : nova DPS + evento 105102
  CONCLUIDA --> CANCELADA : evento 101101
```

- `idempotency_key` Ãºnica persistida; reenviar a mesma requisiÃ§Ã£o devolve o
  mesmo `jobId`.
- **Antes de qualquer retry apÃ³s timeout:** `HEAD/GET /dps/{id}` â€” se a nota jÃ¡
  existe, adotar a chave; nunca gerar novo nÃºmero "chutando".
- Backoff exponencial com jitter; `429` respeita `Retry-After`; `4xx` de regra
  fiscal e `E0718` sÃ£o **permanentes**.
- `leaseUntil` (10 min, renovaÃ§Ã£o a cada 3 min) por `(cliente, sÃ©rie)` e por
  certificado; concorrÃªncia 1 por prestador, teto global configurÃ¡vel.
- NÃºmero consumido por rejeiÃ§Ã£o fiscal gera **gap auditado**; nunca reutilizado.
  HomologaÃ§Ã£o e produÃ§Ã£o tÃªm contadores separados.

### 5.4 Versionamento e snapshot

Perfil de serviÃ§o Ã© **por prestador** e versionado por vigÃªncia de competÃªncia.
A nota congela: perfil vigente, tomador, parÃ¢metros municipais e catÃ¡logo NBS.
Editar perfil cria nova versÃ£o â€” nunca `UPDATE` em versÃ£o jÃ¡ usada. Se nÃ£o
houver versÃ£o vigente na competÃªncia, a emissÃ£o Ã© bloqueada.

**Versionamento de leiaute no ADR 0012 (nÃ£o sÃ³ no spike):** todo job e toda
nota carregam `leiauteVersion` (ex.: `1.01`), `ntVersion` (`NT009` / `NT010`),
`catalogVersion` e `xsdPackageHash`; o snapshot da nota congela esses valores.
`NfseGateway` expÃµe `suporta(leiauteVersion, ntVersion)` e o adaptador mantÃ©m
**leitura retrocompatÃ­vel** (XML antigo) e **envio de eventos no leiaute
vigente**. A matriz de versÃµes (P0-1a) define os gatilhos de upgrade:
CNPJ alfanumÃ©rico (10/08/2026), NT 010 (19/10/2026), procuraÃ§Ã£o em produÃ§Ã£o
(31/10/2026), NT 009 Releases 1â€“3 (**07/12/2026**) e Release 4
(**24/12/2026**, Simples). O Release 3 altera a composiÃ§Ã£o da chave de acesso
(`serie da DPS` + 4 caracteres alfanumÃ©ricos no lugar dos 9 dÃ­gitos
aleatÃ³rios) e introduz grupo XML para emissÃ£o por representante â€” ambos com
impacto direto no validador e no acervo.

---

## 6. Modelo de dados (migraÃ§Ã£o aditiva v17+)

| Tabela | Finalidade | RestriÃ§Ã£o-chave |
| --- | --- | --- |
| `nfse_tomadores` | Tomadores por prestador | `unique(client_id, documento)` |
| `nfse_service_profiles` | Perfil lÃ³gico do serviÃ§o | `unique(client_id, slug)` |
| `nfse_service_profile_versions` | VersÃ£o imutÃ¡vel com `valid_from/valid_to` | `unique(profile_id, version)` |
| `nfse_dps_sequences` | Contador atÃ´mico `(client_id, serie, ambiente, leiaute)` | `unique(...)` |
| `nfse_authorizations` | ProcuraÃ§Ã£o/vÃ­nculo: outorgante, procurador, serviÃ§o, vigÃªncia, hash da evidÃªncia | `unique(client_id, provider, external_ref)` |
| `nfse_certificate_leases` | Reserva de certificado por cliente | `unique(certificate_id, client_id)` |
| `nfse_jobs` | Fila: `idempotency_key`, `kind`, `status`, `attempts`, `lease_until`, `payload_hash` | `unique(idempotency_key)` |
| `nfse_notes` | Espelho da NFS-e: `dps_id`, `chave_acesso`, `protocolo`, `competencia`, `dCompet`, `dhEmi`, `situacao`, snapshots | `unique(dps_id)`, `unique(chave_acesso)` |
| `nfse_note_events` | Eventos oficiais com tipo/sequÃªncia | `unique(note_id, tipo, seq)` |
| `nfse_note_documents` | PDF/XML: `relative_path`, `sha256`, `canonicalized` | `unique(note_id, kind)` |
| `nfse_export_batches` | Lotes com filtros, `artifact_id`, hash do ZIP | `unique(idempotency_key)` |

`nfse_note_documents` Ã© a fonte da verdade do acervo; `document_files` recebe
projeÃ§Ã£o com `documentType: 'nfse'` na mesma transaÃ§Ã£o (para o explorador de
Arquivos). `nfseEmissionEnabled` entra no cadastro do cliente com autor,
timestamp, motivo e aprovaÃ§Ã£o de segundo usuÃ¡rio.

---

## 7. Fluxos funcionais

### 7.1 HabilitaÃ§Ã£o (5 portÃµes, reavaliados por requisiÃ§Ã£o)

`autenticaÃ§Ã£o` â†’ `RBAC` â†’ `ABAC (cliente + mandato + certificado + horÃ¡rio +
limite)` â†’ `negÃ³cio (CNC + DPS Ã­ntegra + sem duplicidade + regime/competÃªncia)`
â†’ `risco (step-up MFA se valor atÃ­pico)`. A flag no cadastro Ã© **necessÃ¡ria,
nunca suficiente**. RevogaÃ§Ã£o vale na prÃ³xima requisiÃ§Ã£o (cache invalidado em
â‰¤ 60 s), nunca sÃ³ no prÃ³ximo login.

**Trava de regime no portÃ£o de negÃ³cio [O]:** se `regimeTributario` do cliente
for ME/EPP do Simples Nacional **e** `competencia >= 2026-11`, o Ãºnico backend
permitido Ã© o **Nacional** (ResoluÃ§Ã£o CGSN 191/2026). Bloqueio *fail-closed*
antes de montar a DPS, com mensagem acionÃ¡vel: *"Este prestador Ã© ME/EPP do
Simples; para competÃªncias a partir de 11/2026, use o Emissor Nacional."*
Isso evita descobrir a restriÃ§Ã£o sÃ³ no `E0039` pÃ³s-envio.

### 7.2 EmissÃ£o

1. Operador escolhe cliente/prestador, tomador, perfil de serviÃ§o e competÃªncia.
2. Main valida habilitaÃ§Ã£o + mandato + certificado; resolve versÃ£o do perfil
   pela **competÃªncia**; consulta parÃ¢metros municipais (cache com hash).
3. Aloca `serie`/`nDPS` em transaÃ§Ã£o; monta DPS v1.01; valida XSD + regras locais.
4. `VaultSigner` assina no cofre/HSM (chave nunca sai, nunca no renderer);
   GZip + Base64 em `dpsXmlGZipB64`; JSON via HTTP/1.1; `POST /nfse`.
5. Em timeout/ambiguidade: `HEAD/GET /dps/{id}` antes de reenviar; `201`
   devolve `idDps`, `chaveAcesso` e `nfseXmlGZipB64`.
6. Consulta `GET /nfse/{chave}` atÃ© autorizaÃ§Ã£o final; grava PDF (NT 008) + XML;
   transaÃ§Ã£o atÃ´mica com nota, documentos, job e outbox de auditoria.
7. Lote com procuraÃ§Ã£o: atÃ© **50 DPS por envio**; ADN distribui atÃ© 50
   documentos/1 MB por NSU.

### 7.3 ReemissÃ£o

- **PadrÃ£o = substituiÃ§Ã£o fiscal:** nova DPS com grupo `subst.chSubstda` +
  chave da original + motivo; evento `105102` vincula/cancela a original; a
  original **permanece intacta** em sua pasta. Respeitar prazo municipal e
  campos imutÃ¡veis (`E0050`, `E0060`, `E0061`).
- **Modo "nova nota independente"** sÃ³ com justificativa, aprovaÃ§Ã£o e
  auditoria de exceÃ§Ã£o (risco de duplicidade de ISS).
- Se a origem Ã© rascunho/rejeitada, consultar `/dps/{id}` e alocar **novo**
  nÃºmero.
- Cada nota vai para a pasta da **sua prÃ³pria** competÃªncia; o vÃ­nculo Ã©
  `replaces_note_id`, nÃ£o o filesystem.

### 7.4 ExportaÃ§Ã£o em lote

Job idempotente com filtros (competÃªncia, setor, status, cliente), ZIP por
competÃªncia, `manifest.json` com chave/nÃºmero/competÃªncia/hash de cada
artefato, checkpoint por item e retomada sem duplicar. Registrar em
`generated_artifacts`; falhas parciais listadas com retry sÃ³ dos itens falhos.

---

## 8. Armazenamento canÃ´nico (requisito do dono)

```text
<CLIENTE [RAZÃƒO SOCIAL]>/
  DEPARTAMENTOS/
    FISCAL/                      â† setor
      NFS-e/                     â† obrigaÃ§Ã£o
        2026/                    â† ANO da competÃªncia da nota
          2026-12/               â† COMPETÃŠNCIA da nota (dCompet)
            NFS-E NÂ° 123.pdf      â† gerado localmente (NT 008)
            NFS-E NÂ° 123.xml      â† documento fiscal (bytes recebidos da SEFIN)
```

Regras:

- O nÃºmero `123` Ã© o da **NFS-e autorizada** (gerado pela Sefin), nÃ£o o `nDPS`.
  Por isso a gravaÃ§Ã£o sÃ³ acontece apÃ³s a autorizaÃ§Ã£o: etapa `staging â†’ validar
  â†’ rename atÃ´mico â†’ indexar`.
- `ANO` e `COMPETÃŠNCIA` derivam de `dCompet`; `dhEmi` e data de protocolo nunca
  nomeiam pastas.
- Caminho construÃ­do somente a partir de pastas mapeadas em `client_folders`;
  saneamento, `realpath`, bloqueio de `reparse points`, colisÃ£o com sufixo
  ` (2)`, **nunca sobrescrever**.
- Caminho absoluto nÃ£o volta ao renderer nem para a auditoria: apenas
  `relativePath`, `sha256` e `files:<rootId>:<hmac16>`.
- XML Ã© imutÃ¡vel byte-a-byte (inclusive assinatura); PDF Ã© auxiliar e nÃ£o Ã©
  regerado sobre o original (se falhar, entra em fila de regeneraÃ§Ã£o â€” nÃ£o
  reenvia a DPS por causa de PDF).

---

## 9. UX (sÃ­ntese)

- **Lista branca:** sÃ³ municÃ­pios, perfis, clientes e certificados autorizados.
  Sem campo de URL livre.
- **RepresentaÃ§Ã£o explÃ­cita:** "VocÃª estÃ¡ emitindo NFS-e em nome de **Alfa
  Ltda** para **Beta SA**. Esta aÃ§Ã£o serÃ¡ registrada com seu usuÃ¡rio, cliente e
  horÃ¡rio." Igual ao aviso do Emissor Web quando atua em nome de terceiros.
- **EmissÃ£o rÃ¡pida:** â‰¤ 5 cliques/< 60 s com tomador cadastrado; cadastro
  inline; prÃ©via fiscal antes do envio; `Ctrl+Enter` confirma.
- **Estados:** rascunho Â· processando Â· emitida Â· falha Â· cancelada Â·
  substituÃ­da â€” sempre Ã­cone + texto + cor (nunca sÃ³ cor). Acrescentar
  **manifestaÃ§Ã£o do tomador** (confirmaÃ§Ã£o/rejeiÃ§Ã£o via NFS-e Via, NT 010 em
  produÃ§Ã£o desde 19/10/2026): a manifestaÃ§Ã£o Ã© **prova**, nÃ£o cancelamento
  automÃ¡tico; a tela deve mostrar quem manifestou, quando e o evento vinculado.
- **Classes de erro com uma aÃ§Ã£o cada:** validaÃ§Ã£o, autenticaÃ§Ã£o, regra
  municipal, indisponibilidade (timeout â†’ **nÃ£o reenvia automÃ¡tico**),
  duplicidade (abre a nota existente), revogaÃ§Ã£o.
- **Ferramentas:** `Ctrl+N` novo, `Ctrl+E` exportar, `Ctrl+Shift+R` reemitir,
  `Ctrl+L` bloquear sessÃ£o, `Ctrl+K` paleta, visÃµes salvas e filtros por
  competÃªncia/setor/estado. WCAG 2.2 AA, alvos â‰¥ 44 px, zoom 200%.
- **Campos dinÃ¢micos por atividade:** progressive disclosure por tipo de operaÃ§Ã£o
  (ServiÃ§o padrÃ£o Â· Obra Â· Evento Â· ComÃ©rcio exterior), com seÃ§Ãµes colapsÃ¡veis,
  sugestÃ£o contextual a partir do `cTribNac` (07.x â†’ "Obra"), cascata de
  dependÃªncias (`cIndOp` apÃ³s `CST`/`cClassTrib`, cidade apÃ³s CEP) e validaÃ§Ã£o
  por grupo. EspecificaÃ§Ã£o completa e protÃ³tipo em
  `design/ux/nfse-emissao.md` Â§"Campos DinÃ¢micos por Atividade".
- **Entrada por empresas emissoras:** /nfse exibe cards das empresas habilitadas (padrao da tela de Acessos) e cada card abre o painel da empresa (/nfse/[clientId]) com ultimas notas, coletas como tomador, perfis, tomadores, relatorios e fila. Habilitacao no modal do cliente via flag Emissor nacional habilitado com auditoria; listagem de clientes ganha a coluna NFS-e. Spec: design/ux/nfse-empresas-dashboard.md.
- **Worker de status em tempo real:** varredura single-flight (45 s) consulta GET /nfse/{chave}, atualiza situacao (autorizada/cancelada), registra evento e auditoria, sem reenviar DPS e sem logar PII.
- **Coleta de notas (tomador):** tabela nfse_collected_notes + importacao de XML/PDF com arquivamento canonico e hash.
- Dashboard do administrador mostra **uso de recurso** (fila, certificado,
  tempo), nunca valor, CPF/CNPJ ou descriÃ§Ã£o de serviÃ§o â€” e sÃ³ apÃ³s polÃ­tica
  de uso aprovada.

---

## 10. SeguranÃ§a, auditoria e LGPD

- **RBAC + ABAC + SoD:** administrador nÃ£o emite; quem habilita nÃ£o aprova a
  prÃ³pria habilitaÃ§Ã£o; quem emite nÃ£o aprova cancelamento de alto valor;
  auditor Ã© somente leitura. Negar por padrÃ£o.
- **Trilha:** campos obrigatÃ³rios por evento â€” `timestamp_utc` (NTP),
  `actor_id` nominal, `client_id` (prestador), `mandate_id`, `resource`,
  `action`, `outcome`, `session_id`, `correlation_id`,
  `protocolo_do_portal`, `hash_do_documento`, `actor_certificate_thumbprint`,
  `on_behalf_of`, `approver_id`, `id_dps`, `idempotency_key`,
  `chave_acesso_hash`, `previous_hash`/`event_hash`.
- **Gaps atuais do repositÃ³rio [O]:** a trilha jÃ¡ tem triggers `RAISE(ABORT)`
  e hash chain, mas falta atribuiÃ§Ã£o/mandato completos, Ã¢ncora externa e a
  correÃ§Ã£o do gap documentado de "remoÃ§Ã£o da Ãºltima linha indistinguÃ­vel de
  evento legado". Hash chain **detecta**, nÃ£o impede: WORM/Object Lock externo
  Ã© P1/P2.
- **Fail-closed:** cofre bloqueado, mandato vencido, chain invÃ¡lida, leiaute
  desconhecido ou catÃ¡logo ausente â‡’ nenhuma assinatura e nenhuma requisiÃ§Ã£o.
- **RedaÃ§Ã£o:** PFX, senha, PIN, token, cookie, `Authorization`, PEM, XML cru e
  chave de acesso completa nunca entram em log/auditoria/UI.
- **Logs de integraÃ§Ã£o:** `correlation_id`, endpoint, `http_status`,
  `codigo_retorno_portal`, latÃªncia, `retry_count`, `idempotency_key`,
  thumbprint, `outcome` â€” sem body.
- **LGPD âš :** base legal (obrigaÃ§Ã£o legal + execuÃ§Ã£o de contrato) no ROPA;
  minimizaÃ§Ã£o de tomador; consulta externa de CNPJ sÃ³ com opt-in (ADR 0007);
  retenÃ§Ã£o de acervo/metadados/trilha definida por jurÃ­dico (CTN art. 173 e
  regras municipais) â€” o padrÃ£o 90 dias/5 anos do mÃ³dulo de Arquivos **nÃ£o**
  pode ser aplicado por analogia; conflito exclusÃ£o do titular Ã— guarda fiscal
  exige parecer.
- **HSM/PSC [P1]:** preferir certificado em mÃ³dulo criptogrÃ¡fico credenciado no
  ITI para centralizar a assinatura sem distribuir A1; enquanto isso, cofre
  AES-256-GCM/DPAPI e segregaÃ§Ã£o por titular.

---

## 11. QA e critÃ©rios de saÃ­da

Nenhum caso abaixo foi executado neste estudo â€” todos estÃ£o **PENDENTE**.
"Verificado manualmente" sem artefato (log imutÃ¡vel, protocolo, hash) nÃ£o conta.

| Fase | SuÃ­te | Objetivo | SaÃ­da |
| --- | --- | --- | --- |
| F0 | PRÃ‰ | ambiente, certificados de homologaÃ§Ã£o, NTP (drift â‰¤ 1 s), XSD fixado | termo de prontidÃ£o |
| F1 | FIS | XSD v1.01, assinatura, campos obrigatÃ³rios, DPS Ã— NFS-e | relatÃ³rio fiscal |
| F2 | CON/CAR | corrida, idempotÃªncia, lease, isolamento, carga no simulador | relatÃ³rio de concorrÃªncia |
| F3 | AUD | completude, ordem, hash chain, adulteraÃ§Ã£o, correlaÃ§Ã£o | relatÃ³rio do verificador |
| F4 | HOM | SNNFS-e real em ProduÃ§Ã£o Restrita (+ adaptador municipal) | protocolos/evidÃªncias |
| F5 | LOTE/REEM/LAY | exportaÃ§Ã£o, reemissÃ£o, layout de pastas | manifest, ZIP, amostra de paths |
| F6 | FAL | timeout, retry, DLQ, recuperaÃ§Ã£o, outbox | relatÃ³rio de resiliÃªncia |
| F7 | RET/LGPD | retenÃ§Ã£o, legal hold, minimizaÃ§Ã£o, DPIA | relatÃ³rio + DPIA |
| F8 | GATE | matriz de rastreabilidade, decisÃ£o | recomendaÃ§Ã£o final |

**Casos bloqueantes (seleÃ§Ã£o):** duas emissÃµes concorrentes do mesmo DPS â†’
exatamente uma nota; 5 requisiÃ§Ãµes idÃªnticas â†’ 1 nota; timeout apÃ³s aceite â†’
`HEAD /dps/{id}` recupera a chave e nÃ£o duplica; `UPDATE`/`DELETE`/remoÃ§Ã£o da
Ãºltima linha na trilha â†’ sempre detectados/negados; emissÃ£o sem mandato
vigente â†’ bloqueio antes de assinar; XML fora do XSD â†’ rejeiÃ§Ã£o local sem
consumir nÃºmero; reemissÃ£o â†’ 100% com vÃ­nculo e 0 dupla tributaÃ§Ã£o; path
`DEPARTAMENTOS/.../COMPETENCIA/NFS-E NÂ° nÃºmero.pdf|xml` â†’ 100% conforme, 0
traversal/colisÃ£o; isolamento entre prestadores â†’ 0 vazamentos.

**Casos adicionais obrigatÃ³rios:**

- **FAL-007 (migraÃ§Ã£o de leiaute em meio ao ciclo de vida):** nota autorizada
  sob leiaute X (v1.01 prÃ©-NT 009) Ã© consultada, cancelada ou substituÃ­da
  depois que o ambiente passa a usar leiaute Y (NT 009). CritÃ©rio: o adaptador
  lÃª o XML antigo, extrai a chave e envia o evento no leiaute novo sem
  corromper `replaces_note_id`/vÃ­nculo; hashes dos dois XMLs preservados.
- **HOM-009 (procuraÃ§Ã£o de terceiro):** 1 emissÃ£o homologada com **e-CNPJ do
  escritÃ³rio como procurador** + procuraÃ§Ã£o NFS-e vigente, com aceite
  explÃ­cito da SEFIN. Se rejeitada, abrir ADR de fallback (A1 do prestador por
  cliente) **antes** do piloto. NÃ£o basta "mandato existe no banco".
- **FIS-009 (omissÃ£o de IBS/CBS por competÃªncia):** para competÃªncia fora da
  obrigatoriedade vigente, o grupo pode ser omitido; para competÃªncia dentro
  dela, omissÃ£o Ã© indevida. O validador local deve classificar os dois casos
  separadamente (Ato Conjunto 7/2026).
- **FIS-010 (CNPJ alfanumÃ©rico):** mÃ¡scara/validaÃ§Ã£o local aceita CNPJ com
  letras; XSD pÃ³s-julho/2026 valida o XML; CNPJ numÃ©rico antigo continua
  legÃ­vel em notas do acervo.

**Gate:** GO exige 100% dos casos bloqueantes com evidÃªncia, 0 duplicidade, 0
gap nÃ£o justificado, 100% de protocolos correlacionados, 0 dados de tomador em
logs/tela nÃ£o autorizada. **NO-GO** se qualquer caso bloqueante falhar.

---

## 12. Plano de entrega

### P0 â€” bloqueantes (spike + fundaÃ§Ã£o)

| ID | AÃ§Ã£o | CritÃ©rio de aceite |
| --- | --- | --- |
| P0-1 | **ADR fixando baseline** v1.01 + guia v1.3, endpoints, mTLS, mandato, ambiente | ADR aprovado |
| P0-1a | **Matriz de versÃµes e gatilhos de upgrade:** XSD pÃ³s-julho/2026 (CNPJ alfanumÃ©rico, prod 10/08), NT 010 (19/10), procuraÃ§Ã£o (31/10), NT 009 Releases 1â€“3 (**07/12/2026**, data definitiva) e Release 4 (**24/12/2026**), Ato 7/2026; `leiauteVersion`/`ntVersion`/`xsdPackageHash` no job e no snapshot; `suporta()` no gateway | Matriz publicada em `docs/adr/`; validador local troca de XSD por competÃªncia sem editar cÃ³digo; ADR 0012 versionado; regra de chave de acesso do Release 3 isolada em polÃ­tica |
| P0-2 | **Spike de homologaÃ§Ã£o** com A1 real: mTLS + XMLDSig (SHA-256 a confirmar) + GZip/Base64 em `dpsXmlGZipB64`, HTTP/1.1, `tpAmb=2` em ProduÃ§Ã£o Restrita, XSD pÃ³s-julho/2026 (CNPJ alfanumÃ©rico), parse de `idDps`/`chaveAcesso`/`nfseXmlGZipB64` | 1 NFS-e homologada com XML Ã­ntegro, chave de 50 dÃ­gitos, protocolo e trilha correlacionada; zero `E0006`/`E0717`; teste de emissÃ£o com leiaute NT 009 na restrita |
| P0-3 | **Mandato/representaÃ§Ã£o** no cadastro + 5 portÃµes + revogaÃ§Ã£o na prÃ³xima request + **HOM-009** (e-CNPJ do escritÃ³rio como procurador) | 0 emissÃµes sem mandato vigente; `E0718` nunca por falha interna; **1 emissÃ£o homologada com certificado de procurador e aceite da SEFIN**; se rejeitada, ADR de fallback antes do piloto |
| P0-4 | **Fila, lease, numeraÃ§Ã£o transacional e idempotÃªncia** | corrida de mesmo DPS â†’ 1 nota; timeout â†’ consulta antes de retry |
| P0-5 | **Trilha estendida** (campos Â§10) + `verifyChain()` bloqueante + outbox | adulteraÃ§Ã£o detectada; 100% dos eventos com ator/mandato/correlaÃ§Ã£o |
| P0-6 | **ValidaÃ§Ã£o local XSD + RN por competÃªncia** e snapshot do perfil, com matriz "disponibilizaÃ§Ã£o Ã— obrigatoriedade" IBS/CBS (Ato 7/2026) e CNPJ alfanumÃ©rico | 0 XML invÃ¡lido enviado; omissÃ£o permitida â‰  omissÃ£o indevida; snapshot imutÃ¡vel na nota |
| P0-7 | **Armazenamento canÃ´nico** e PDF local **NT 008 v1.02** (adequaÃ§Ã£o atÃ© 03/08/2026; API ADN v1.0 desativada em 10/08) | 100% dos paths conforme; XML byte-idÃªntico ao recebido; PDF gerado localmente |
| P0-8 | **Parecer jurÃ­dico/AC âš ** sobre procuraÃ§Ã£o, "acesso intermediado", retenÃ§Ã£o e LGPD | parecer registrado; saÃ­da de go/no-go jurÃ­dico |

### P1 â€” piloto

- Perfis de serviÃ§o versionados, cadastro de tomadores e emissÃ£o rÃ¡pida com UX
  completa; revogaÃ§Ã£o visÃ­vel; estados e erros acionÃ¡veis.
- ReemissÃ£o por substituiÃ§Ã£o (padrÃ£o) + modo nova nota com aprovaÃ§Ã£o.
- ExportaÃ§Ã£o em lote com checkpoint e manifest.
- Lease de certificado, rate limit, circuit breaker, DLQ e dashboard de recurso.
- ReconciliaÃ§Ã£o diÃ¡ria `GET /dps/{id}` / `GET /DFe/{NSU}` (ADN).
- **Revalidar cronograma IBS/CBS com o Ato Conjunto 7/2026 antes do piloto**;
  teste FIS-009 (grupo preenchido sÃ³ quando a competÃªncia estiver na
  obrigatoriedade vigente; omissÃ£o permitida vs. indevida).
- **Trava de backend para ME/EPP do Simples** no portÃ£o de negÃ³cio
  (`regimeTributario + competencia >= 2026-11 â‡’ Nacional`).
- **ManifestaÃ§Ã£o do tomador/NFS-e Via (NT 010)** como canal de interaÃ§Ã£o e
  estado na listagem â€” nÃ£o apenas evento `202201`/`203202`.
- **Progressive disclosure de campos por atividade** (obra, evento, comÃ©rcio
  exterior, IBS/CBS, reembolso) com sugestÃ£o contextual a partir do `cTribNac`
  e validaÃ§Ã£o por grupo (protÃ³tipo em `.preview/nfse-prototipo.html`).
- **FAL-007:** nota emitida sob v1.01 consultada/cancelada apÃ³s migraÃ§Ã£o para
  NT 009 â€” leitura retrocompatÃ­vel e eventos no leiaute novo.
- E2E com 2 estaÃ§Ãµes e teste de carga no simulador; migraÃ§Ã£o para HSM/PSC.

### P2 â€” endurecimento

- WORM/object lock para trilha e acervo; assinatura de lote da trilha;
  monitoramento de anomalias; runbook de incidente; rollout por flag
  (`nfse.emission.enabled` por cliente/municÃ­pio).

### ADRs propostos (numerar a partir de 0011)

| ADR | DecisÃ£o |
| --- | --- |
| 0011 | MÃ³dulo NFS-e no Main, local-only; renderer sÃ³ IPC |
| 0012 | Porta `NfseGateway` com adaptadores (Sefin Nacional / municipal), leiaute versionado |
| 0013 | Fila persistente com lease, idempotÃªncia e consulta prÃ©-retry |
| 0014 | Tenant = prestador; tomador filho; perfil versionado por competÃªncia com snapshot |
| 0015 | NumeraÃ§Ã£o transacional sem reutilizaÃ§Ã£o; reemissÃ£o = DPS substitutiva + evento `105102` |
| 0016 | Caminho canÃ´nico `DEPARTAMENTOS/FISCAL/NFS-e/ANO/COMPETENCIA/NFS-E NÂ° nÃºmero`, PDF local NT 008, XML fiscal |
| 0017 | Fail-closed e auditoria bloqueante; sem "modo livre" de certificado |

---

## 13. Decisões registradas (02/dez/2026)

Decisões do dono registradas em 02/dez/2026 (seção 13 do estudo), que destravam
o spike de homologação e o piloto:

1. **Backend alvo:** ambos com seleção por cliente — Sefin Nacional oficial
   (aderentes ao Emissor Nacional) + adaptador municipal conveniado (SpeedGov e
   outros, já presentes no cadastro de portais).
2. **Modelo de certificado:** A1 do próprio prestador no cofre
   (AES-256-GCM/DPAPI). HSM/PSC fica para P2.
3. **Procurações:** já outorgadas (Portal de Serviços da RFB, desde
   01/11/2026) — habilita o teste HOM-009.
4. **Volume/pico:** alto (>500 notas por cliente/competência, múltiplas
   estações) — teto da fila e rate limit configuráveis, circuit breaker e lease
   por certificado obrigatórios no P1.
5. **Reemissão:** substituição fiscal sempre obrigatória; modo "nova nota
   independente" apenas com justificativa, aprovação e auditoria de exceção.
6. **PDF:** gerador local conforme NT 008 v1.02 aceito (PDF auxiliar; XML é o
   documento fiscal).
7. **Ambiente:** credencial/certificado de Produção Restrita já disponível —
   spike P0-2 pode iniciar.
8. **Municípios:** maioria aderiu ao Emissor Nacional — adaptador municipal
   opcional, mantido para os não aderentes.

**Consequências para o desenho:** fila com teto global configurável, lease por
(cliente, série, certificado), circuit breaker, DLQ com revisão humana e
adaptador municipal selecionável por cliente tornam-se obrigatórios no P1.
Parecer jurídico/AC sobre retenção e LGPD permanece em aberto (P0-8).

"""
path">
C:\Users\david\OneDrive\Documentos\MULTI-GOV\docs/nfse_section13.txt
## 14. Fontes

**Oficiais**
- [Manual do Contribuinte â€” Emissor PÃºblico v1.0 (17/03/2025)](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/manual-contribuintes-emissor-publico-api-snnfse-v1.0-20250317.pdf)
- [DocumentaÃ§Ã£o Atual (ProduÃ§Ã£o)](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual) â€” Anexos I/II, XSD v1.01, manuais v1.2/v1.3
- [Guia do Emissor PÃºblico Nacional Web v1.3](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/guia-emissor-publico-nacional-web-snnfse-ern-v1.3-20261031.pdf)
- [Manual dos MunicÃ­pios â€” API v1.0](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/manual-municipios-emissor-publico-api-snnfse-v1.0-20250317.pdf)
- [Manual ADN Contribuintes v1.1](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/manual-contribuintes-api-adn-snnfse-v1-1-20261103.pdf)
- [APIs â€” ProduÃ§Ã£o Restrita e ProduÃ§Ã£o](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao)
- [Perguntas Frequentes da NFS-e v1.5](https://www.gov.br/nfse/pt-br/perguntas-frequentes)
- [Manual Integrado SNNFS-e v1.00.02](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/leiaute-e-esquemas-antigos/manualintegradosnnfse_v1-00-02-producao.pdf) (item 16.6 â€” OAuth de usuÃ¡rio; 6.1 â€” mTLS)
- [LC 214/2025, art. 62](https://www.planalto.gov.br/ccivil_03/leis/lcp/lcp214.htm) Â· [Decreto 12.955/2026](https://www.planalto.gov.br/ccivil_03/_ato2023-2026/2026/decreto/d12955.htm)
- [Cronograma RFB/CGIBS â€” reforma tributÃ¡ria](https://www.gov.br/receitafederal/pt-br/acesso-a-informacao/acoes-e-programas/reforma-tributaria-do-consumo/orientacoes-da-reforma-tributaria/cronograma)
- [ABRASF â€” fim das atualizaÃ§Ãµes do modelo ABRASF (14/08/2025)](https://abrasf.org.br/comunicacao/noticias/nova-fase-nfs-e-adesao-ao-modelo-nacional-encerra-atualizacoes-do-modelo-abrasf)
- [Diretrizes Simples Nacional (29/10/2026)](https://www.gov.br/nfse/pt-br/noticias/nfs-e-informa-diretrizes-sobre-a-obrigatoriedade-da-emissao-da-nfs-e-nacional-para-optantes-do-simples-nacional)
- [AtualizaÃ§Ãµes e ImplantaÃ§Ãµes](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/atualizacoes-e-implantacoes) â€” CNPJ alfanumÃ©rico (10/08), desativaÃ§Ã£o da API DANFSe ADN v1.0, marcos NT 009
- [NT 008 â€” 1Âª prorrogaÃ§Ã£o](https://www.gov.br/nfse/pt-br/noticias/se-cgnfs-e-prorroga-o-prazo-para-adequacao-ao-novo-leiaute-do-danfse) Â· [NT 008 â€” 2Âª prorrogaÃ§Ã£o, 03/08/2026](https://www.gov.br/nfse/pt-br/noticias/danfse-novos-ajustes-de-leiaute-e-prorrogacao-do-prazo-para-adequacao) Â· [NT 008 v1.02 (14/07/2026)](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/nt-008-se-cgnfse-danfse-20260714-v1-02.pdf)
- [NT 009 v1.01](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/nota-tecnica-009-se-cgnfs-e-v-1-01.pdf) Â· [Cronograma oficial das Releases (27/11/2026)](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/atualizacoes-e-implantacoes/cronograma-das-releases-da-nota-tecnica-009) Â· [Release 1](https://www.gov.br/nfse/pt-br/noticias/cgnfs-e-informa-disponibilizadas-no-ambiente-de-testes-o-release-1-das-evolucoes-da-nota-tecnica-009) Â· [Release 2](https://www.gov.br/nfse/pt-br/noticias/cgnfs-e-informa-disponibilizado-no-ambiente-de-testes-o-release-2-das-evolucoes-da-nota-tecnica-009)
- [NT 010 em produÃ§Ã£o (19/10/2026)](https://www.gov.br/nfse/pt-br/noticias/disponibilizadas-em-producao-as-evolucoes-da-nota-tecnica-010-da-nfs-e-via)
- [Ato Conjunto RFB/CGIBS nÂº 7/2026 â€” novo cronograma](https://www.gov.br/nfse/pt-br/noticias/cgnfs-e-informa-ato-conjunto-rfb-cgibs-no-7-2026-atualiza-o-cronograma-de-obrigatoriedade-de-emissao-da-nfs-e-para-ibs-e-cbs) Â· [PDF do ato](https://cgibs.gov.br/upload/arquivos/202611/13061456-ato-conjunto-7-rfb-cgibs-alteracao-ato-4.pdf)
- [ResoluÃ§Ã£o CGSN 191/2026 â€” Simples Nacional](https://www.gov.br/nfse/pt-br/noticias/comite-gestor-do-simples-nacional-prorroga-a-obrigatoriedade-de-emissao-de-notas-fiscais-de-servico-pelo-emissor-nacional-da-nfs-e)
- [Swagger Sefin Nacional](https://sefin.nfse.gov.br/SefinNacional/docs/index) Â· [Swagger ADN](https://adn.nfse.gov.br/contribuintes/docs/index.html)
- [Portal de ServiÃ§os da RFB (procuraÃ§Ãµes)](https://servicos.receitafederal.gov.br/) Â· [ITI â€” certificado digital](https://www.gov.br/iti/pt-br/assuntos/certificado-digital)

**RepositÃ³rio**
- `docs/AVALIACAO_PROPOSTA_SISTEMA.md` (metodologia multiagente e convenÃ§Ã£o
  adotada), `docs/ARQUITETURA_PASTAS_CLIENTES.md`, `docs/adr/0001â€“0010`,
  `docs/SECURITY.md`, `docs/PRIVACY.md`.

**NÃ£o normativas (usadas sÃ³ como sinal, exigem confirmaÃ§Ã£o):** espelho do
Swagger da Sefin em GitHub, FAQ replicado por integradores, artigos sobre
procuraÃ§Ã£o eletrÃ´nica RFB 00233 â€” citadas pelos agentes, **nÃ£o** usadas como
base de decisÃ£o sem validaÃ§Ã£o no Swagger/FAQ oficiais.


