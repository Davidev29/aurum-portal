# Estudo 03 — Produção Restrita / Homologação NFS-e Nacional

> **Documento histórico.** Estudo datado de 3 de dezembro de 2026. A emissão de NFS-e foi
> descontinuada e removida do código ([ADR 0019](../../adr/0019-nfse-somente-coleta.md)); hoje o
> módulo NFS-e faz somente coleta de documentos do ADN Contribuintes. Este texto não descreve o
> escopo atual; consulte [Módulo NFS-e](../../../knowledge/nfse.md) para o presente.

- **Data:** 2026-12-03
- **Escopo:** documentação oficial de Produção Restrita (homologação/testes) do Portal Nacional NFS-e e comparação com o suporte atual do repositório `C:\Users\david\OneDrive\Documentos\MULTI-GOV`.
- **Método:** leitura das páginas oficiais gov.br capturadas em 2026-12-03; inspeção estática do código NFS-e no repositório. Não houve execução contra endpoint real nesta análise.
- **Limite:** as páginas oficiais publicam guias, manuais, anexos, XSD e URLs de documentação Swagger; regras detalhadas de payload/códigos de erro ficam nos PDFs/XLSX/Swagger. Onde o conteúdo não foi extraível por webfetch (PDF/XLSX), o relatório registra o artefato, versão, data e URL, sem inferir conteúdo interno.

## Resumo executivo

A Produção Restrita é o ambiente oficial de homologação/testes do Sistema Nacional NFS-e, com layout que já inclui grupos IBSCBS. A página oficial de Produção Restrita foi atualizada em **25/11/2026** e aponta para NT SE/CGNFS-e nº 009, Anexos I/II/B/C e pacote XSD de **24/11/2026**, além de guias/manuais com datas de nov/2026. Isso indica que a homologação está à frente ou pelo menos alinhada ao ciclo RTC/IBSCBS, e deve ser tratada como pré-requisito obrigatório antes de produção.

O repositório já possui base técnica relevante para homologação: ambientes SEFIN/ADN configurados (`producao` e `homologacao`), adapter com mTLS injetável, modo simulado explícito em homologação sem certificado, fail-closed em produção sem transporte, assinatura XMLDSig enveloped (real com PFX do cofre; simulada explícita só em homologação), builder DPS com `NFSE_VERSIONS` fixadas, validações de schema/domínio, idempotência por job, sincronização de sequência com portal, armazenamento canônico fail-closed e dupla trava para produção (`nfseRealTransportEnabled` + `nfseProductionEnabled`).

Os principais gaps para piloto real em Produção Restrita não são "falta de endpoint", mas **prontidão operacional e cobertura de integração real**: flags default desligadas; transporte real depende de certificado/PFX no cofre e resolução por chamada; IPCs auxiliares (`cancelar`, `registrarEvento`, `consultarDps`, `verificarStatus`) usam gateway de homologação sem `certificateId` e sem ambiente informado pelo contrato; `nfse:status` reporta `simulado: true` fixo; `reemitir` usa gateway homologação hardcoded e não resolve mTLS; XSD/NT/anexos estão versionados em código como `v1.01-20260209`/NT 009 v1.02, enquanto a Produção Restrita publica XSD/Anexo I 20261124 e Anexo II 20261020 — é necessário confirmar compatibilidade de leiaute antes do piloto; não há evidência nesta inspeção de teste end-to-end executado contra `sefin.producaorestrita.nfse.gov.br` com certificado de teste.

## Inventário — documentação oficial

### 1. Produção Restrita (homologação/testes)

Fonte: `https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita` (capturada 2026-12-03). Título: "Documentação Técnica (Homologação/testes)". Descrição: "Documentação Técnica da NFS-e: ambiente de homologação/testes (layout com grupos IBSCBS)". Publicado em 10/12/2025 19h42, atualizado em 25/11/2026 15h59.

