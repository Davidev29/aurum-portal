# UX Spec: Módulo de Emissão de NFS-e (fluxo completo)

> **Documento histórico.** Registra a especificação de 2 de dezembro de 2026, quando a
> emissão de NFS-e ainda existia. A emissão foi removida do produto (ADR 0019) e o módulo
> hoje apenas coleta documentos. Consulte
> [Padrão atual do módulo NFS-e](../../docs/NFSE_PADRAO_ATUAL.md) para o presente.

> **Status**: In Design → em revisão pelo ux-review
> **Author**: Time de Design (ux-design) + dono do produto
> **Last Updated**: 02/dez/2026
> **Journey Phase(s)**: operação diária do escritório contábil — emissão de obrigação acessória
> **Platform Target**: Windows 10/11 x64 · Electron 45 · teclado + mouse (touch: N/A)
> **Template**: UX Spec (adaptado de software — "Player" = operador fiscal)
> **Design Brief**: ver `docs/ESTUDO_MODULO_NFSE_EMISSAO.md` §1 e o relatório do Time de Design

> Nota de adaptação: o template `/ux-design` vem do estúdio de jogos. Não há
> `design/gdd/game-concept.md` nem `design/player-journey.md` neste repositório;
> os papéis são interpretados como **operador** e **jornada de trabalho**. Os
> requisitos de UI que alimentam esta spec são o pedido do dono (perfis de
> serviço, tomadores, reemissão, exportação em lote, layout de pastas) e o
> estudo normativo multiagente (ADRs 0011–0017). A raiz `time-de-design`
> concentra as aprovações em direção (já fixada pelo `DESIGN.md`) e entrega;
> as seções foram autoradas em bloco e registradas, em vez de aprovadas uma a uma.

---

## Purpose & Operator Need

**Frase de propósito:** *O operador chega querendo emitir uma NFS-e válida para
um cliente habilitado, com o mínimo de digitação e sem precisar conhecer os
códigos fiscais.*

| Necessidade | O que acontece sem esta tela |
| --- | --- |
| Emitir com dados fiscais corretos (competência, tributação, tomador) | operador consulta leiaute/manual no gov.br e digita XML à mão |
| Reutilizar parametrização (perfil de serviço, tomador, regra municipal) | retrabalho e divergência entre notas do mesmo serviço |
| Corrigir uma nota sem gerar duplicidade | reemissão vira "nova nota" e cria passivo de ISS |
| Localizar e exportar o acervo por competência | procura manual em pastas, risco de PDF/XML defasados |

**Critério de sucesso da tela:** nota autorizada com **1 prévia**, **0 campos
fiscais digitados livremente** e **0 reenvio após timeout**.

---

## Operator Context on Arrival

- **Quando:** no início ou meio da rotina mensal do escritório, ao abrir a
  obrigação NFS-e de um cliente (competência corrente ou retroativa).
- **Estado emocional:** tempo-pressurado, mas cauteloso — erro de emissão tem
  consequência fiscal e jurídica. A interface deve ser **previsível e
  silenciosa**, com confirmação explícita antes de todo ato com efeito fiscal.
- **O que ele traz consigo:** cliente/prestador já selecionado no contexto das
  Obrigações, competência da matriz mensal e certificado vinculado no cofre.
- **Voluntário ou dirigido:** ambos. Pode vir de `Trabalho › Obrigações` (fluxo
  normal) ou de um alerta de nota falha/DLQ (fluxo de recuperação).
- **Premissa de segurança:** cofre desbloqueado e mandato vigente. Se faltar,
  a tela abre em modo **bloqueado** com motivo acionável (fail-closed), nunca
  com "modo livre".

---

## Navigation Position

```text
Acessos (/)
  └─ Trabalho
      └─ Obrigações (visão mensal)
          └─ Cliente × Obrigação: NFS-e        ← entrada principal
              ├─ Nova emissão (emissão rápida)
              ├─ Reemitir (substituição / nova)
              ├─ Tomadores
              ├─ Perfis de serviço
              ├─ Exportar lote
              └─ Auditoria / fila
```

