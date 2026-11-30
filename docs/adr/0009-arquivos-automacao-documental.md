# ADR 0009 — Módulo de Arquivos e Automação Documental

- **Status:** Aceita — implementada em 28/nov/2026; pendências jurídicas listadas
- **Data:** 28/nov/2026
- **Decisores:** Equipe AurumBit Portal
- **Relacionados:** ADR 0001 (local-only), 0002 (export estático), 0003 (sessão isolada), 0004/0005 (cofre), 0008 (PAdES)

## Contexto

O AurumBit Portal organiza clientes, obrigações e sessões, mas não guarda nem interpreta os documentos que o operador baixa dos portais. A proposta cria um módulo que: (a) define um diretório raiz local; (b) cria "robôs" de âncoras sobre um documento modelo e os replica entre clientes; (c) extrai valores e competência de PDFs/imagens; (d) arquiva o arquivo sob `<root>/<Cliente>/<Obrigação>/` com o nome `<Obrigação> -> MM.AAAA.ext`; (e) expõe árvore e explorador no Renderer; (f) registra eventos na auditoria existente.

O estudo multiagente ([`docs/ESTUDO_MODULO_ARQUIVOS_AUTOMACAO.md`](../ESTUDO_MODULO_ARQUIVOS_AUTOMACAO.md)) identificou que a ideia é aditiva à arquitetura, mas que a especificação original precisava de correções: as bibliotecas centrais propostas são inadequadas para Electron 45/win-x64, não havia fila persistente, a fronteira de caminho no Windows estava subespecificada, e "arquivar" estava sendo tratado como prova de entrega.

## Decisão

1. **Mais um serviço no Main, não um novo servidor.** `FileStorageService` (I/O puro, testável), `DocumentAutomationService` (regras de âncoras/competência) e `DocumentWatcher` (chokidar → apenas enfileira), instanciados no bootstrap e injetados em `registerIpcHandlers`. Renderer continua sem `fs`/`path`.
2. **Fronteira de confiança:** todo caminho vindo do Renderer ou do watcher é um identificador relativo não confiável. `assertSafeRelativePath` + `path.relative` + `realpath` + checagem de reparse points em cada componente, antes de **toda** operação de disco. UNC, unidades remotas e ACL ampla são rejeitados.
3. **`rootPath` em `settings`** (KV existente), não em tabela nova. Novas tabelas: `document_templates`, `document_template_clients`, `document_files`, `document_jobs`.
4. **Fila persistente com lease**, nunca booleano em memória: `idempotencyKey` única, `leaseUntil`, `attempts`, backoff, cancelamento e retry. O watcher deduplica por `(path, size, mtime, sha256)` e só enfileira.
5. **Extração com `pdfjs-dist` já instalado** (`TextItem.transform` + `Util.transform`/`Util.applyTransform` para bounding boxes). Nenhum binário nativo novo no MVP. OCR opcional na Fase 2 com `tesseract.js@7` + `por.traineddata` local; **`utilityProcess` passa a ser obrigatório se um OCR nativo for introduzido**. Rejeitados: `@llamaindex/liteparse`, `@repeato/ocr`, `@doubleshot/nest-electron`, `@nextdj/file-explorer`, `@vryzel/file-next-ui`. Watcher: `chokidar@5.0.0` até `.node-version` ser fixado em 22.22+.
6. **Pipeline fail-closed e não destrutivo:** `staging → extrair → validar → prepare(dry-run) → commit`. O `commit` tem dois modos: `review` (confirmação explícita) e `direct` (reconhecimento imediato, conforme item 9). Nenhuma mutação acontece no `prepare`; destinos com `flag:'wx'` e sufixo ` (2)`; "excluir" move para `.quarantine/` com desfazer de 5 min; sem `unlink` no fluxo normal.
7. **Competência canônica `YYYY-MM`** extraída do período declarado, com `confidence`, `metodo` e `reviewStatus`. Zero ou mais de um candidato divergente ⇒ `needs_review`, sem renomear. Nunca adivinhar, nunca usar mtime como fonte.
8. **Template contém somente geometria, texto âncora (opcional) e assinatura de layout**; nunca valores, CNPJ/CPF, competência ou protocolo. A âncora tem **tamanho totalmente livre** (de 1 caractere à página inteira), bbox normalizado 0..1 e estratégia de extração por região (`region-text`, `label-right`, `label-below`, `nearest`, `regex`); o texto é lido na extração, nunca congelado no template. Editor com gesto contínuo, snap opcional, prévia ao vivo e undo/redo. Replicação = cópia do registro + vínculo cliente↔template, condicionada a `(serviceId, regime, assinatura do layout, âncoras presentes e únicas)`; divergência ⇒ `template.mismatch` + fail-closed.
9. **Arquivar ≠ entregar, mas protocolar pode ser direto.** O módulo registra `file.downloaded → file.extracted → file.archived → delivery.protocol_recorded`. A baixa em `obligation_deliveries` **sem conferência** é permitida apenas quando confiança ≥0,90, protocolo oficial extraído, sem protocolo conflitante, `mandate_id` presente e `autoProtocolEnabled` para o par cliente/obligação; qualquer falta coloca o documento na faixa **"Atenção necessária"** da visão mensal, onde o operador escolhe conferir, parametrizar ou — se já existe protocolo — **Substituir / Complementar / Manter**. Toda baixa é auditada e reversível por 5 min. Nunca há baixa por mera presença de arquivo ou competência adivinhada. O download ocorre dentro da sessão autenticada existente — sem segundo robô, sem certificado fora do cofre e sem burlar captcha/2FA.
10. **Auditoria herdada e estendida:** eventos do módulo só entram depois que a trilha tiver `actor_id`, `actor_type`, `outcome`, `correlation_id`, `mandate_id`, encadeamento `hash_prev/hash` e `verifyChain()` no boot (bloqueante P0-3 do estudo anterior). Metadata por **allowlist**; caminhos viram HMAC curto com chave protegida por DPAPI; valores extraídos nunca são logados. Eventos de falha são obrigatórios.
11. **Limites:** 50 MB por arquivo, 200 MB descomprimido, 200 páginas, 40 MP, timeout de 60–90 s no worker com `terminate()`, quarentena de suspeitos. O módulo é desligado por feature flag até o P0 fechar.
12. **Nomenclatura e estrutura são mantidas** por decisão do dono: `PGDAS DEC -> 10.2026.pdf` em `<root>/<Cliente>/<Obrigação>/`; colisão recebe sufixo ` (2)` e o tipo do documento fica no metadado.
13. **Explorador próprio** sobre os componentes `ui/*` + React Query via IPC; nenhum pacote de file tree de terceiros.