| Categoria | Artefato | Versão/data no nome/URL | URL |
|---|---|---|---|
| Guia | Guia para Utilização do Módulo de Apuração Nacional | v1.00, 08abr2026 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/guia-utilizacao-do-man-v1-00-08abr2026.pdf |
| Guia | Guia do Emissor Público Nacional Web (com formulário IBS/CBS) | v1.4, 20261124 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/prod-res-guia-emissor-publico-nacional-web-snnfse-ern-v1-4-20261124.pdf |
| Guia | Guia do Painel Administrativo Municipal | v1.4, 20261123 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/prod-res-guia-painel-administrativo-municipal-snnfse-v1-4-20261123.pdf |
| Manual | Manual dos Municípios API ADN | v2.1, 20261123 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/prod-res-manual-municipios-apis-adn-snnfse-v2-1-20261123.pdf |
| Manual | Manual dos Municípios API Emissor Público | v1.2, 20261123 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/prod-res-manual-municipios-emissor-publico-api-snnfse-v1-2-20261123.pdf |
| NT | Nota Técnica SE/CGNFS-e nº 009 | v1.01 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/nota-tecnica-009-se-cgnfse-v-1-01.pdf |
| Anexo I | SEFIN ADN DPS NFSe SNNFSe Produção Restrita | v1.01, 20261124 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/anexo_i-sefin_adn-dps_nfse-snnfse_prodrest-v1-01-20261124.xlsx |
| Anexo II | SEFIN ADN PEDREGEVT EVT SNNFSe Produção Restrita | v1.01, 20261020 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/anexo_ii-sefin_adn-pedregevt_evt-snnfse_prodrest-v1-01-20261020.xlsx |
| Anexo B | NBS2 Lista de Serviços Nacional SNNFSe Produção Restrita | v1.01, 20260122 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/anexo_b-nbs2-lista_servico_nacional-snnfse-prodrest-v1-01-20260122.xlsx |
| Anexo C | IndOp IBSCBS SNNFSe Produção Restrita | v1.01, 20260122; página indica referência ao "AnexoVII-IndOp_IBSCBS_V1.00.00" publicado na seção RTC | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/anexo_c-indop_ibscbs-snnfse-prodrest-v1-01-20260122.xlsx |
| XSD | Esquemas XSD Produção Restrita | 20261124 | https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/esquemas-xsd-producao-restrita-20261124.zip |

### 2. APIs — Produção Restrita e Produção

Fonte: `https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao` (capturada 2026-12-03). Publicado em 01/10/2025 16h50, atualizado em 20/08/2026 12h05.

| Serviço | Produção Restrita | Produção |
|---|---|---|
| CNC | https://adn.producaorestrita.nfse.gov.br/cnc/docs/index.html | https://adn.nfse.gov.br/cnc/docs/index.html |
| CNC Município | https://adn.producaorestrita.nfse.gov.br/cnc/municipio/docs/index.html | https://adn.nfse.gov.br/cnc/municipio/docs/index.html |
| CNC Consulta | https://adn.producaorestrita.nfse.gov.br/cnc/consulta/docs/index.html | https://adn.nfse.gov.br/cnc/consulta/docs/index.html |
| ADN | https://adn.producaorestrita.nfse.gov.br/docs/index.html | https://adn.nfse.gov.br/docs/index.html |
| ADN Municípios | https://adn.producaorestrita.nfse.gov.br/municipios/docs/index.html | https://adn.nfse.gov.br/municipios/docs/index.html |
| ADN Contribuintes | https://adn.producaorestrita.nfse.gov.br/contribuintes/docs/index.html | https://adn.nfse.gov.br/contribuintes/docs/index.html |
| Parâmetros Municipais | https://adn.producaorestrita.nfse.gov.br/parametrizacao/docs/index.html | https://adn.nfse.gov.br/parametrizacao/docs/index.html |
| DANFSE | https://adn.producaorestrita.nfse.gov.br/danfse/docs/index.html | https://adn.nfse.gov.br/danfse/docs/index.html |
| SEFIN Nacional | https://sefin.producaorestrita.nfse.gov.br/API/SefinNacional/docs/index | https://sefin.nfse.gov.br/SefinNacional/docs/index |
| Painel Administrativo Municipal | https://www.producaorestrita.nfse.gov.br/PainelMunicipal/Login?ReturnUrl=%2fPainelMunicipal (link exibido na página; o HTML capturado mostra href inconsistente para SEFIN em algumas células — validar no browser antes de automação) | https://www.nfse.gov.br/PainelMunicipal/Login?ReturnUrl=%2fPainelMunicipal (idem observação de href capturado) |