Entradas alternativas: paleta `Ctrl+K` → "Emitir NFS-e"; fila de jobs →
"Corrigir"; notificação de rejeição → nota em `falha`.

Saídas: nota `CONCLUIDA` → listagem com PDF/XML canônicos; rascunho →
listagem; `DLQ` → fila; `Esc` → volta ao contexto anterior sem perder rascunho.

---

## Entry & Exit Points

| Entrada | Gatilho | Contexto carregado |
| --- | --- | --- |
| Obrigações › NFS-e | clique na obrigação do cliente | `clientId`, `competencia`, `setor`, `obrigacaoId` |
| `Ctrl+N` | teclado, em qualquer tela do módulo | contexto atual ou último cliente usado |
| Paleta `Ctrl+K` | busca "emitir nfs-e" | idem |
| Fila/DLQ | "Corrigir" | `jobId`, payload, código de erro |
| Reemissão | "Reemitir" na nota | `sourceNoteId`, snapshot congelado |

| Saída | Gatilho | Observação |
| --- | --- | --- |
| Listagem | emissão concluída / `Esc` / "Salvar rascunho" | rascunho preservado |
| Prévia fiscal | `Enter` no formulário | modal; `Ctrl+Enter` confirma |
| Fila | `Ctrl+Enter` na prévia | status real vem do job, não do disco |
| Acervo | clique em PDF/XML | abre via explorador local, nunca link público |
| Auditoria | "Ver trilha" | eventos `nfse.*` redigidos |

---

## Layout Specification

### Information Hierarchy

1. **Em nome de quem** (prestador) e **para quem** (tomador) — representação explícita.
2. **Competência da nota** — determina regras, versão do perfil e pasta.
3. **Serviço e códigos fiscais sugeridos** — o que o operador não deve digitar.
4. **Valores e retenções** — conferência antes do envio.
5. **Estado da emissão** — rascunho/processando/emitida/falha/substituída.
6. **Origem dos dados** — catálogo, vigência e hash do snapshot.

### Layout Zones — Emissão rápida (primary screen)

```text
┌──────────────────────────────────────────────────────────────────────────────────┐
│ NFS-e · Nova emissão                         [Ctrl+S Salvar rascunho] [Esc]      │
├──────────────────────────────────────────────────────────────────────────────────┤
│ ① CONTEXTO                                                                      │
│ Cliente [Alfa Ltda ▾]  Município emissor [3550308 - São Paulo/SP ▾]              │
│ Competência [12/2026 ▾]  Certificado [***1234 · e-CNPJ ▾]  Ambiente [Produção]   │
│ ℹ Você emite em nome de Alfa Ltda. Ação registrada com seu usuário e horário.    │
├──────────────────────────────────────────────────────────────────────────────────┤
│ ② TOMADOR                              [Buscar nome / documento       /] [+ Novo]│
│ Beta SA · 12.345.678/0001-90 · IM 12345 · São Paulo/SP          [Alterar]       │
│ CEP [01310-100] [Buscar CEP] ⋯ preenchido por consulta opt-in, confirme os campos│
├──────────────────────────────────────────────────────────────────────────────────┤
│ ③ SERVIÇO (perfil vigente na competência)                                       │
│ Perfil [Consultoria fiscal · v3 · vigente desde 01/10/2026 ▾] [Personalizar]    │
│ cTribNac [01.02.99  Consultoria...        ▾]  cTribMun [0012 · 5,00% ▾]          │
│ NBS      [01.02.99  Serviços de consultoria ▾]  cIndOp [IND-01 ▾]                │
│ CST [00 ▾] cClassTrib [000001 ▾]   (grupo IBS/CBS aparece só se obrigatório)     │
│ Descrição [Assessoria tributária mensal — competência 12/2026             ]     │
├──────────────────────────────────────────────────────────────────────────────────┤
│ ④ VALORES                                                                       │
│ Serviço [10.000,00]  Desc. incond. [0,00]  Dedução [0,00]  ISS [500,00]         │
│ Ret. ISS [500,00] INSS [0,00] IRRF [0,00]  IBS/CBS [omitido · não obrigatório]   │
│ Total da nota [10.000,00]                                                       │
├──────────────────────────────────────────────────────────────────────────────────┤
│ ℹ Catálogo congelado: Anexo B v1.01 · parâmetros SP em 12/2026 · hash a1b2c3d4   │
│                                   [Cancelar]  [Prévia fiscal ↵]                 │
└──────────────────────────────────────────────────────────────────────────────────┘
```

