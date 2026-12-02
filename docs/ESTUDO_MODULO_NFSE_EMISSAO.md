# Estudo multiagente e plano — Módulo de Emissão de NFS-e (SNNFS-e)

**Data:** 02/dez/2026
**Objeto:** viabilidade, arquitetura e plano de implementação de um módulo de emissão de
Notas Fiscais de Serviço eletrônicas (NFS-e) na suíte contábil AurumBit,
integrado ao Sistema Nacional da NFS-e (SNNFS-e) via API do Emissor Público.
**Documento de partida:** [Manual do Contribuinte — Emissor Público API SNNFSe v1.0
(17/03/2025)](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/manual-contribuintes-emissor-publico-api-snnfse-v1.0-20250317.pdf).
**Método:** seis avaliações especializadas independentes (certificados/portais
governamentais, arquitetura/concorrência, segurança/auditoria, UX de terminal
controlado, QA/compliance e pesquisa normativa) + leitura direta do manual, dos
anexos de leiaute/regras de negócio, dos esquemas XSD e do Guia do Emissor Web
v1.3. Nenhuma linha de código de produção foi alterada neste estudo.

> **Convenção:** **[O]** fato verificado em documento/código · **[H]** hipótese ·
> **[I]** inferência dos avaliadores. Onde a evidência não existe, isso é dito
> explicitamente. Itens marcados ⚠ dependem de confirmação jurídica/AC.

---

## 1. Veredito executivo

| Dimensão | Veredito | Nota | Veredito do especialista |
| --- | --- | --- | --- |
| Documentação/norma | **NEEDS UPDATE** | — | o link v1.0 (2025) está superado por v1.01/v1.2/v1.3 |
| Certificados e autorização gov | **CONCERNS** | 7,0 | mTLS + XMLDSig confirmados; procuração NFS-e é o ponto crítico |
| Arquitetura e concorrência | **CONCERNS** | 7,0 | desenho sólido; depende de fila, lease e idempotência reais |
| Segurança e auditoria | **NO-GO** (piloto) | 6,0 | trilha atual detecta, não impede; faltam campos de autoria/mandato |
| UX de terminal controlado | **CONCERNS** | 7,0 | fluxo bem definido; depende de revogação em tempo real |
| QA e compliance | **NO-GO** | 5,5 | nenhum caso de teste executado; tudo PENDENTE |

**Recomendação consolidada: GO CONDICIONAL para spike e homologação em Produção
Restrita; NO-GO para emissão em produção até os bloqueantes P0 serem fechados e
evidenciados.**

A emissão de NFS-e é uma evolução natural da suíte, e o repositório já tem
quase toda a infraestrutura necessária: cofre AES-256-GCM/DPAPI, certificados
A1 vinculados a clientes, isolamento por cliente/certificado, auditoria com
hash chain, pastas canônicas por cliente e fila persistente com lease
(`document_jobs`, ADR 0009). O que falta é o **domínio fiscal** (DPS, série,
competência, substituição, eventos) e a **fronteira com a API oficial**, além
de reforço de autoria/mandato na trilha.

### 1.1 Seis correções de premissa antes de qualquer código

1. **[O] O manual linkado não é a norma atual — e o próprio v1.01 já foi
   revisado.** O PDF tem apenas 6 páginas e remete os leiautes/regras aos
   anexos. A baseline **v1.01 + guia v1.3** é apenas o ponto de partida: há
   **CNPJ alfanumérico** em produção desde **10/08/2026** (restrita desde
   27/07), **NT 009 v1.01** com Releases 1 e 2 em produção em **07/12/2026**
   (restrita desde 20/10 e 24/11), Release 3 também em 07/12 e Release 4 em
   24/12, e **NT 010 (NFS-e Via)** em produção desde **19/10/2026**. A data
   inicial de 01/12/2026 foi **atualizada pelo cronograma oficial publicado
   em 27/11/2026** (ver nota de rodapé em §3.4). A matriz de versões e
   gatilhos de upgrade (P0-1a) é parte obrigatória do desenho, não um "todo"
   posterior.
2. **[O] Não existe OAuth 2.0, access token ou escopo na API oficial.** A
   autenticação é **mTLS com certificado ICP-Brasil** + **assinatura digital
   XMLDSig** da DPS/do evento. CredenciaisBearer/API-key pertencem a camadas de
   integradores comerciais, não ao gov.br.
3. **[O] O padrão nacional usa DPS, não RPS.** A série da DPS para aplicativo
   próprio vai de `00001` a `49999`; `50000–69999` = emissor móvel, `70000–
   79999` = Emissor Web, `80000–89999` = transcrição manual (Anexo I).
4. **[O] Neste sistema, "cliente" = prestador de serviço.** O tomador é
   cliente *do cliente* e deve ser entidade filha (`client_id`, documento),
   não um duplicado global.
5. **[O] Desde 01/11/2026 há procuração eletrônica específica de NFS-e** no
   Portal de Serviços da RFB, que cobre emissão/distribuição por API,
   cancelamento e substituição; alternância também vale para responsável legal
   e CNPJs de mesma raiz (8 primeiros dígitos). Sem mandato vigente, emissão
   com certificado de terceiro é recusada (erro `E0718`). ⚠ O enquadramento do
   modelo "escritório emite em nome de vários clientes" como *acesso
   intermediado* (IN RFB 2.320/2026) exige parecer jurídico.
6. **[O] Competência (`dCompet`) governa regras e pastas; `dhEmi` é campo
   obrigatório da DPS, mas não define a competência.** A pasta usa o ano e a
   competência **da nota**, nunca a data em que o operador clicou "emitir".
7. **[O] A data de corte do DANFSe foi prorrogada duas vezes.** NT 008 v1.00
   (05/05/2026) previa 01/07; v1.01 (30/06) passou para 15/07; v1.02
   (14/07, atualizada em 15/07) passou para **03/08/2026**; a API do DANFSe do
   ADN v1.0 foi desativada em **10/08/2026**. Registrar a cadeia normativa
   completa evita trocar uma data desatualizada por outra.

---

## 2. Base documental efetivamente lida