**Observação factual:** a URL de documentação SEFIN em Produção Restrita inclui `/API/SefinNacional/docs/index`, enquanto a de Produção inclui `/SefinNacional/docs/index`. O código atual usa bases `https://sefin.producaorestrita.nfse.gov.br` e `https://sefin.nfse.gov.br` com paths `/SefinNacional/...` (`sefin-adapter.ts`). A diferença de `/API/` na URL de *docs* deve ser confirmada no Swagger real antes de alterar paths de runtime.

### 3. Documentação Atual (Produção) — referência de comparação

Fonte: `https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual` (capturada 2026-12-03). Publicado em 10/12/2025 20h15, atualizado em 25/11/2026 17h26.

| Artefato | Produção | Produção Restrita | Diferença observada |
|---|---|---|---|
| XSD | `NFSe-ESQUEMAS_XSD-v1.01` (09/02/2026) | `Esquemas XSD Produção Restrita 20261124` | Prod restrita mais recente (20261124 > 20260209). |
| Anexo I DPS/NFSe | v1.01 (09/02/2026) | v1.01 (20261124) | Prod restrita mais recente. |
| Anexo II Eventos | v1.01 (22/01/2026) | v1.01 (20261020) | Prod restrita mais recente. |
| Anexo B NBS/Serviço | v1.01 (22/01/2026) | v1.01 (20260122) | Mesma data-base observada no nome. |
| Anexo C IndOp IBSCBS | v1.01 | v1.01 (20260122) | Nomes/embalagem diferentes; validar conteúdo. |
| Guia Emissor Web | v1.3 (20261031) | v1.4 (20261124) | Prod restrita mais recente. |
| Guia Painel Adm Municipal | v1.2 (20251001) | v1.4 (20261123) | Prod restrita mais recente. |
| Manual Municípios ADN | v2.0 (20251125) | v2.1 (20261123) | Prod restrita mais recente. |
| Manual Municípios Emissor Público | v1.0 (20250317) | v1.2 (20261123) | Prod restrita mais recente. |
| NT 009 | linkada na seção RTC | linkada na página de prod restrita | Ambos apontam para NT 009; confirmar mesma versão efetiva antes do piloto. |

**Implicação:** Produção Restrita não pode ser tratada como "cópia atrasada" da produção. Ela é ambiente de testes e pode carregar leiautes/guias mais novos. O piloto deve validar contra o pacote de Produção Restrita vigente, não apenas contra o pacote de produção.

## Comparação — documentação oficial x suporte atual