Zonas: cabeçalho fixo (`.pv-glass`), corpo rolável, barra de ações fixa no
rodapé do card. Painel de sugestões aparece **abaixo do campo**, não em modal —
o operador nunca perde o contexto do formulário.

### Outras telas (wireframes resumidos)

| Tela | Estrutura |
| --- | --- |
| **Listagem NFS-e** | filtros (competência, setor, cliente, estado, perfil) + visões salvas + tabela densa: NF, cliente, tomador (mascarado), competência, estado, ações PDF/XML/reemitir. Totalizador de quantidade/valor. |
| **Perfis de serviço** | lista à esquerda (município/slug/status) · editor à direita com versões; "Publicar v4" cria nova versão; "Notas já emitidas mantêm v3". |
| **Tomadores** | busca + cards de documento/ nome / município; cadastro inline; botão de consulta externa desligado por padrão. |
| **Reemissão** | dados congelados da original → ajustes; rádio "Substitui a NF 128" (padrão) / "Nova nota" (justificativa + aprovação); diff destacado. |
| **Exportação em lote** | seleção + contagem, formato PDF/XML/AMBOS, ZIP por competência, progresso determinado e lista de falhas com retry parcial. |
| **Dashboard da fila** | resource usage (certificado, perfil, fila, tentativas) — sem valores/CPF/CNPJ; apenas administradores com política aprovada. |

### Component Inventory

| Zona | Componentes (existente / novo) |
| --- | --- |
| Cabeçalho | `PageHeader`, `Button` secondary/ghost, atalhos |
| Contexto | `Select` (cliente, município, certificado, ambiente), `MonthPicker` **(novo)**, banner de representação |
| Tomador | `Combobox` de busca **(novo)**, `Input` documento com máscara alfanumérica, `Button` "Buscar CEP", `Dialog` de confirmação de diff |
| Serviço | `ComboboxCatalogo` **(novo)** para `cTribNac`/`cTribMun`/NBS/`cIndOp`/CST/`cClassTrib`, `Input` descrição, chip de vigência |
| Valores | `Input` monetário com `pv-num`, `Badge` de retenção, resumo calculado |
| Prévia | `Dialog` (Radix) com tabela campo→valor, `Button` "Emitir (Ctrl+Enter)" |
| Fila | `Badge`/`Alert` semânticos, `Progress`, `aria-live` |

### Field Specification (sugestões) — núcleo do pedido