| Documento | O que foi extraído |
| --- | --- |
| [Manual do Contribuinte v1.0 (17/03/2025)](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/manual-contribuintes-emissor-publico-api-snnfse-v1.0-20250317.pdf) | 6 páginas: `POST /nfse`, `GET /nfse/{chave}`, `GET/HEAD /dps/{id}`, `POST /nfse/{chave}/eventos`, consultas de eventos, produção restrita |
| [Documentação Atual (Produção)](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual) | Anexos I/II/III/IV/V, Anexo B (NBS), XSD v1.01, manuais v1.2/v1.3 |
| `ANEXO_I-SEFIN_ADN-DPS_NFSe-SNNFSe-v1.01` | Leiaute completo DPS/NFS-e (417 linhas) + 655 regras de negócio; faixas de série; regras de competência, duplicidade e substituição |
| `ANEXO_II-SEFIN_ADN-PEDREGEVT_EVT-SNNFSe-v1.01` | 18 tipos de evento; `101101` cancelamento, `105102` cancelamento por substituição |
| `NFSe-ESQUEMAS_XSD-v1.01` | `DPS_v1.01.xsd`, `NFSe_v1.01.xsd`, `tiposComplexos_v1.01.xsd`, `tiposEventos_v1.01.xsd`, `xmldsig-core-schema.xsd` |
| [Guia do Emissor Web v1.3 (31/10/2026)](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/guia-emissor-publico-nacional-web-snnfse-ern-v1.3-20261031.pdf) | Chave de acesso de 50 caracteres, níveis de acesso, GOV.BR prata/ouro, procuração/representação, aviso de atuação em nome de terceiros |
| [APIs — Produção Restrita e Produção](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao) | URLs de homologação e produção: `sefin.producaorestrita.nfse.gov.br` / `sefin.nfse.gov.br`, `adn.*`, `parametrizacao`, `danfse`, `cnc` |
| [Diretrizes Simples Nacional (29/10/2026)](https://www.gov.br/nfse/pt-br/noticias/nfs-e-informa-diretrizes-sobre-a-obrigatoriedade-da-emissao-da-nfs-e-nacional-para-optantes-do-simples-nacional) | ME/EPP devem emitir exclusivamente pelo Emissor Nacional para competência ≥ 01/11/2026 |
| [NT 008 / prorrogações](https://www.gov.br/nfse/pt-br/noticias/danfse-novos-ajustes-de-leiaute-e-prorrogacao-do-prazo-para-adequacao) | Data de corte 01/07 → 15/07 → **03/08/2026**; API do ADN desativada em 10/08; geração local conforme NT 008 v1.02 |
| [Cronograma oficial das Releases NT 009](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/atualizacoes-e-implantacoes/cronograma-das-releases-da-nota-tecnica-009) | Releases 1–3 em produção em **07/12/2026**, Release 4 em **24/12/2026**; mudanças na chave de acesso e grupo de representante no Release 3 |
| Repositório MULTI-GOV | `README.md`, ADRs 0001–0010, `docs/ARQUITETURA_PASTAS_CLIENTES.md`, `docs/AVALIACAO_PROPOSTA_SISTEMA.md`, IPC Zod, `db/schema.ts`, `electron/main/files/` |

> **Limitação:** o Swagger de homologação respondeu `403` para consultas
> automatizadas nesta sessão (ele exige mTLS). Os campos do envelope abaixo
> foram obtidos do manual, do FAQ oficial e de um espelho do Swagger;
> **confirmar no Swagger oficial com o certificado de homologação antes de
> codificar o adaptador**. Atenção a variações de capitalização (`idDps` no
> sucesso / `idDPS` no erro; `codigo`/`Codigo`).

---

## 3. O que a API exige (fatos verificados)

### 3.1 Endpoints

| Método | Endpoint | Finalidade | Uso no módulo |
| --- | --- | --- | --- |
| `POST` | `/nfse` | Recepciona DPS e **gera a NFS-e de forma síncrona**; se a DPS referenciar chave existente, gera evento de cancelamento por substituição + nova nota | Emissão e reemissão |
| `GET` | `/nfse/{chaveAcesso}` | Consulta NFS-e por chave de 50 caracteres | Polling/conciliação |
| `GET` / `HEAD` | `/dps/{id}` | Recupera a chave (`GET`, só atores da DPS) ou apenas informa se a nota foi gerada (`HEAD`, qualquer certificado válido) | **Idempotência antes de retry** |
| `POST` | `/nfse/{chaveAcesso}/eventos` | Pedido de registro de evento (JSON + XML assinado) | Cancelamento, substituição, manifestações |
| `GET` | `/nfse/{chaveAcesso}/eventos[/{tipoEvento}/{numSeqEvento}]` | Consulta eventos | Histórico/auditoria |
| `GET` | `/parametros_municipais/...` (hoje em `/parametrizacao`) | Convênio, alíquotas, regimes, retenções, benefícios | Onboarding e perfil de serviço |
| `GET` | `/DFe/{NSU}` (ADN) | Distribuição de documentos por NSU | Fase 2 — conciliação |
| `POST` | `/decisao-judicial/nfse` | Emissão por decisão administrativa/judicial | Fora do MVP |

**Envelope:** DPS/evento em XML assinado (XMLDSIG *enveloped*, tag com
atributo `ID`), compactado em **GZip** e representado em **Base64**, enviado em
mensagem **JSON** (`Content-Type: application/json`). Namespace alvo
`http://www.sped.fazenda.gov.br/nfse`; prefixos de namespace não permitidos na
área de dados (`E1228`); UTF-8 obrigatório (`E1229`); falha de XSD = `E1235`.

| Operação | Campo de requisição | Resposta | HTTP |
| --- | --- | --- | --- |
| `POST /nfse` | `dpsXmlGZipB64` | `idDps`, `chaveAcesso` (50), `nfseXmlGZipB64`, `tipoAmbiente`, `versaoAplicativo`, `dataHoraProcessamento`, `alertas` | `201` sucesso · `400` rejeição · `403` certificado · `500` falha |
| `GET /nfse/{chave}` | — | `chaveAcesso`, `nfseXmlGZipB64` | `200`/`400`/`401`/`403`/`404` |
| `GET`/`HEAD /dps/{id}` | identificador da DPS | chave (`GET`) ou só confirmação (`HEAD`) | `200`/`400`/`404` |
| `POST .../eventos` | `pedidoRegistroEventoXmlGZipB64` | `eventoXmlGZipB64` | `201`/`400`/`401` |

**Transporte [I/mércado]:** forçar **HTTP/1.1** (`ALPNProtocols:
['http/1.1']`), pois o SEFIN rejeita HTTP/2 com `HTTP_1_1_REQUIRED`; IPv4 e
timeouts explícitos (~30 s conexão / 60 s requisição) — validar na homologação.
`tpAmb` deve casar com o host: trocar produção restrita/produção sem ajustar
`tpAmb` gera **`E0006`**.

### 3.2 Autenticação e autorização — quatro portões

1. **mTLS:** certificado ICP-Brasil v3, A1 ou A3 (ou PSC/HSM credenciado no
   ITI), com `OtherName` OID `2.16.76.1.3.3` (CNPJ/CPF), `KeyUsage` com
   autenticação de cliente + assinatura digital + não recusa,
   `BasicConstraints = false`, cadeia completa e URLs de LCR acessíveis.
   Erros: `E1200` inválido, `E1203` vencido, `E1205` cadeia, `E1206` LCR,
   `E1207` revogado, `E1208` raiz não ICP-Brasil, `E1209` sem CNPJ/CPF.
2. **Assinatura do documento:** titular do certificado de assinatura = emitente
   da DPS, salvo procuração/representação vigente; sem isso, `E0718`.
3. **Habilitação municipal:** convênio ativo, `aderenteEmissorNacional = 1`,
   `cStatEmiss = 1` no CNC e Data de Autorização de Uso compatível com a
   competência. Cliente cadastrado mas bloqueado pode logar e ainda assim não
   emitir.
4. **Regras do leiaute/competência:** código de tributação nacional, NBS quando
   exigido, grupos IBS/CBS nas datas aplicáveis, parâmetros municipais.

> **De onde vem a confusão com OAuth [O]:** o item 16.6 do Manual Integrado
> descreve OAuth 2.0 para **autorização de usuário final** (ex.: conta
> Google/Facebook), não `client_credentials` máquina-a-máquina. `client_credentials`
> + `Authorization: Bearer` aparece em **gateways de terceiros** (ACBr API,
> Notaas etc.), nunca na API governamental. O Swagger oficial não declara
> `securityDefinitions` OAuth, nem endpoint de token.
>
> **Erros de assinatura/habilitação a tratar no adaptador:** `E0717`
> "assinatura obrigatória" (bloco `Signature` não reconhecido — conferir escape
> do XML dentro do JSON), `E0718` (assinatura de terceiro sem procuração),
> `E0039` (emissão dupla sistema próprio × nacional na mesma competência, ou
> município não parametrizado para emissores nacionais), `E0006`
> (`tpAmb` ≠ host).

**Representação [O]:** Guia v1.3, itens 11.1–11.2 — o serviço específico de
NFS-e no Portal de Serviços da RFB permite outorgar poderes a PF ou PJ; o
procurador pode usar emissão/distribuição por API e acessar o Emissor Web em
nome do outorgante; responsável legal e CNPJs de mesma raiz também alternam
perfil. A API valida "certificado digital utilizado nas conexões + assinaturas
dos emitentes". O XML **não** registra que houve procuração — a trilha interna
é a única evidência local do mandato.

### 3.3 DPS e regras críticas (Anexo I v1.01)

| Campo | Regra que impacta o desenho |
| --- | --- |
| `infDPS/id` (45) | `DPS` + mun. emissor (7) + tipo inscrição (1) + inscrição federal (14) + série (5) + nDPS (15). Divergência = `E0004` |
| `tpAmb` | `1` produção, `2` homologação — contadores independentes |
| `dhEmi` | Obrigatório (1-1), UTC; gerado no ato da emissão |
| `serie` | `00001–49999` para aplicativo próprio; fora da faixa = `E0010` |
| `nDPS` | Sequencial crescente, 1 a 999999999999999 |
| `dCompet` | Data da competência/fato gerador; **≤ `dhEmi`** (`E0015`), ≥ ativação do convênio (`E0016`), ≥ data de inscrição do CNPJ/CPF (`E0018`/`E0020`) |
| `tpEmit` | `1` prestador, `2` tomador, `3` intermediário — nesta versão, `2` e `3` são rejeitados (`E9996`) |
| `subst.chSubstda` | Chave da NFS-e a substituir; prazo municipal = `E0050`; tomador e competência/valor podem ser imutáveis (`E0060`/`E0061`); confirmação do tomador bloqueia (`E0070`) |
| `prest` / `toma` | CNPJ/CPF/NIF, endereço, IM, regime tributário (`opSimpNac`, `regApTribSN`, `regEspTrib`) |
| Duplicidade | Série + número + município + CNPJ/CPF já gerados = `E0014` — base da idempotência upstream |
| Valores | `vBC = vServ − descIncond − deduções − benefício`; alíquota efetiva mínima 2% (`E1297`), teto 5% (`E1300`) |
| Identificadores | `Id` da DPS = `DPS` + 42 dígitos (**45** caracteres). Chave da NFS-e = **50** dígitos (mun. 7 + amb. 1 + tipo inscr. 1 + inscr. 14 + nNFSe 13 + AAMM 4 + código numérico 9 + DV 1; DV módulo 11) |
| Assinatura | `enveloped` sobre `infDPS` (referência `#DPS…`), `Id` apenas no `infDPS`, nunca na raiz. Algoritmo **SHA-256** reportado por integradores — confirmar na homologação |

**Eventos (Anexo II v1.01):** `101101` Cancelamento de NFS-e; `105102`
Cancelamento por Substituição; `101103` Solicitação de Análise Fiscal →
`105104` deferido / `105105` indeferido; `305101` Cancelamento por Ofício;
`305102`/`305103` bloqueio/desbloqueio por ofício; `202201`/`203202`/`204203`
confirmação; `202205`/`203206`/`204207` rejeição do tomador/intermediário
(**a rejeição não cancela a nota**, é apenas manifestação). A matriz
"RN EVENTOSxEVENTOS" do Anexo II define quais eventos são aceitos (`V`) ou
rejeitados (`X`) após cada evento pré-existente — consultar antes de encadear.

**Cancelamento:** prazo municipal; se o município não parametrizar, **730 dias**
é o padrão. Com tributos recolhidos e parâmetro "Não": `E0827` → usar
`101103`. Solicitação pendente repetida: `E0840`. A numeração **nunca** pode
ser reutilizada, nem de nota cancelada (Decreto 12.955/2026, art. 124, §3º).

**Substituição:** não é evento enviado à parte — é uma **nova DPS** com
`subst.chSubstda`, `cMotivo` (`01/02` enquadramento do Simples, `03/04`
imunidade/isenção, `05` rejeição, `99` outros) e `xMotivo` opcional; o sistema
gera `105102` na original e devolve a substituta. Travas adicionais: `E0042`,
`E0044/E0456`, `E0046`, `E0050`, `E0056`, `E0058`, `E0060`, `E0061`, `E0065`,
`E0068`, `E0070/E0072`, `E0074`, `E0076`.

### 3.4 PDF/DANFSe e reforma tributária

- **[O] NT 008/2026 — cadeia normativa completa da data de corte:** a NT 008
  v1.00 (05/05/2026) fixava **01/07/2026**; a v1.01 (publicada em 30/06)
  prorrogou para **15/07/2026**; a v1.02 (14/07, atualizada em 15/07) prorrogou
  para **03/08/2026**; em **10/08/2026** a API do DANFSe do ADN (v1.0) foi
  desativada. Ou seja, 01/07 e 15/07 são marcos **superados**. O PDF do acervo
  é **gerado localmente** pelo emissor/ERP, conforme NT 008 v1.02; o
  **documento fiscal é o XML**. Citar a NT 008 diretamente, não apenas a notícia.
- **[O]** A partir de **01/11/2026**, ME/EPP optantes do Simples Nacional devem
  emitir exclusivamente pelo Emissor Nacional (Web ou API), para competência ≥
  01/11/2026; competências anteriores continuam no município. A regra é pela
  **competência**, não pela data de emissão.
- **[O] LC 214/2025, art. 62:** municípios devem autorizar a NFS-e de padrão
  nacional **desde 01/01/2026 até 31/12/2032**; descumprimento suspende
  transferências voluntárias. Decreto 12.955/2026 regulamenta CNC,
  compartilhamento, validade por assinatura e vedação de reutilização de
  numeração.
- **[O] Cronograma IBS/CBS — disponibilização ≠ obrigatoriedade.** O Ato
  Conjunto RFB/CGIBS **nº 7/2026** (11/11/2026, DOU 13/11) alterou o nº 4/2026
  e **postergou o que estava em 01/12/2026** para 01/01/2027 e 01/03/2027:

  | Marco | Data | Natureza | Norma/fonte |
  | --- | --- | --- | --- |
  | Serviços gerais sujeitos ao ISS (fora exceções) | **01/10/2026** | obrigatoriedade **mantida** | Ato 4/2026; confirmado pelo Ato 7/2026 |
  | Bens imateriais, condomínios, locações, hipóteses residuais e Simples alíneas d–h | **01/01/2027** | obrigatoriedade (antes 01/12/2026) | Ato Conjunto 7/2026 |
  | Plataformas digitais, subitens 1.03/1.05/1.09 e 16.01, demais hipóteses do Simples | **01/03/2027** | obrigatoriedade (antes 01/12/2026) | Ato Conjunto 7/2026 |
  | Grupos IBS/CBS e NT 004 em produção restrita | **03/08/2026** | disponibilização | Atualizações e Implantações |
  | NT 009 Release 1 / Release 2 em produção restrita | **20/10/2026 / 24/11/2026** (implantados) | disponibilização | Calendário oficial |
  | NT 009 Releases 1, 2 e 3 em produção | **07/12/2026** | disponibilização — data **definitiva** | Calendário oficial (27/11/2026) |
  | NT 009 Release 4 em produção | **24/12/2026** | disponibilização (evoluções do Simples Nacional) | Calendário oficial (27/11/2026) |
  | Procuração/alternância de perfis | **31/10/2026** | disponibilização em produção (antecipada ao Release 2) | Calendário oficial, nota do Release 2 |
  | Tabela `cIndOp` (Anexo VII v1.03) | restrita em **27/11/2026**, vigência **01/11/2026** | disponibilização | Calendário oficial, nota do Release 3 |
  | NFS-e Via (NT 010) em produção | **19/10/2026** | disponibilização (obrigatoriedade da Via desde 01/01/2026) | Notícia/FAQ 24.7 |

  > **Nota de rodapé — mudança do cronograma NT 009:** a data de produção era
  > **01/12/2026** nas orientações anteriores (29/10/2026, releases 1 a 3).
  > O cronograma oficial foi **atualizado em 27/11/2026** e consolidado na
  > publicação de 01/12/2026: Releases 1, 2 e 3 em produção em **07/12/2026**
  > e Release 4 em **24/12/2026**. Essa é a data de referência para o
  > planejamento de implantação; a divergência não é erro de leitura, é
  > evolução do cronograma.

  O validador local precisa diferenciar **omissão permitida** de **omissão
  indevida** do grupo `IBSCBS` pela competência e pela natureza do serviço —
  não basta "grupo presente/outro".
- **[O]** Exclusividade por competência: o mesmo contribuinte não pode emitir
  pelo sistema próprio **e** pelo nacional na mesma competência (`E0039`);
  exceções: MEI e operações do item 99. A emissão só é permitida a partir da
  maior data entre autorização individual no CNC (`dAutEmiss`) e início do
  convênio.
- **[O]** ABRASF anunciou em **14/08/2025** que o modelo ABRASF de NFS-e não
  receberá mais atualizações. Municipalidades com emissor próprio podem manter
  `ambGer=1`, mas precisam **transcrever** nota/eventos para o leiaute nacional
  antes de compartilhar com o ADN (lotes de até 50 documentos ou 1 MB, ordem
  cronológica, certificado do município — terceiro gera `E1262`). O leiaute
  v1.01 já contém o grupo `IBSCBS` completo.
- **[O] CNPJ alfanumérico:** a evolução entrou em produção restrita em
  **27/07/2026** e em produção em **10/08/2026**; a NT 009 converteu todos os
  campos CNPJ de numérico (`N`) para caractere (`C`). Impacto direto: **máscara
  e validação locais** devem aceitar letras, e o validador XSD precisa ser o
  pacote pós-julho/2026 — não o `v1.01-20260209` baixado no início deste estudo.
- **[O] NT 009 v1.01 (11/09/2026):** reestruturação de IBS/CBS — `CST` e
  `cClassTrib` reposicionados (item 2.16), novos fatos geradores `99.02` a
  `99.04` (NT 007 itens 2.6/2.7), criação de `vAjusteBC` (merge de `vDedRed` e
  `gReeRepRes`, item 2.3), `verCalcIBSCBS` (Release 2, item 2.9), ajustes de
  endereço/destinatário e comércio exterior. Releases 1 e 2 em produção
  restrita em 20/10 e 24/11, produção em **07/12/2026**.

  **Release 3 (07/12/2026) — atenção direta ao módulo:** operações
  condominiais (item 2.15), novos fatos geradores `99.02` a `99.05` (com
  DANFSe especial e nova NT 008), tabela `cIndOp` v1.03, **novo grupo no XML
  para notas emitidas por terceiros representantes** (representante legal,
  mesma raiz ou procuração eletrônica) e, futuramente, **as 9 posições
  aleatórias da chave passam a ser `serie da DPS` + 4 caracteres
  alfanuméricos** (nova NT 009 a publicar). Isso afeta validação da chave de
  50 dígitos, nomenclatura do acervo e a evidência de mandato no XML — o ADR 0012
  deve versionar essas regras.

  **Release 4 (24/12/2026):** evoluções para o Simples Nacional com reflexos
  em emissores, DANFSe, leiaute e regras — revisar o portão de regime da §7.1
  nessa data.

  **O adaptador precisa suportar ambos os leiautes em leitura e envio de
  eventos** (caso FAL-007).
- **[O] NT 010 / NFS-e Via:** evoluções em produção desde **19/10/2026**;
  regulamenta a **manifestação do adquirente/tomador** sobre a nota recebida.
  Não é apenas evento `202201`/`203202`: é um **canal de interação** com a
  própria NFS-e Via (FAQ tema 25), a considerar no desenho de status e
  notificações.

---

## 4. Divergências entre os especialistas e resolução

| # | Divergência | Lado A | Lado B | Resolução adotada |
| --- | --- | --- | --- | --- |
| C1 | OAuth vs mTLS | QA: `client_credentials`, escopos, token | Certificados: Swagger não declara OAuth | **mTLS + XMLDSig**. Remover token/escopo do desenho |
| C2 | RPS vs DPS | QA/UX: RPS | Arquitetura/Docs: DPS | **DPS**; chamar `serie` + `nDPS`; RPS só em adaptador legado |
| C3 | `dhEmi` | Arquitetura: "não se envia no XML" | Anexo I: `dhEmi` 1-1 obrigatório | **Enviar `dhEmi`**; ele não define a pasta nem a competência |
| C4 | Limite de 15 sessões | AVALIACAO: 15 por contribuinte (e-CAC) | Certificados: sem número oficial para API | Não transportar o 15 para a API; manter **fila/lease por certificado** e rate limit prudente |
| C5 | Carga 100 emissões/s | QA: meta de 100/s | Usuário: não especificou meta | Dimensionar por pico real do escritório; 100/s só como cenário de estresse no simulador |
| C6 | Chave provisória | Arquitetura: gravar docs só após autorização | UX: mostrar estado processando | **Gravar PDF/XML somente após autorização final**; chave é estável |
| C7 | Versão da norma | v1.0 (link); v1.01 fixado na baseline | v1.01 revisado, NT 009, NT 010, CNPJ alfanumérico | **P0-1a: matriz de versões e gatilhos de upgrade**; ADR 0012 versiona leiaute no payload/snapshot |
| C8 | Data de corte do DANFSe | 01/07/2026 (NT 008 v1.00) e 15/07 (v1.01) | v1.02 prorrogou para 03/08; API ADN desativada em 10/08 | Cadeia completa registrada em §3.4; **03/08/2026** é a data normativa vigente de adequação |
| C12 | Cronograma IBS/CBS | Ato 4/2026 (01/10, 01/12, 01/03/2027) | Ato 7/2026 postergou 01/12 para 01/01 e 01/03/2027 | Tabela "disponibilização × obrigatoriedade" em §3.4; validador por competência |
| C9 | Reemissão | UX: "nova nota" ou "substitui" | Arquitetura: substituição padrão | **Substituição fiscal padrão**; "nova" só com justificativa, aprovação e auditoria de exceção |
| C10 | OAuth no Manual Integrado | Item 16.6 cita OAuth 2 | Swagger não tem `client_credentials` | OAuth ali é **login de usuário final**; Bearer só em gateway de terceiro |
| C11 | Algoritmo de assinatura | SHA-1 é comum em NF-e/CT-e | Integradores reportam SHA-256 na NFS-e nacional | Adotar **SHA-256** como hipótese e confirmar no spike P0-2 |

---

## 5. Arquitetura alvo

### 5.1 Topologia

```mermaid
flowchart LR
  T[Terminal / Renderer Next.js] -->|IPC Zod| A[1 Autenticação: cofre desbloqueado]
  A --> B[2 Permissão: habilitado + mandato vigente + CNC]
  B --> C[3 Reserva: lease de certificado + série/nDPS transacional]
  C --> D[4 Execução: DPS → XSD → assinar → POST /nfse → GET /dps + /nfse]
  D --> E[5 Log: auditoria append-only + correlationId]
  E --> F[6 Resultado: PDF/XML canônicos + status do job]
  D -.->|timeout/429| C
  E -.->|falha| G[DLQ / revisão humana — fail-closed]
```

**Decisão estruturante:** módulo implementado no **processo principal do
Electron**, local-only (ADR 0001), sem novo servidor, sem proxy TLS de
certificado e sem Node no renderer (ADR 0002). O renderer apenas chama
`nfse:*` via IPC validado com Zod e recebe eventos de progresso.

### 5.2 Camadas

```mermaid
flowchart TB
  subgraph UI["UI — src/app/nfse, src/components/nfse"]
    U1[Emissão rápida] --- U2[Perfis de serviço]
    U2 --- U3[Tomadores] --- U4[Fila/Dashboard] --- U5[Lote PDF/XML]
  end
  subgraph C["shared/ — contratos"]
    C1[nfse-contracts.ts: Zod, statuses, enums]
  end
  subgraph APP["Application — electron/main/nfse/application"]
    A1[EmissionService] --- A2[ProfileService] --- A3[ReissueService]
    A3 --- A4[ExportService] --- A5[QueueRunner + LeaseManager]
  end
  subgraph DOM["Domain — electron/main/nfse/domain"]
    D1[CompetenciaPolicy] --- D2[NumberingPolicy] --- D3[SubstitutionPolicy]
    D3 --- D4[ValidationPolicy: XSD + RN por competência]
  end
  subgraph INF["Infrastructure — electron/main/nfse/infrastructure"]
    I1[Drizzle repos] --- I2[SefinNacionalAdapter] --- I3[SefinMunicipalAdapter]
    I3 --- I4[VaultSigner] --- I5[DANFSeRenderer NT008] --- I6[CanonicalFileStore]
  end
  UI --> C --> APP --> DOM --> INF
  INF --> DB[(SQLite)] & FS[(DEPARTAMENTOS/FISCAL/NFS-e)] & API[(Sefin/ADN)] & VAULT[(Cofre/DPAPI)]
```

Regra de dependência: UI nunca acessa repositório nem API; domínio é puro e
testável; infraestrutura implementa portas. Reaproveitar `resolveVerified`,
`assertNoReparsePoints`, `writeUniqueFile` e o padrão de `document_jobs`
(já usado pelo Robô de Arquivos).

### 5.3 Fila, idempotência e retry

```mermaid
stateDiagram-v2
  [*] --> RASCUNHO
  RASCUNHO --> VALIDANDO : nfse:emitir
  VALIDANDO --> AGUARDANDO_RECURSO : XSD + RN OK
  VALIDANDO --> REJEITADA : falha local (não consome nDPS)
  AGUARDANDO_RECURSO --> ENVIANDO : lease + número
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

- `idempotency_key` única persistida; reenviar a mesma requisição devolve o
  mesmo `jobId`.
- **Antes de qualquer retry após timeout:** `HEAD/GET /dps/{id}` — se a nota já
  existe, adotar a chave; nunca gerar novo número "chutando".
- Backoff exponencial com jitter; `429` respeita `Retry-After`; `4xx` de regra
  fiscal e `E0718` são **permanentes**.
- `leaseUntil` (10 min, renovação a cada 3 min) por `(cliente, série)` e por
  certificado; concorrência 1 por prestador, teto global configurável.
- Número consumido por rejeição fiscal gera **gap auditado**; nunca reutilizado.
  Homologação e produção têm contadores separados.

### 5.4 Versionamento e snapshot

Perfil de serviço é **por prestador** e versionado por vigência de competência.
A nota congela: perfil vigente, tomador, parâmetros municipais e catálogo NBS.
Editar perfil cria nova versão — nunca `UPDATE` em versão já usada. Se não
houver versão vigente na competência, a emissão é bloqueada.

**Versionamento de leiaute no ADR 0012 (não só no spike):** todo job e toda
nota carregam `leiauteVersion` (ex.: `1.01`), `ntVersion` (`NT009` / `NT010`),
`catalogVersion` e `xsdPackageHash`; o snapshot da nota congela esses valores.
`NfseGateway` expõe `suporta(leiauteVersion, ntVersion)` e o adaptador mantém
**leitura retrocompatível** (XML antigo) e **envio de eventos no leiaute
vigente**. A matriz de versões (P0-1a) define os gatilhos de upgrade:
CNPJ alfanumérico (10/08/2026), NT 010 (19/10/2026), procuração em produção
(31/10/2026), NT 009 Releases 1–3 (**07/12/2026**) e Release 4
(**24/12/2026**, Simples). O Release 3 altera a composição da chave de acesso
(`serie da DPS` + 4 caracteres alfanuméricos no lugar dos 9 dígitos
aleatórios) e introduz grupo XML para emissão por representante — ambos com
impacto direto no validador e no acervo.

---

## 6. Modelo de dados (migração aditiva v17+)

| Tabela | Finalidade | Restrição-chave |
| --- | --- | --- |
| `nfse_tomadores` | Tomadores por prestador | `unique(client_id, documento)` |
| `nfse_service_profiles` | Perfil lógico do serviço | `unique(client_id, slug)` |
| `nfse_service_profile_versions` | Versão imutável com `valid_from/valid_to` | `unique(profile_id, version)` |
| `nfse_dps_sequences` | Contador atômico `(client_id, serie, ambiente, leiaute)` | `unique(...)` |
| `nfse_authorizations` | Procuração/vínculo: outorgante, procurador, serviço, vigência, hash da evidência | `unique(client_id, provider, external_ref)` |
| `nfse_certificate_leases` | Reserva de certificado por cliente | `unique(certificate_id, client_id)` |
| `nfse_jobs` | Fila: `idempotency_key`, `kind`, `status`, `attempts`, `lease_until`, `payload_hash` | `unique(idempotency_key)` |
| `nfse_notes` | Espelho da NFS-e: `dps_id`, `chave_acesso`, `protocolo`, `competencia`, `dCompet`, `dhEmi`, `situacao`, snapshots | `unique(dps_id)`, `unique(chave_acesso)` |
| `nfse_note_events` | Eventos oficiais com tipo/sequência | `unique(note_id, tipo, seq)` |
| `nfse_note_documents` | PDF/XML: `relative_path`, `sha256`, `canonicalized` | `unique(note_id, kind)` |
| `nfse_export_batches` | Lotes com filtros, `artifact_id`, hash do ZIP | `unique(idempotency_key)` |

`nfse_note_documents` é a fonte da verdade do acervo; `document_files` recebe
projeção com `documentType: 'nfse'` na mesma transação (para o explorador de
Arquivos). `nfseEmissionEnabled` entra no cadastro do cliente com autor,
timestamp, motivo e aprovação de segundo usuário.

---

## 7. Fluxos funcionais

### 7.1 Habilitação (5 portões, reavaliados por requisição)

`autenticação` → `RBAC` → `ABAC (cliente + mandato + certificado + horário +
limite)` → `negócio (CNC + DPS íntegra + sem duplicidade + regime/competência)`
→ `risco (step-up MFA se valor atípico)`. A flag no cadastro é **necessária,
nunca suficiente**. Revogação vale na próxima requisição (cache invalidado em
≤ 60 s), nunca só no próximo login.

**Trava de regime no portão de negócio [O]:** se `regimeTributario` do cliente
for ME/EPP do Simples Nacional **e** `competencia >= 2026-11`, o único backend
permitido é o **Nacional** (Resolução CGSN 191/2026). Bloqueio *fail-closed*
antes de montar a DPS, com mensagem acionável: *"Este prestador é ME/EPP do
Simples; para competências a partir de 11/2026, use o Emissor Nacional."*
Isso evita descobrir a restrição só no `E0039` pós-envio.

### 7.2 Emissão

1. Operador escolhe cliente/prestador, tomador, perfil de serviço e competência.
2. Main valida habilitação + mandato + certificado; resolve versão do perfil
   pela **competência**; consulta parâmetros municipais (cache com hash).
3. Aloca `serie`/`nDPS` em transação; monta DPS v1.01; valida XSD + regras locais.
4. `VaultSigner` assina no cofre/HSM (chave nunca sai, nunca no renderer);
   GZip + Base64 em `dpsXmlGZipB64`; JSON via HTTP/1.1; `POST /nfse`.
5. Em timeout/ambiguidade: `HEAD/GET /dps/{id}` antes de reenviar; `201`
   devolve `idDps`, `chaveAcesso` e `nfseXmlGZipB64`.
6. Consulta `GET /nfse/{chave}` até autorização final; grava PDF (NT 008) + XML;
   transação atômica com nota, documentos, job e outbox de auditoria.
7. Lote com procuração: até **50 DPS por envio**; ADN distribui até 50
   documentos/1 MB por NSU.

### 7.3 Reemissão

- **Padrão = substituição fiscal:** nova DPS com grupo `subst.chSubstda` +
  chave da original + motivo; evento `105102` vincula/cancela a original; a
  original **permanece intacta** em sua pasta. Respeitar prazo municipal e
  campos imutáveis (`E0050`, `E0060`, `E0061`).
- **Modo "nova nota independente"** só com justificativa, aprovação e
  auditoria de exceção (risco de duplicidade de ISS).
- Se a origem é rascunho/rejeitada, consultar `/dps/{id}` e alocar **novo**
  número.
- Cada nota vai para a pasta da **sua própria** competência; o vínculo é
  `replaces_note_id`, não o filesystem.

### 7.4 Exportação em lote

Job idempotente com filtros (competência, setor, status, cliente), ZIP por
competência, `manifest.json` com chave/número/competência/hash de cada
artefato, checkpoint por item e retomada sem duplicar. Registrar em
`generated_artifacts`; falhas parciais listadas com retry só dos itens falhos.

---

## 8. Armazenamento canônico (requisito do dono)

```text
<CLIENTE [RAZÃO SOCIAL]>/
  DEPARTAMENTOS/
    FISCAL/                      ← setor
      NFS-e/                     ← obrigação
        2026/                    ← ANO da competência da nota
          2026-12/               ← COMPETÊNCIA da nota (dCompet)
            NFS-E N° 123.pdf      ← gerado localmente (NT 008)
            NFS-E N° 123.xml      ← documento fiscal (bytes recebidos da SEFIN)
```

Regras:

- O número `123` é o da **NFS-e autorizada** (gerado pela Sefin), não o `nDPS`.
  Por isso a gravação só acontece após a autorização: etapa `staging → validar
  → rename atômico → indexar`.
- `ANO` e `COMPETÊNCIA` derivam de `dCompet`; `dhEmi` e data de protocolo nunca
  nomeiam pastas.
- Caminho construído somente a partir de pastas mapeadas em `client_folders`;
  saneamento, `realpath`, bloqueio de `reparse points`, colisão com sufixo
  ` (2)`, **nunca sobrescrever**.
- Caminho absoluto não volta ao renderer nem para a auditoria: apenas
  `relativePath`, `sha256` e `files:<rootId>:<hmac16>`.
- XML é imutável byte-a-byte (inclusive assinatura); PDF é auxiliar e não é
  regerado sobre o original (se falhar, entra em fila de regeneração — não
  reenvia a DPS por causa de PDF).

---

## 9. UX (síntese)

- **Lista branca:** só municípios, perfis, clientes e certificados autorizados.
  Sem campo de URL livre.
- **Representação explícita:** "Você está emitindo NFS-e em nome de **Alfa
  Ltda** para **Beta SA**. Esta ação será registrada com seu usuário, cliente e
  horário." Igual ao aviso do Emissor Web quando atua em nome de terceiros.
- **Emissão rápida:** ≤ 5 cliques/< 60 s com tomador cadastrado; cadastro
  inline; prévia fiscal antes do envio; `Ctrl+Enter` confirma.
- **Estados:** rascunho · processando · emitida · falha · cancelada ·
  substituída — sempre ícone + texto + cor (nunca só cor). Acrescentar
  **manifestação do tomador** (confirmação/rejeição via NFS-e Via, NT 010 em
  produção desde 19/10/2026): a manifestação é **prova**, não cancelamento
  automático; a tela deve mostrar quem manifestou, quando e o evento vinculado.
- **Classes de erro com uma ação cada:** validação, autenticação, regra
  municipal, indisponibilidade (timeout → **não reenvia automático**),
  duplicidade (abre a nota existente), revogação.
- **Ferramentas:** `Ctrl+N` novo, `Ctrl+E` exportar, `Ctrl+Shift+R` reemitir,
  `Ctrl+L` bloquear sessão, `Ctrl+K` paleta, visões salvas e filtros por
  competência/setor/estado. WCAG 2.2 AA, alvos ≥ 44 px, zoom 200%.
- **Campos dinâmicos por atividade:** progressive disclosure por tipo de operação
  (Serviço padrão · Obra · Evento · Comércio exterior), com seções colapsáveis,
  sugestão contextual a partir do `cTribNac` (07.x → "Obra"), cascata de
  dependências (`cIndOp` após `CST`/`cClassTrib`, cidade após CEP) e validação
  por grupo. Especificação completa e protótipo em
  `design/ux/nfse-emissao.md` §"Campos Dinâmicos por Atividade".
- Dashboard do administrador mostra **uso de recurso** (fila, certificado,
  tempo), nunca valor, CPF/CNPJ ou descrição de serviço — e só após política
  de uso aprovada.

---

## 10. Segurança, auditoria e LGPD

- **RBAC + ABAC + SoD:** administrador não emite; quem habilita não aprova a
  própria habilitação; quem emite não aprova cancelamento de alto valor;
  auditor é somente leitura. Negar por padrão.
- **Trilha:** campos obrigatórios por evento — `timestamp_utc` (NTP),
  `actor_id` nominal, `client_id` (prestador), `mandate_id`, `resource`,
  `action`, `outcome`, `session_id`, `correlation_id`,
  `protocolo_do_portal`, `hash_do_documento`, `actor_certificate_thumbprint`,
  `on_behalf_of`, `approver_id`, `id_dps`, `idempotency_key`,
  `chave_acesso_hash`, `previous_hash`/`event_hash`.
- **Gaps atuais do repositório [O]:** a trilha já tem triggers `RAISE(ABORT)`
  e hash chain, mas falta atribuição/mandato completos, âncora externa e a
  correção do gap documentado de "remoção da última linha indistinguível de
  evento legado". Hash chain **detecta**, não impede: WORM/Object Lock externo
  é P1/P2.
- **Fail-closed:** cofre bloqueado, mandato vencido, chain inválida, leiaute
  desconhecido ou catálogo ausente ⇒ nenhuma assinatura e nenhuma requisição.
- **Redação:** PFX, senha, PIN, token, cookie, `Authorization`, PEM, XML cru e
  chave de acesso completa nunca entram em log/auditoria/UI.
- **Logs de integração:** `correlation_id`, endpoint, `http_status`,
  `codigo_retorno_portal`, latência, `retry_count`, `idempotency_key`,
  thumbprint, `outcome` — sem body.
- **LGPD ⚠:** base legal (obrigação legal + execução de contrato) no ROPA;
  minimização de tomador; consulta externa de CNPJ só com opt-in (ADR 0007);
  retenção de acervo/metadados/trilha definida por jurídico (CTN art. 173 e
  regras municipais) — o padrão 90 dias/5 anos do módulo de Arquivos **não**
  pode ser aplicado por analogia; conflito exclusão do titular × guarda fiscal
  exige parecer.
- **HSM/PSC [P1]:** preferir certificado em módulo criptográfico credenciado no
  ITI para centralizar a assinatura sem distribuir A1; enquanto isso, cofre
  AES-256-GCM/DPAPI e segregação por titular.

---

## 11. QA e critérios de saída

Nenhum caso abaixo foi executado neste estudo — todos estão **PENDENTE**.
"Verificado manualmente" sem artefato (log imutável, protocolo, hash) não conta.

| Fase | Suíte | Objetivo | Saída |
| --- | --- | --- | --- |
| F0 | PRÉ | ambiente, certificados de homologação, NTP (drift ≤ 1 s), XSD fixado | termo de prontidão |
| F1 | FIS | XSD v1.01, assinatura, campos obrigatórios, DPS × NFS-e | relatório fiscal |
| F2 | CON/CAR | corrida, idempotência, lease, isolamento, carga no simulador | relatório de concorrência |
| F3 | AUD | completude, ordem, hash chain, adulteração, correlação | relatório do verificador |
| F4 | HOM | SNNFS-e real em Produção Restrita (+ adaptador municipal) | protocolos/evidências |
| F5 | LOTE/REEM/LAY | exportação, reemissão, layout de pastas | manifest, ZIP, amostra de paths |
| F6 | FAL | timeout, retry, DLQ, recuperação, outbox | relatório de resiliência |
| F7 | RET/LGPD | retenção, legal hold, minimização, DPIA | relatório + DPIA |
| F8 | GATE | matriz de rastreabilidade, decisão | recomendação final |

**Casos bloqueantes (seleção):** duas emissões concorrentes do mesmo DPS →
exatamente uma nota; 5 requisições idênticas → 1 nota; timeout após aceite →
`HEAD /dps/{id}` recupera a chave e não duplica; `UPDATE`/`DELETE`/remoção da
última linha na trilha → sempre detectados/negados; emissão sem mandato
vigente → bloqueio antes de assinar; XML fora do XSD → rejeição local sem
consumir número; reemissão → 100% com vínculo e 0 dupla tributação; path
`DEPARTAMENTOS/.../COMPETENCIA/NFS-E N° número.pdf|xml` → 100% conforme, 0
traversal/colisão; isolamento entre prestadores → 0 vazamentos.

**Casos adicionais obrigatórios:**

- **FAL-007 (migração de leiaute em meio ao ciclo de vida):** nota autorizada
  sob leiaute X (v1.01 pré-NT 009) é consultada, cancelada ou substituída
  depois que o ambiente passa a usar leiaute Y (NT 009). Critério: o adaptador
  lê o XML antigo, extrai a chave e envia o evento no leiaute novo sem
  corromper `replaces_note_id`/vínculo; hashes dos dois XMLs preservados.
- **HOM-009 (procuração de terceiro):** 1 emissão homologada com **e-CNPJ do
  escritório como procurador** + procuração NFS-e vigente, com aceite
  explícito da SEFIN. Se rejeitada, abrir ADR de fallback (A1 do prestador por
  cliente) **antes** do piloto. Não basta "mandato existe no banco".
- **FIS-009 (omissão de IBS/CBS por competência):** para competência fora da
  obrigatoriedade vigente, o grupo pode ser omitido; para competência dentro
  dela, omissão é indevida. O validador local deve classificar os dois casos
  separadamente (Ato Conjunto 7/2026).
- **FIS-010 (CNPJ alfanumérico):** máscara/validação local aceita CNPJ com
  letras; XSD pós-julho/2026 valida o XML; CNPJ numérico antigo continua
  legível em notas do acervo.

**Gate:** GO exige 100% dos casos bloqueantes com evidência, 0 duplicidade, 0
gap não justificado, 100% de protocolos correlacionados, 0 dados de tomador em
logs/tela não autorizada. **NO-GO** se qualquer caso bloqueante falhar.

---

## 12. Plano de entrega

### P0 — bloqueantes (spike + fundação)

| ID | Ação | Critério de aceite |
| --- | --- | --- |
| P0-1 | **ADR fixando baseline** v1.01 + guia v1.3, endpoints, mTLS, mandato, ambiente | ADR aprovado |
| P0-1a | **Matriz de versões e gatilhos de upgrade:** XSD pós-julho/2026 (CNPJ alfanumérico, prod 10/08), NT 010 (19/10), procuração (31/10), NT 009 Releases 1–3 (**07/12/2026**, data definitiva) e Release 4 (**24/12/2026**), Ato 7/2026; `leiauteVersion`/`ntVersion`/`xsdPackageHash` no job e no snapshot; `suporta()` no gateway | Matriz publicada em `docs/adr/`; validador local troca de XSD por competência sem editar código; ADR 0012 versionado; regra de chave de acesso do Release 3 isolada em política |
| P0-2 | **Spike de homologação** com A1 real: mTLS + XMLDSig (SHA-256 a confirmar) + GZip/Base64 em `dpsXmlGZipB64`, HTTP/1.1, `tpAmb=2` em Produção Restrita, XSD pós-julho/2026 (CNPJ alfanumérico), parse de `idDps`/`chaveAcesso`/`nfseXmlGZipB64` | 1 NFS-e homologada com XML íntegro, chave de 50 dígitos, protocolo e trilha correlacionada; zero `E0006`/`E0717`; teste de emissão com leiaute NT 009 na restrita |
| P0-3 | **Mandato/representação** no cadastro + 5 portões + revogação na próxima request + **HOM-009** (e-CNPJ do escritório como procurador) | 0 emissões sem mandato vigente; `E0718` nunca por falha interna; **1 emissão homologada com certificado de procurador e aceite da SEFIN**; se rejeitada, ADR de fallback antes do piloto |
| P0-4 | **Fila, lease, numeração transacional e idempotência** | corrida de mesmo DPS → 1 nota; timeout → consulta antes de retry |
| P0-5 | **Trilha estendida** (campos §10) + `verifyChain()` bloqueante + outbox | adulteração detectada; 100% dos eventos com ator/mandato/correlação |
| P0-6 | **Validação local XSD + RN por competência** e snapshot do perfil, com matriz "disponibilização × obrigatoriedade" IBS/CBS (Ato 7/2026) e CNPJ alfanumérico | 0 XML inválido enviado; omissão permitida ≠ omissão indevida; snapshot imutável na nota |
| P0-7 | **Armazenamento canônico** e PDF local **NT 008 v1.02** (adequação até 03/08/2026; API ADN v1.0 desativada em 10/08) | 100% dos paths conforme; XML byte-idêntico ao recebido; PDF gerado localmente |
| P0-8 | **Parecer jurídico/AC ⚠** sobre procuração, "acesso intermediado", retenção e LGPD | parecer registrado; saída de go/no-go jurídico |

### P1 — piloto

- Perfis de serviço versionados, cadastro de tomadores e emissão rápida com UX
  completa; revogação visível; estados e erros acionáveis.
- Reemissão por substituição (padrão) + modo nova nota com aprovação.
- Exportação em lote com checkpoint e manifest.
- Lease de certificado, rate limit, circuit breaker, DLQ e dashboard de recurso.
- Reconciliação diária `GET /dps/{id}` / `GET /DFe/{NSU}` (ADN).
- **Revalidar cronograma IBS/CBS com o Ato Conjunto 7/2026 antes do piloto**;
  teste FIS-009 (grupo preenchido só quando a competência estiver na
  obrigatoriedade vigente; omissão permitida vs. indevida).
- **Trava de backend para ME/EPP do Simples** no portão de negócio
  (`regimeTributario + competencia >= 2026-11 ⇒ Nacional`).
- **Manifestação do tomador/NFS-e Via (NT 010)** como canal de interação e
  estado na listagem — não apenas evento `202201`/`203202`.
- **Progressive disclosure de campos por atividade** (obra, evento, comércio
  exterior, IBS/CBS, reembolso) com sugestão contextual a partir do `cTribNac`
  e validação por grupo (protótipo em `.preview/nfse-prototipo.html`).
- **FAL-007:** nota emitida sob v1.01 consultada/cancelada após migração para
  NT 009 — leitura retrocompatível e eventos no leiaute novo.
- E2E com 2 estações e teste de carga no simulador; migração para HSM/PSC.

### P2 — endurecimento

- WORM/object lock para trilha e acervo; assinatura de lote da trilha;
  monitoramento de anomalias; runbook de incidente; rollout por flag
  (`nfse.emission.enabled` por cliente/município).

### ADRs propostos (numerar a partir de 0011)

| ADR | Decisão |
| --- | --- |
| 0011 | Módulo NFS-e no Main, local-only; renderer só IPC |
| 0012 | Porta `NfseGateway` com adaptadores (Sefin Nacional / municipal), leiaute versionado |
| 0013 | Fila persistente com lease, idempotência e consulta pré-retry |
| 0014 | Tenant = prestador; tomador filho; perfil versionado por competência com snapshot |
| 0015 | Numeração transacional sem reutilização; reemissão = DPS substitutiva + evento `105102` |
| 0016 | Caminho canônico `DEPARTAMENTOS/FISCAL/NFS-e/ANO/COMPETENCIA/NFS-E N° número`, PDF local NT 008, XML fiscal |
| 0017 | Fail-closed e auditoria bloqueante; sem "modo livre" de certificado |

---

## 13. Decisões em aberto (antes de fechar o ADR 0012)

1. **Backend alvo:** Sefin Nacional oficial, API municipal conveniada (ex.:
   SpeedGov, já presente no cadastro de portais) ou ambos com seleção por
   cliente?
2. **Modelo de certificado:** A1 do próprio prestador no cofre, e-CNPJ do
   escritório com procuração eletrônica NFS-e por cliente, ou HSM/PSC? As
   procurações já estão outorgadas?
3. **Quantos operadores/estações e qual o pico real de notas por
   cliente/competência?** (define teto da fila e rate limit)
4. **Política de reemissão do negócio:** substituição sempre obrigatória? Há
   fluxo legítimo de "copiar como nova nota"? Qual o prazo municipal?
5. **PDF:** gerador local conforme NT 008 é aceito pelo escritório/tomadores,
   ou existe provedor terceiro contratado?
6. **Retenção ⚠:** prazos para XML, PDF, metadados e trilha — parecer jurídico
   e AC.
7. **Ambiente:** existe credencial/certificado de Produção Restrita para o
   spike P0-2?
8. **Municípios da carteira:** quais já aderiram ao Emissor Nacional e quais
   ainda exigem portal/webservice próprio?

Enquanto não respondidas, o desenho assume: **Sefin Nacional oficial com
adaptador municipal opcional, A1/procuração no cofre, uma estação com fila
local, substituição fiscal como padrão.**

---

## 14. Fontes

**Oficiais**
- [Manual do Contribuinte — Emissor Público v1.0 (17/03/2025)](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/manual-contribuintes-emissor-publico-api-snnfse-v1.0-20250317.pdf)
- [Documentação Atual (Produção)](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual) — Anexos I/II, XSD v1.01, manuais v1.2/v1.3
- [Guia do Emissor Público Nacional Web v1.3](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/guia-emissor-publico-nacional-web-snnfse-ern-v1.3-20261031.pdf)
- [Manual dos Municípios — API v1.0](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/manual-municipios-emissor-publico-api-snnfse-v1.0-20250317.pdf)
- [Manual ADN Contribuintes v1.1](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/manual-contribuintes-api-adn-snnfse-v1-1-20261103.pdf)
- [APIs — Produção Restrita e Produção](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao)
- [Perguntas Frequentes da NFS-e v1.5](https://www.gov.br/nfse/pt-br/perguntas-frequentes)
- [Manual Integrado SNNFS-e v1.00.02](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/leiaute-e-esquemas-antigos/manualintegradosnnfse_v1-00-02-producao.pdf) (item 16.6 — OAuth de usuário; 6.1 — mTLS)
- [LC 214/2025, art. 62](https://www.planalto.gov.br/ccivil_03/leis/lcp/lcp214.htm) · [Decreto 12.955/2026](https://www.planalto.gov.br/ccivil_03/_ato2023-2026/2026/decreto/d12955.htm)
- [Cronograma RFB/CGIBS — reforma tributária](https://www.gov.br/receitafederal/pt-br/acesso-a-informacao/acoes-e-programas/reforma-tributaria-do-consumo/orientacoes-da-reforma-tributaria/cronograma)
- [ABRASF — fim das atualizações do modelo ABRASF (14/08/2025)](https://abrasf.org.br/comunicacao/noticias/nova-fase-nfs-e-adesao-ao-modelo-nacional-encerra-atualizacoes-do-modelo-abrasf)
- [Diretrizes Simples Nacional (29/10/2026)](https://www.gov.br/nfse/pt-br/noticias/nfs-e-informa-diretrizes-sobre-a-obrigatoriedade-da-emissao-da-nfs-e-nacional-para-optantes-do-simples-nacional)
- [Atualizações e Implantações](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/atualizacoes-e-implantacoes) — CNPJ alfanumérico (10/08), desativação da API DANFSe ADN v1.0, marcos NT 009
- [NT 008 — 1ª prorrogação](https://www.gov.br/nfse/pt-br/noticias/se-cgnfs-e-prorroga-o-prazo-para-adequacao-ao-novo-leiaute-do-danfse) · [NT 008 — 2ª prorrogação, 03/08/2026](https://www.gov.br/nfse/pt-br/noticias/danfse-novos-ajustes-de-leiaute-e-prorrogacao-do-prazo-para-adequacao) · [NT 008 v1.02 (14/07/2026)](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/nt-008-se-cgnfse-danfse-20260714-v1-02.pdf)
- [NT 009 v1.01](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/nota-tecnica-009-se-cgnfs-e-v-1-01.pdf) · [Cronograma oficial das Releases (27/11/2026)](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/atualizacoes-e-implantacoes/cronograma-das-releases-da-nota-tecnica-009) · [Release 1](https://www.gov.br/nfse/pt-br/noticias/cgnfs-e-informa-disponibilizadas-no-ambiente-de-testes-o-release-1-das-evolucoes-da-nota-tecnica-009) · [Release 2](https://www.gov.br/nfse/pt-br/noticias/cgnfs-e-informa-disponibilizado-no-ambiente-de-testes-o-release-2-das-evolucoes-da-nota-tecnica-009)
- [NT 010 em produção (19/10/2026)](https://www.gov.br/nfse/pt-br/noticias/disponibilizadas-em-producao-as-evolucoes-da-nota-tecnica-010-da-nfs-e-via)
- [Ato Conjunto RFB/CGIBS nº 7/2026 — novo cronograma](https://www.gov.br/nfse/pt-br/noticias/cgnfs-e-informa-ato-conjunto-rfb-cgibs-no-7-2026-atualiza-o-cronograma-de-obrigatoriedade-de-emissao-da-nfs-e-para-ibs-e-cbs) · [PDF do ato](https://cgibs.gov.br/upload/arquivos/202611/13061456-ato-conjunto-7-rfb-cgibs-alteracao-ato-4.pdf)
- [Resolução CGSN 191/2026 — Simples Nacional](https://www.gov.br/nfse/pt-br/noticias/comite-gestor-do-simples-nacional-prorroga-a-obrigatoriedade-de-emissao-de-notas-fiscais-de-servico-pelo-emissor-nacional-da-nfs-e)
- [Swagger Sefin Nacional](https://sefin.nfse.gov.br/SefinNacional/docs/index) · [Swagger ADN](https://adn.nfse.gov.br/contribuintes/docs/index.html)
- [Portal de Serviços da RFB (procurações)](https://servicos.receitafederal.gov.br/) · [ITI — certificado digital](https://www.gov.br/iti/pt-br/assuntos/certificado-digital)

**Repositório**
- `docs/AVALIACAO_PROPOSTA_SISTEMA.md` (metodologia multiagente e convenção
  adotada), `docs/ARQUITETURA_PASTAS_CLIENTES.md`, `docs/adr/0001–0010`,
  `docs/SECURITY.md`, `docs/PRIVACY.md`.

**Não normativas (usadas só como sinal, exigem confirmação):** espelho do
Swagger da Sefin em GitHub, FAQ replicado por integradores, artigos sobre
procuração eletrônica RFB 00233 — citadas pelos agentes, **não** usadas como
base de decisão sem validação no Swagger/FAQ oficiais.