| Exigência / área oficial | Evidência no código | Situação | Observações |
|---|---|---|---|
| Ambientes separados produção/homologação | `SEFIN_ENVIRONMENTS.producao/homologacao` com SEFIN e ADN (`electron/main/nfse/infrastructure/sefin-adapter.ts:7-16`) | **Atende (base)** | Bases corretas para SEFIN/ADN. Falta cobertura explícita de CNC/Parametrização/DANFSE como clientes tipados, se forem usados no piloto. |
| mTLS com certificado ICP-Brasil | `createMtlsFetch` usa `https.Agent` com `pfx`, `passphrase`, `rejectUnauthorized: true`, `minVersion: TLSv1.2` (`mtls-transport.ts:86-96`); `resolveRealTransportFetch` abre PFX/senha do cofre (`sefin-adapter.ts:425-461`) | **Atende parcialmente** | Implementação existe. Depende de `nfseRealTransportEnabled=true`, certificado com PFX/senha no cofre e `certificateId` resolvido. Sem PFX, retorna `undefined`. |
| Fail-closed em produção sem transporte | `ensureTransport` lança `UNAVAILABLE` se `!fetchImpl && ambiente==='producao'` (`sefin-adapter.ts:135-144`); emissão bloqueia produção se flags não estiverem ligadas (`emission-service.ts:139-148`) | **Atende** | Boa proteção contra uso acidental. |
| Simulado explícito em homologação | Sem `fetchImpl`, `request` retorna `simulado: true` com `SIM-PROT-*`/`SIM-CHAVE-*` (`sefin-adapter.ts:152-166`); emissão rejeita resposta simulada em produção (`emission-service.ts:415-421`) | **Atende, com ressalva** | Simulado é útil para dev, mas perigoso se confundido com integração real. `nfse:status` retorna `simulado: true` fixo (`handlers.ts:557-569`) — não reflete estado real. |
| XMLDSig na DPS | `signDpsXml` exige certificado, valida `<infDPS>`, usa signer real; em produção sem signer falha; em homolog sem signer gera assinatura simulada marcada (`vault-signer.ts:16-56`); `xml-dsig.ts` implementa enveloped RSA-SHA256, exc-c14n, SHA-256, referência por `Id`, anti-wrapping na verificação (`xml-dsig.ts:107-186`) | **Atende parcialmente** | Caminho real existe. Precisa prova com certificado de teste/homologação emitindo DPS real no portal de Produção Restrita. |
| Layout DPS com grupos IBSCBS | `NFSE_VERSIONS` inclui leiaute 1.01, NT 009 v1.02, Anexo VI v1.04.02, Anexo VII v1.03.00, XSD v1.01-20260209 (`dps-builder.ts:3-10`); `buildDpsXml` inclui `prest`, `toma`, `serv`, `valores`, `IBSCBS`, `obra`, `obs` (`dps-builder.ts:82-112`); `validateDpsXmlStructure` checa tags essenciais (`dps-builder.ts:114-140`) | **Atende parcialmente** | Há builder e validação estrutural mínima. Não há evidência de validação contra pacote XSD de Produção Restrita 20261124; versão hardcoded aponta para 20260209. |
| Idempotência / não duplicar emissão | Job criado antes de alocar/enviar; idempotencyKey UUID; consulta DPS pré-envio; conflito se DPS existe; job concluído/falho com tratamento (`emission-service.ts:221-520`) | **Atende parcialmente** | Bom desenho. Necessita teste de crash/retry real contra Produção Restrita e verificação de comportamento do portal para mesma chave/idempotency. |
| Sincronização de numeração/NSU | `consultarSequencia` implementado no adapter; emissão tenta alinhar antes de alocar (`emission-service.ts:240-278`, `sefin-adapter.ts:318-362`) | **Atende parcialmente** | Depende de endpoint real `/SefinNacional/sequencia?serie=...` existir conforme esperado; confirmar no Swagger de Produção Restrita. |
| Eventos (cancelamento/substituição/etc.) | Adapter tem `cancelar` e `registrarEvento`; `reemitir` registra `105102` (`sefin-adapter.ts:239-259`, `emission-service.ts:593-629`) | **Gap** | `reemitir` usa `createGateway('homologacao')` hardcoded, sem mTLS/certificado; handlers `cancelar/registrarEvento/consultarDps/verificarStatus` usam `homologGateway` com `certificateId: null` (`handlers.ts:103-113,328-350,571-580`). Não há seleção de ambiente por nota/tenant nesses IPCs. |
| Consulta de status | `status-worker.ts` consulta status, normaliza, atualiza nota e audita; tem guarda de módulo/cofre e trava dupla de produção (`status-worker.ts:47-160`) | **Gap parcial** | Worker não resolve `certificateId` por nota; sem `certificateId` real, `resolveRealTransportFetch` retorna `undefined` e operação fica simulada/fail-closed conforme ambiente. Comentário no código reconhece GAP F0+2. |
| Armazenamento canônico/auditoria | Emissão grava XML/PDF canônicos; falha de storage marca `falha_armazenamento` e lança fail-closed (`emission-service.ts:460-493`); auditoria em emissão/rejeição/eventos | **Atende** | Alinhado com postura fail-closed. Confirmar política de retenção/hash-chain conforme ADRs operacionais. |
| Configuração por ambiente/flags | `nfseModuleEnabled`, `nfseRealTransportEnabled`, `nfseProductionEnabled` em settings; defaults `true,false,false` (`shared/settings.ts:65-71`) | **Atende parcialmente** | Defaults seguros para produção, mas piloto em Produção Restrita exige habilitar `nfseRealTransportEnabled` conscientemente e ter UX clara de "simulado" vs "real homolog". |
| Catálogos/NT/RTC atuais | `NFSE_VERSIONS` fixa NT 009 v1.02, Anexo VI v1.04.02, Anexo VII v1.03.00, XSD v1.01-20260209 (`dps-builder.ts:3-10`) | **Gap de versionamento** | Prod restrita publica XSD 20261124 e anexos com datas mais recentes. Necessário mecanismo de seleção/validação por ambiente ou atualização controlada das constantes e testes de compatibilidade. |

## Checklist de prontidão — piloto Produção Restrita

Legenda: **GO** = evidência suficiente; **NO-GO** = bloqueador; **PENDENTE** = implementar/validar.

### A. Pré-requisitos legais e de acesso