| Campo | Tipo / origem | Comportamento da sugestão | Validação local | Privacidade / nota |
| --- | --- | --- | --- | --- |
| `clientId` | Combobox · `clients` | filtra só clientes com `nfseEmissionEnabled = true`; busca por razão social/CNPJ; recentes primeiro | obrigatório; revalida na emissão | `client_id` em toda query |
| `municipio` (`cLocEmi`) | Combobox · Anexo A (IBGE 7) + parâmetros | busca por nome/UF/código; "Recentemente usados"; mostra "aderente ao emissor nacional" | 7 dígitos; deve casar com certificado/CNC | sem dado de terceiro |
| `competencia` | MonthPicker | default = mês corrente; retroativo só com flag `backfillEnabled` e justificativa | ≤ data de emissão; ≥ ativação do convênio; ≥ inscrição (E0015/E0016/E0018) | **define versão do perfil e a pasta** |
| `certificadoId` | Select · cofre | mostra titular, validade, thumbprint curto; **nunca auto-seleciona**; bloqueia se vencido/sem mandato | ICP-Brasil, OID CNPJ/CPF, LCR acessível | thumbprint na auditoria; senha/PFX nunca na UI |
| `tomador.documento` | Input · CPF/CNPJ | máscara aceita **CNPJ alfanumérico** desde 10/08/2026; busca por documento preenche nome | DV para numérico; formato oficial para alfanum (confirmar) | mascarado em logs; HMAC `tomador_key` |
| `tomador.nome/endereco` | Combobox + Inputs | preenchimento via CEP **opt-in** (BrasilAPI, ADR 0007): mostra diff e exige "Aplicar" | CEP × município (E0138/E0240) | consulta externa desligada por padrão e auditada |
| `tomador.cMun` | Combobox · Anexo A | sugestão de cidade a partir do CEP; edição manual permitida | 7 dígitos IBGE | — |
| `perfilServico` | Combobox · `nfse_service_profiles` | **resolve versão pela competência**; mostra `v3 · vigente desde …`; "Personalizar" só com RBAC | existe versão vigente na competência | snapshot congelado na nota |
| `cTribNac` | ComboboxCatalogo · Anexo B / LC 116 | busca por código ou descrição; 3–5 resultados; badge "Nacional"; filtra por regime/serviço | 6 dígitos; existente na competência (E0310) | origem + vigência no snapshot |
| `cTribMun` | ComboboxCatalogo · API de parâmetros | sugere códigos do município **com alíquota vigente na competência**; badge "SP · 12/2026" | se obrigatório e ausente → bloqueio (E0312) | catálogo snapshotado com hash |
| `NBS` | ComboboxCatalogo · Anexo B v1.01 | busca por código/descrição; mostra versão do anexo | existente na tabela (E0314) | versão do anexo no snapshot |
| `cIndOp` (Indicador de operação) | ComboboxCatalogo · Anexo C v1.01 / Release 3 v1.03 (vigência 01/11/2026) | sugestões filtradas por `CST`/`cClassTrib` e natureza; badge "Anexo C v1.03 · vigente desde 01/11/2026" | compatível com CST/classe; obrigatório apenas quando o grupo IBS/CBS é exigido | versão da tabela no snapshot |
| `CST` / `cClassTrib` | ComboboxCatalogo · NT 009 item 2.16 | aparece **somente** se a competência exigir IBS/CBS; posições reestruturadas na NT 009 | compatibilidade com `cTribNac` e `cIndOp` | omissão permitida ≠ omissão indevida (FIS-009) |
| `vServ` / descontos / deduções | Input monetário | cálculo instantâneo de `vBC`, ISS e retenções; alíquota **vem do perfil/parâmetro**, nunca digitada | 2 casas; alíquota efetiva ≥ 2% e ≤ 5% | — |
| Observação | Textarea | texto padrão do perfil, editável | 2000 caracteres | sem dados pessoais extras |

**Regras do painel de sugestões (todos os comboboxes):**

1. `role="combobox"`, `aria-expanded`, `aria-controls`, `aria-activedescendant`,
   `aria-autocomplete="list"`; lista com `role="listbox"` e opções `role="option"`.
2. Debounce de 250 ms; mínimo 2 caracteres ou foco mostra recentes/padrão.
3. `↑`/`↓` navega, `Enter` seleciona, `Esc` fecha e devolve foco ao input;
   `Tab` fecha sem selecionar.
4. Cada opção mostra: **código**, descrição curta, **origem** (Anexo B / Anexo C /
   Parâmetro municipal / Cadastro local) e **vigência**. Nenhuma sugestão é
   aceita silenciosamente — um chip confirma a seleção.
5. Sem resultado: mensagem *"Nenhum código vigente para esta competência"* +
   ação "Ver parâmetros do município" (somente administrador). Nunca campo livre
   para o operador comum.