## Consequências

**Positivas**
- Reuso integral da infraestrutura madura (IPC Zod, Drizzle, vault/DPAPI, workers, auditoria, preview pdfjs).
- Zero nova dependência nativa no MVP; `dist:dir` e CI não precisam de `asarUnpack` adicional.
- Pipelines repetitivos e auditáveis, com idempotência e desfazer — adequados ao terminal controlado.

**Negativas**
- Extração por pdfjs cobre PDFs com texto selecionável; recibos em imagem só entram na Fase 2 e com revisão humana.
- O nome de arquivo escolhido pelo dono não distingue tipo de documento; colisões dependem de sufixo e metadado.
- A trilha local continua **detectando** adulteração (hash chain), não impedindo-a (seria preciso WORM/object lock externo).
- Sem mandato e sem política de retenção aprovada, o módulo não pode ser anunciado como "auditável" ou "compliance".

## Alternativas consideradas

1. **LiteParse + @repeato/ocr conforme a proposta original.** Rejeitadas: binários nativos, download de modelos em runtime e pacote sem adoção; bounding boxes já são possíveis com pdfjs.
2. **NestJS + transporte IPC estruturado.** Rejeitado: o Main não usa NestJS.
3. **File tree de terceiros.** Rejeitados: sem licença, backend HTTP/S3 ou server actions, incompatíveis com export estático e local-only.
4. **Tabela própria para `rootPath`.** Rejeitada: `settings` já faz KV com coerção e auditoria de `settings.updated`.
5. **Fila booleana em memória (como PAdES).** Rejeitada: watcher concorrente exige persistência, lease e observabilidade.
6. **Baixa automática por mera presença de arquivo.** Rejeitada: arquivo renomeado não é prova de entrega e pode induzir erro fiscal. Aceita apenas a variante "protocolar direto" com os cinco guardrails do item 9.
7. **Mover/excluir diretamente.** Rejeitado: risco de perda irreversível em terminal controlado.
8. **Conferência obrigatória para todo documento.** Rejeitada: anularia o objetivo de reduzir a conferência; substituída pela faixa verde (direto) + faixa âmbar (atenção).
9. **Âncora de tamanho fixo/"quadrado de rótulo".** Rejeitada: obrigaria o operador a adaptar o documento ao molde; substituída por região livre + estratégia `region-text`.

## Decisões do dono registradas em 28/nov/2026

1. **Módulo ligado por padrão** (`filesModuleEnabled: true`), com desligamento explícito em Configurações.
2. **Mandato em tabela** (`document_mandates`), por par cliente/obligação, com canais `mandates:*` e auditoria (`mandate.created`, `mandate.updated`, `autoProtocol.updated`). `AURUMBIT_FILES_MANDATE_ID` é fallback **somente** quando `NODE_ENV !== 'production'`.
3. **Auto-protocol por par** (`document_auto_protocol`) sobrescreve o padrão global; sem configuração própria, o padrão global é herdado.
4. **Retenção 90 dias para documentos / 1825 dias (5 anos) para metadados**, com purga diária agendada (interrompida no `before-quit`) e operação manual via `files:purgePreview` (prévia sem apagar) e `files:purge` (execução auditada em `file.purged`). Protocolo `registered` é preservado até expirar a retenção de metadados.
5. Essas decisões **dão implementação técnica** às pendências de mandato e retenção, mas **não substituem parecer jurídico** sobre validade, finalidade e valor probatório.

## Pendências jurídicas (implementação técnica já entregue)

- Parecer jurídico/ACG sobre retenção, sigilo fiscal, mandato e valor probatório por portal.
- Decisão do dono sobre redação de "comprovante" em material promocional (baixa automática já decidida e implementada com guardrails).
- Fixar `.node-version` em `22.22+` se se quiser `chokidar@6`.