| ID | Item | Critério de aceite | Evidência esperada | Status |
|---|---|---|---|---|
| A1 | CNPJ/IM do prestador de teste | CNPJ válido, cadastro apto no ambiente de Produção Restrita, IM/cMun/UF preenchidos | Cadastro no tenant + confirmação no portal | PENDENTE |
| A2 | Certificado ICP-Brasil de teste | Certificado A1 de homologação/teste, senha conhecida, PFX importável no cofre | Thumbprint, validade, titular CNPJ | PENDENTE |
| A3 | Autorização/mandato | Mandato vigente para emissão por procurador, quando aplicável | Registro `RFB-NFSe/SEFIN-NACIONAL` válido no período | PENDENTE (código exige mandato: `resolveMandate`) |
| A4 | Acesso aos portais | Login funcional no Painel Municipal/Emissor Web de Produção Restrita para conferência manual | Captura/registro de acesso | PENDENTE |

### B. Pré-requisitos técnicos no sistema

| ID | Item | Critério de aceite | Evidência esperada | Status |
|---|---|---|---|---|
| B1 | Flags de ambiente | `nfseModuleEnabled=true`, `nfseRealTransportEnabled=true` somente no ambiente de teste controlado; `nfseProductionEnabled=false` | Dump de settings auditado | PENDENTE |
| B2 | Cofre desbloqueado e PFX utilizável | `resolveRealTransportFetch` retorna `fetch` para o `certificateId` do cliente | Teste unitário/integrado + log seguro sem segredo | PENDENTE |
| B3 | Cadastro fiscal do prestador | `cMun` IBGE 7 dígitos e UF válidos no tax settings; CNPJ no cliente | Emissão não falha na validação de prestador | PENDENTE |
| B4 | Versão de leiaute/XSD alinhada | DPS gerada compatível com XSD de Produção Restrita 20261124 ou decisão formal de compatibilidade | Validação XSD offline + aceite portal | NO-GO até validar |
| B5 | Certificado por chamada auxiliar | `cancelar`, `registrarEvento`, `consultarDps`, `verificarStatus`, `reemitir`, status-worker resolvem transporte real quando necessário | PR/código + teste | NO-GO |
| B6 | Ambiente explícito nas operações | Operações auxiliares não fixam homologação silenciosamente quando nota/contexto for produção/homolog | Contrato IPC/serviço revisado | NO-GO |
| B7 | Observabilidade | Logs sem PFX/senha/XML sensível indevido; auditoria registra `dpsId`, ambiente, thumbprint, protocolo/chave hash quando aplicável | Revisão de logs/audit | PENDENTE |

### C. Casos mínimos de piloto em Produção Restrita

| ID | Caso | Critério de aceite | Status |
|---|---|---|---|
| C1 | Emissão autorizada | DPS assinada via mTLS aceita; retorna protocolo/chave; nota persistida como `homologada`/autorizada conforme regra | PENDENTE |
| C2 | Consulta por DPS/chave | `consultarDps`/`consultarStatus` retornam dados coerentes do portal | PENDENTE |
| C3 | Rejeição de negócio | Erro do portal normalizado, nota marcada rejeitada, draft preservado para correção | PENDENTE |
| C4 | Idempotência | Reenvio da mesma intenção não duplica nota/número; conflito tratado | PENDENTE |
| C5 | Cancelamento/evento | Evento registrado no portal e refletido localmente | PENDENTE |
| C6 | DANFSe/XML canônico | XML/PDF armazenados, hash/paths corretos, falha de storage fail-closed | PENDENTE |
| C7 | Sequência/NSU | `consultarSequencia`/alinhamento não gera divergência de numeração | PENDENTE |
| C8 | Simulado x real | UI/telemetria distinguem claramente modo simulado de integração real | NO-GO (`nfse:status` simulado fixo) |

## Gaps, ações e prioridade