6. Dados vêm do Main via IPC (`nfse:catalogos`) com cache por
   `(municipio, competencia, catalogVersion)`; o hash do catálogo é exibido
   no rodapé e congelado na nota. Nenhuma chamada direta do renderer à API.

---

## Campos Dinâmicos por Atividade (progressive disclosure)

A DPS possui grupos condicionais que **não devem aparecer para toda nota**.
Mostrar tudo de uma vez aumenta erros e esconde o que importa. A UI usa
**progressive disclosure**: um seletor de tipo de operação no bloco "Serviço"
revela apenas os campos aplicáveis, com rótulo de obrigatoriedade e animação
sem movimento (crossfade 120 ms).

### Tipos de operação suportados

| Tipo | Gatilho sugerido (cTribNac) | Grupo condicional | Campos-chave | Obrigatório? |
| --- | --- | --- | --- | --- |
| Serviço padrão | qualquer | — (bloco base) | cTribNac, cTribMun, NBS, cIndOp, valores | sim |
| Obra (construção civil e congêneres) | 07.x / perfil com flag `obra` | `serv/obra` | CNO/CEI (`cObra`), CIB (`cCIB`), inscrição imobiliária (`inscImobFisc`), endereço da obra (CEP/CIB/endExt) | sim quando cTribNac de obra |
| Atividade de evento | 01.03 / 01.05 / 01.09 ou flag `evento` | `serv/atvEvento` | nome do evento, `dtIni`, `dtFim`, `idAtvEvt`, endereço | sim quando serviço de evento |
| Comércio exterior | cTribNac com flag `comExt` ou perfil `exportacao` | `serv/comExt` | modo de prestação, vínculo, moeda, valor em moeda, mecanismo de apoio, DI/RE, MDIC | sim quando operação internacional |
| IBS/CBS (reforma) | competência na obrigatoriedade vigente | `infNFSe/IBSCBS` | CST, `cClassTrib`, `cIndOp`, `vAjusteBC`, UF/mun/fed | condicional por competência + natureza |
| Reembolso/repasse | perfil com `reeRepRes` | `gReeRepRes` / `vDedRed` (merge `vAjusteBC` na NT 009) | valores de reembolso | condicional |
| Compra governamental | flag `compraGov` | `gTribCompraGov` | alíquotas IBS/CBS de compra gov | condicional |

### Padrões de UI recomendados

1. **Tipo de operação como chip-seletor** (não dropdown solto): "Serviço padrão · Obra · Evento · Exportação". O chip ativo tem `--pv-accent-soft`; chips inativos `--pv-panel-2`. Cada chip tem ícone + texto (nunca só cor).
2. **Seções condicionais em card aninhado** com cabeçalho colapsável (`aria-expanded`, `aria-controls`), badge "obrigatório" quando aplicável e animação de 120 ms. O estado colapsado/aberto é **persistido no rascunho**.
3. **Sugestão contextual**: se o `cTribNac` começar com `07.` (construção civil), o chip "Obra" é **sugerido** (não auto-ativado) com toast "este serviço costuma exigir dados de obra — ativar?". O operador confirma.
4. **Campos dependentes em cascata**: `cIndOp` só aparece após `CST`/`cClassTrib`; `cTribMun` só após `cTribNac`; cidade só após CEP ou UF. Desabilitar (não esconder) o dependente quando o pai estiver vazio, com hint "selecione X primeiro".
5. **Validação por grupo**: cada seção condicional valida seus campos ao colapsar; erros aparecem inline e o chip da seção ganha badge `--pv-danger-soft` "2 campos".
6. **Resumo compacto na prévia**: a prévia fiscal lista apenas os grupos ativos com seus valores, evitando ruído.
7. **Não mostrar campos de outros regimes**: IBS/CBS só aparece quando a competência exige; fora disso, o bloco é omitido (não "desabilitado") com um chip "não obrigatório em 12/2026".
8. **Acessibilidade**: `aria-expanded`, `aria-controls`, foco preservado ao colapsar, `aria-live` anunciando "seção Obra aberta"; reduzido sem movimento.

### O que NÃO fazer

- Não mostrar todos os grupos de uma vez (obra, evento, comExt, IBS/CBS) — aumenta erro e esconde o essencial.
- Não auto-preencher endereço da obra sem confirmação (diff modal).
- Não permitir texto livre em `cObra`/`cCIB`/`idAtvEvt` quando existe catálogo/máscara.
- Não misturar campos de comércio exterior com os de serviço padrão na mesma linha.
- Não esconder erros de grupo colapsado.

## States & Variants

| Estado / variante | Gatilho | O que muda |
| --- | --- | --- |
| Default | contexto válido | formulário habilitado, CTA "Prévia fiscal" |
| Bloqueado (fail-closed) | cofre travado / mandato ausente | banner `--pv-warning`, campos somente leitura, CTA desabilitado com motivo |
| Vazio | sem tomadores/perfis cadastrados | `EmptyState` com "Cadastrar tomador" / "Criar perfil" |
| Carregando catálogo | `nfse:catalogos` em voo | skeleton nos comboboxes, `aria-busy=true` |
| Sugestão sem resultado | filtro sem match | mensagem acionável, sem erro de validação |
| Validação local | campo obrigatório/RN inválida | mensagem ao lado do campo, `aria-invalid`, foco no primeiro erro |
| Prévia | `Enter` | modal com diff e total; `Ctrl+Enter` envia |
| Processando | job enviado | barra determinada, aviso "não reenviamos automaticamente" |
| Emitida | autorização final | badge verde, links PDF/XML, número e chave (mascarada na UI de lista) |
| Falha — validação/negócio | 400 / regra municipal | erro traduzido + ação única |
| Falha — autenticação | 401/403/E0718 | "certificado/procuração inválidos" + seletor |
| Falha — indisponibilidade | timeout/5xx/429 | **sem retry automático**; botão "Verificar status" (`HEAD/GET /dps/{id}`) |
| Duplicidade | E0014 | "Já existe nota com esta chave" + "Abrir existente" |
| Manifestação do tomador | NT 010 / eventos 202xxx | badge informativo; **não cancela** a nota |
| Substituída | evento 105102 | badge âmbar + link para a substituta |
| Revogação em voo | permissão revogada | campos bloqueados em < 1 s, evento `permission.revoked` |

---

## Interaction Map

Input: **teclado + mouse** (desktop). Touch/gamepad: N/A.

| Componente | Ação | Feedback | Resultado |
| --- | --- | --- | --- |
| Busca de tomador | digitar / `/` | sugestões com contagem em `aria-live` | seleção preenche bloco |
| Combobox de código | `↑↓`, `Enter`, `Esc` | realce de opção, chip de origem | código + descrição preenchidos |
| "Buscar CEP" | clique / `Alt+C` | diff em modal antes de aplicar | endereço preenchido após confirmação |
| Competência | seleção de mês | aviso se retroativa | versão do perfil e catálogo recalculados |
| "Personalizar" | clique | campos fiscais desbloqueados com aviso RBAC | override auditado |
| Prévia fiscal | `Enter` | modal, foco preso | prepara envio |
| Emitir | `Ctrl+Enter` | botão vira "Enviando…" | cria job `nfse_jobs` |
| Verificar status | clique | consulta `HEAD/GET /dps/{id}` | adota chave existente |
| Reemitir | `Ctrl+Shift+R` | tela com diff | substituição (padrão) |
| Exportar | `Ctrl+E` | progresso determinado | ZIP + manifest |
| Bloquear sessão | `Ctrl+L` | overlay | cofre travado |

---

## Events Fired (auditoria `nfse.*`, redigidos)