| Prioridade | Gap | Impacto | Ação recomendada | Evidência |
|---|---|---|---|---|
| P0 | Contratos auxiliares sem `certificateId`/ambiente e gateway homolog hardcoded | Cancelamento, evento, consulta, reemissão e polling podem não operar em mTLS real; risco de comportamento simulado ou falso negativo | Estender IPCs/serviços para receber `certificateId` e `ambiente` (ou resolver por nota/tenant), remover `homologGateway` fixo onde inadequado | `handlers.ts:103-113,328-350,571-580,593-629`; `status-worker.ts:29-76` |
| P0 | `nfse:status` reporta simulado fixo | Operador pode achar que está em simulação mesmo com transporte real, ou vice-versa | Calcular status a partir de settings, ambiente efetivo, disponibilidade de transporte e último resultado real | `handlers.ts:557-569` |
| P0 | Pacote XSD/Anexo de Produção Restrita mais novo que constantes do código | Risco de rejeição por divergência de leiaute | Baixar XSD 20261124, comparar com `NFSE_VERSIONS.xsdVersion/hash`, validar builder contra XSD offline e definir estratégia por ambiente | `dps-builder.ts:3-10`; página prod restrita |
| P1 | Prova de mTLS real apenas por spike/script, não evidência de emissão real | Não comprova autorização de DPS no portal | Executar piloto controlado em Produção Restrita com certificado de teste: emissão, consulta, evento, cancelamento, idempotência | `scripts/spike/nfse-mtls-probe.ts` prova handshake/HTTP, não emissão fiscal |
| P1 | Resolução de certificado para status-worker | Notas podem não ser verificadas em transporte real | Resolver certificado por nota/cliente/mandato; registrar GAP fechado com teste | `status-worker.ts` comentário GAP F0+2 |
| P1 | Diferença de URL docs SEFIN (`/API/...`) | Possível confusão ao configurar/diagnosticar endpoints | Confirmar no Swagger real os paths de runtime; documentar separação entre URL de docs e URL de API | APIs page vs `sefin-adapter.ts:216-260,271-376` |
| P2 | Cobertura de parametrização municipal/ADN/CNC/DANFSE | Piloto restrito pode exigir consultas além de emissão | Mapear casos de uso do piloto e implementar clientes somente para endpoints necessários, com mTLS e auditoria | APIs page lista endpoints; código foca SEFIN |
| P2 | Catálogos e NTs hardcoded | Manutenção manual pode atrasar conformidade | Criar rotina de verificação de versões (manifesto, hash, data de captura) e alerta | `NFSE_VERSIONS`, docs oficiais atualizadas em 25/11/2026 |

## Recomendações para execução do piloto

1. **Congelar escopo do piloto:** 1 CNPJ de teste, 1 certificado A1 de teste, 1 série, 1 município, poucos cenários (autorizada, rejeitada, consulta, cancelamento/substituição se aplicável).
2. **Usar apenas Produção Restrita:** manter `nfseProductionEnabled=false`; habilitar `nfseRealTransportEnabled=true` somente no ambiente de teste.
3. **Validar pacote documental antes do código:** baixar XSD 20261124, Anexo I 20261124, Anexo II 20261020 e NT 009; comparar com o que o builder gera.
4. **Executar smoke técnico:** `nfse-mtls-probe` com PFX de teste; depois emissão real de homologação; registrar protocolo/chave/erros.
5. **Critério de saída do piloto:** todos os itens C1-C8 com evidência, sem uso de resposta simulada, sem `certificateId` nulo em operações reais, e com reconciliação portal x base local.

## Fontes

Fontes oficiais (capturadas em 2026-12-03):

- Produção Restrita (homologação/testes): https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita
- APIs - Prod. Restrita e Produção: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao
- Documentação Atual (Produção): https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual
- NT 009 (link publicado na página de Produção Restrita): https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/nota-tecnica-009-se-cgnfse-v-1-01.pdf

Fontes internas (inspeção estática em 2026-12-03):

- `electron/main/nfse/infrastructure/sefin-adapter.ts`
- `electron/main/nfse/infrastructure/mtls-transport.ts`
- `electron/main/nfse/infrastructure/xml-dsig.ts`
- `electron/main/nfse/infrastructure/vault-signer.ts`
- `electron/main/nfse/infrastructure/dps-builder.ts`
- `electron/main/nfse/application/emission-service.ts`
- `electron/main/nfse/application/status-worker.ts`
- `electron/main/nfse/application/queue-runner.ts`
- `electron/main/nfse/handlers.ts`
- `electron/main/nfse/domain/emitir-schema.ts`
- `electron/main/nfse/domain/validation-policy.ts`
- `electron/main/nfse/domain/mandate-policy.ts`
- `shared/settings.ts`
- `shared/contracts.ts`
- `scripts/spike/nfse-mtls-probe.ts`
- `docs/relatorio-auditoria-nfse-2026-12-02.md`