| Ação | Evento | Payload (sem PII) |
| --- | --- | --- |
| Abrir emissão | `nfse.draft.opened` | `client_id`, `competencia`, `actor_id` |
| Sugestão aplicada | `nfse.catalog.suggestion_applied` | campo, código, origem, `catalog_hash` |
| CEP consultado | `nfse.cep.lookup` | `opt_in=true`, provedor, `outcome` (sem CEP/dados) |
| Prévia | `nfse.dps.previewed` | `dps_id`, `leiaute_version` |
| Enviar | `nfse.issued` / `nfse.issue.rejected` | `id_dps`, `chave_hash`, código erro, thumbprint, correlation |
| Timeout | `nfse.duplicate_check` | `dps_id`, resultado do `HEAD /dps` |
| PDF gerado | `nfse.pdf.generated` | `sha256`, `relativePath` HMAC |
| Manifestação | `nfse.manifestation.received` | `tipo_evento`, `num_seq`, `chave_hash` |

---

## Transitions & Animations

- Entrada da tela: fade 120 ms, sem translate (padrão do app).
- Modal de prévia: fade + scale 0.98→1, 160 ms, `prefers-reduced-motion` → sem transform.
- Mudança de estado: badge troca por crossfade 120 ms; **nunca** pisca.
- Sugestões: realce por cor de fundo `--pv-accent-soft`, sem movimento.
- Processando: skeleton shimmer do sistema; sem spinner girando em laço infinito quando `reduced-motion`.

---

## Data Requirements

| Dado | Origem | Acesso | Observação |
| --- | --- | --- | --- |
| Clientes habilitados | `clients` (SQLite) | leitura | `nfseEmissionEnabled` |
| Tomadores | `nfse_tomadores` | leitura/escrita | `unique(client_id, documento)` |
| Perfil/versão | `nfse_service_profiles*` | leitura | vigência por competência |
| Catálogos (cTribNac, cTribMun, NBS, cIndOp, CST) | Anexos B/C + API parametrização | leitura, cache | `catalogVersion` + hash congelados |
| Municípios/CEP | Anexo A (IBGE) + BrasilAPI **opt-in** | leitura | ADR 0007 |
| Certificado/mandato | cofre + `nfse_authorizations` | leitura | fail-closed |
| Status do job | `nfse_jobs` / `nfse_notes` | leitura | fonte da verdade do dashboard |

Todos os dados passam por IPC Zod (`nfse:*`); renderer nunca chama a SEFIN
diretamente.

**Frequência de atualização:** status do job e da nota chegam por eventos do
Main (`onNfseProgress` / `onNfseChanged`, a registrar no `EventBridge` de
`src/components/providers.tsx`) e invalidam a query key `['nfse']` — não por
polling cego. Catálogos são `staleTime` longo e recalculados quando mudam
`(municipio, competencia, catalogVersion)`. **Nulos:** sem catálogo vigente →
combobox desabilitado com mensagem; sem tomador → `EmptyState`; sem job →
estado "aguardando"; sem XML/PDF → "ainda não disponível" (nunca link quebrado).
O renderer não é dono de estado fiscal: ele envia intenção e exibe o que o Main
persistiu.

---

## Input Method Completeness Checklist

- [x] Tab/Shift+Tab percorre todos os controles na ordem visual
- [x] Combobox: `↑↓`/`Enter`/`Esc` implementados
- [x] Foco visível 2 px + offset 2 px (`--pv-accent-solid`)
- [x] Modal com foco preso e devolvido ao gatilho
- [x] Atalhos globais não conflitam com Windows/Electron
- [x] Alvos de clique ≥ 44 px nas ações principais
- [x] `Ctrl+L` encerra/bloqueia sessão a qualquer momento
- [x] Touch/gamepad: N/A (desktop Windows)

---

## Accessibility

- **Tier: WCAG 2.2 AA** (já assumido em `DESIGN.md`/`docs/COLOR_SYSTEM.md`);
  nenhum `design/accessibility-requirements.md` existe — registrar como
  pendência de formalização, não bloqueante para esta spec.
- Estado por **ícone + texto + cor**; nunca cor isolada.
- `aria-live="polite"` para contagem de sugestões, mudança de estado e erro.
- `aria-invalid` + `aria-describedby` nos campos com erro; foco no primeiro erro.
- Contraste dos tokens `pv-*` já medido (texto 15,9:1, muted 9,8:1, faint 6,7:1).
- Texto ≥ 12 px (labels) / 13–14 px (corpo); zoom 200% sem perda.
- `prefers-reduced-motion` respeitado; sem piscadas.
- Nenhum dado de tomador em `title`, tooltip ou log de diagnóstico.

---

## Localization Considerations

- pt-BR em toda a interface; máscaras de documento/moeda/competência.
- CNPJ alfanumérico: input aceita letras; rótulo "CNPJ (alfanumérico)".
- Datas em `MM/AAAA`; valores `1.234,56`; códigos em mono (`.pv-num`/font-mono).
- Limites de caracteres (text-heavy): descrição do serviço 600 caracteres
  (campo `xServ`), observação 2000 (`xOutInf`),_chip_ de vigência nos comboboxes
  ≤ 42 caracteres visíveis (ex.: "Anexo C v1.03 · vigente desde 01/11/2026" —
  truncar com `title`/`aria-label` acessível), nome do tomador 150, razão social
  150. **ALTA PRIORIDADE** para o chip de vigência e para o rótulo do perfil
  (`Consultoria fiscal · v3 · vigente desde 01/10/2026`): testar 40% de expansão.
- Rótulos de botões curtos ("Emitir", "Prévia", "Salvar rascunho") cabem em uma
  linha; números/códigos usam `.pv-num`/`font-mono` com `tnum`.

---

## Acceptance Criteria

- [ ] A tela abre em ≤ 300 ms após clique na obrigação, com `clientId` e competência do contexto.
- [ ] `Ctrl+N` abre nova emissão; `Esc` volta sem perder o rascunho.
- [ ] Nenhum campo de código fiscal aceita texto livre para o operador comum; toda sugestão mostra origem e vigência.
- [ ] `cTribNac`, `cTribMun`, `NBS` e `cIndOp` são sugeridos e selecionáveis por teclado, com `role=combobox` e `aria-live` de contagem.
- [ ] A cidade é sugerida a partir do CEP e do Anexo A; CEP só consultado após opt-in confirmado e diff aceito.
- [ ] Grupo IBS/CBS aparece somente quando a competência exige; omissão permitida e indevida são mensagens distintas.
- [ ] CNPJ com letras é aceito pelo campo desde a competência pós-10/08/2026.
- [ ] Timeout nunca dispara reenvio; botão "Verificar status" consulta `/dps/{id}` e adota chave existente.
- [ ] Certificado nunca é auto-selecionado; sem mandato vigente o CTA permanece bloqueado com motivo.
- [ ] Todos os controles são alcançáveis por teclado, com foco visível e alvos ≥ 44 px.
- [ ] Em 1440×900 e 1024×768 não há scroll horizontal; com zoom 200% nenhum rótulo de vigência é cortado.
- [ ] Zero CPF/CNPJ completo, valor de terceiro ou XML cru em logs/auditoria/tela de dashboard.

---

## Open Questions

1. Não há `design/player-journey.md` (jornada do operador) — a jornada foi
   inferida do pedido do dono e do estudo multiagente; formalizar depois.
2. Não há `design/accessibility-requirements.md` — tier WCAG AA assumido;
   formalizar para os gates de produção.
3. Backend efetivo (Sefin Nacional vs. municipal) e volume real de notas
   ainda aguardam decisão do dono (§13 do estudo).
4. O algoritmo de DV do CNPJ alfanumérico precisa ser confirmado na documentação
   da RFB; a validação local trata apenas formato até lá.
5. A política de manifestação do tomador (NT 010) como estado visitável na
   listagem depende da decisão de expor eventos de terceiros ao operador.
6. Aprovação final da entrega pelo dono do produto (2ª e última aprovação
   permitida pela raiz `time-de-design`).
