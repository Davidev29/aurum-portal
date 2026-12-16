# Arquitetura padrão de pastas por cliente

> **Status:** vivo · **Última revisão:** 15/12/2026 · **Fonte de verdade:**
> `electron/main/files/client-folders.ts`

O módulo **Arquivos** semeia, no diretório raiz escolhido pelo operador, uma
árvore idêntica para cada cliente cadastrado. A razão social é o `name` do
cadastro; quando a consulta opt-in de CNPJ está ativada, ela vem da Brasil API.

---

## 1. Estrutura

```text
<NOME DO CLIENTE [RAZÃO SOCIAL]>\
├─ ARMAZENAMENTO\
├─ DEPARTAMENTOS\
│  ├─ FISCAL\
│  ├─ CONTABIL\
│  └─ PESSOAL\
├─ DOCUMENTAÇÃO DA EMPRESA\
│  └─ CONTRATOS SOCIAIS\
└─ DOCUMENTAÇÃO SOCIAL\
   └─ sócios\
      ├─ <sócio A>\
      └─ <sócio B>\
```

Cada segmento é criado no disco pelo Main (`electron/main/files/client-folders.ts`)
com `fs.mkdir(..., { recursive: true })` após validação de contenção e
`reparse points` (`storage.ts`). Nomes são sanitizados; colisões de clientes
recebem sufixo `(2)`, `(3)`… e o resultado é persistido na tabela
`client_folders` para garantir estabilidade entre chamadas.

## 2. Gatilhos (sincronização idempotente)

| Evento | Efeito |
| --- | --- |
| `files:pickRoot` / `files:setRoot` | Semeadura para **todos** os clientes já cadastrados. |
| `clients:create` / `clients:update` | Cria a pasta do cliente e a árvore; renomeia a pasta se a razão social mudar. |
| `clients:addPartner` / `clients:removePartner` | Cria/atualiza a pasta do sócio em `DOCUMENTAÇÃO SOCIAL › sócios`. |
| `files:clientFolders` | Leitura sempre sincroniza o que estiver faltando antes de devolver a árvore. |
| `files:foldersTree` | Devolve a árvore já semeada de todos os clientes para o explorador da tela. |
| Botão **Sincronizar pastas** em *Trabalho › Meus Arquivos* | Reexecução manual com relatório (`created`, `alreadyPresent`, `renamed`). |

### Reflexo imediato e animação

Durante a semeadura o Main emite `files:foldersProgress` (`start` → `client` por
cliente → `done`/`error`). A página **Meus Arquivos** usa esses eventos para:

- mostrar um painel animado com barra de progresso, spinner e cada cliente
  entrando na lista com check ao ser processado;
- destacar com `pv-anim-pop` as pastas recém-criadas na árvore;
- rolar automaticamente até o painel e invalidar `settings`, `files` e
  `files:foldersTree` ao concluir, para a árvore aparecer na hora.

O canal `files:pickRoot` já valida, salva e semeia — a tela usa a configuração
devolvida por ele, sem uma segunda chamada a `files:setRoot` (o que geraria
passos duplicados na animação).

Regras de segurança:

- **Nada é apagado**: desvincular um sócio apenas interrompe a semeadura; a
  pasta e seus documentos permanecem.
- Pastas de sócios usam o **nome**, sem CPF no caminho. Sócios com nome igual
  recebem sufixo `(2)`.
- Clientes que são sócios (PF vinculada a uma PJ) **não** ganham pasta própria
  na raiz: seus documentos ficam na pasta da empresa.
- Se o cliente volta a ser titular independente após a desvinculação, passa a
  ter pasta própria na raiz.
- Renomeação de razão social usa `fs.rename` sem sobrescrever e reescreve os
  `relativePath` dos documentos indexados em `document_files`.
- A falha de semeadura nunca desfaz o cadastro do cliente nem a raiz salva — é
  auditada (`files.folders_seed_failed`) e repetida na próxima sincronização.

## 3. Anexo manual

Na tela do cliente, o botão **Documentos** abre um modal com a árvore semeada.
O operador escolhe a pasta de destino (padrão: primeira da árvore) e anexa um
arquivo. O canal `files:attach`:

- valida que o destino pertence à árvore do cliente e que o caminho é relativo
  e seguro;
- grava via `writeUniqueFile` (`wx` + revalidação `realpath`), sem sobrescrever —
  colisões recebem `(2)`;
- recusa PDF criptografado e arquivos acima de `filesMaxBytes` (50 MB);
- indexa em `document_files` com `status: archived`, `autoProtocolEligible:
  false` e `documentType: 'manual'` — ou seja, **não** entra no fluxo de
  protocolo automático;
- registra `file.attached` na auditoria com hash SHA-256 e resource HMAC, sem
  caminho absoluto nem dados sensíveis.

## 4. Troca de diretório: conferência antes de gravar

`files:pickRoot` e `files:rootPreview` **somente inspecionam** o candidato: validam
que é um diretório local, leem a raiz (sem seguir junções) e cruzam com
`client_folders`. O relatório classifica cada cliente como `match` (pasta já
mapeada), `adopt` (pasta encontrada pelo nome da razão social), `missing`
(será criada) ou `collision` (será realocada com sufixo). Pastas órfãs e
`staging`/`.quarantine` são preservadas e exibidas como aviso.

Somente após o operador confirmar **Adotar pastas e sincronizar**, o sistema chama
`files:setRoot({path, adopt: true})`: a raiz é revalidada (`realpath`), a adoção
atualiza o mapeamento para o nome real encontrado e só então a semeadura cria o
que falta. Nada é sobrescrito, nenhuma pasta é duplicada e nenhuma pasta de
sócio é apagada.

## 5. Explorador de arquivos (único, tela cheia)

A página **Meus Arquivos** mostra só o explorador, sem scroll de página —
apenas a área das pastas rola internamente (`AppShell fullHeight` + coluna flex
com `overflow-y: auto`). Diretório raiz, arquitetura, sincronização e modelos
ficam em **Configurações → Diretório e pastas dos clientes**
(`src/components/settings/files-storage-card.tsx`):

A página **Meus Arquivos** traz um explorador funcional sobre o disco real:

- navegação por breadcrumb com Voltar, `aria-current` e clique único/Enter;
- busca textual com debounce, filtro por tipo (pastas/arquivos), ordenação
  nome/tamanho/modificado, toggle lista/grade, contagem `aria-live`;
- seleção múltipla (checkbox, `Ctrl+A`, `Shift/Ctrl+clique`), bulk copiar/cortar/
  baixar/quarentena;
- menu de contexto (botão direito e `Shift+F10`) com **Visualizar no sistema**,
  **Parametrizar**, **Copiar (Ctrl+C)**, **Cortar (Ctrl+X)**, **Colar (Ctrl+V)**,
  **Nova pasta**, **Renomear (F2)**, **Baixar/Exportar**, **Propriedades** e
  **Excluir (Delete)**;
- drag-and-drop interno (mover; `Ctrl` = copiar) e externo (arrastar do Windows
  anexa via `files:attach` na pasta do cliente, até 100 arquivos/lote);
- prévia interna (`files:explorer:read`, teto 10 MB, txt/pdf/imagem) e painel de
  propriedades (`files:explorer:stat` com cliente/obrigação/competência/protocolo/
  hash, sem caminho absoluto);
- **criar pasta é permitido somente dentro da árvore de um cliente** — raiz,
  `staging` e `.quarantine` são somente leitura (bloqueio também no Main);
- copiar/colagem recursiva com limite de profundidade/nós/bytes, proteção contra
  ciclos e sufixo `(2)`; recorte move atomicamente e reindexa;
- arquivos copiados são indexados como `manual` (fora do protocolo automático);
- excluir **move para `.quarantine`** — nunca `unlink`.

Todas as operações passam por Zod, usam `resolveVerified` +
`assertNoReparsePoints`, revalidam o destino antes de cada escrita e registram
eventos opacos (`files:<rootId>:<hmac16>`).

## 6. Salvamento canônico pós-protocolo

Ao protocolar (`register|replace`), o Main move o arquivo para:

`<Cliente>\<Obrigação>\<MM.AAAA>\<Nome da Obrigação>.pdf|txt`

Sanitizado, com sufixo `(2)` em colisão, atômico via `rename`, idempotente
(já-canônico = noop), melhor-esforço (nunca falha o protocolo). Auditoria
`file.canonical_saved`.

## 7. Acervo fiscal DF-e (Central de Notas Fiscais)

XMLs e PDFs de NF-e/NFC-e, CT-e/CT-e OS, MDF-e e GTV-e são arquivados em:

`<Cliente>\DEPARTAMENTOS\FISCAL\<modelo>\<AAAA>\<AAAA-MM>\<ENTRADA|SAIDA>\<XML|PDF>\<arquivo>`

- `<modelo>`: `NF 55`, `NF 65`, `CT-e 57`, `CT-e OS 67`, `MDF-e 58`, `GTV-e 64`.
- `ENTRADA`: nota recebida (empresa tomadora/destinatária); `SAIDA`: nota
  emitida pela empresa.
- O worker de integridade realoca o acervo já salvo no layout antigo (sem
  direção), mantém a leitura do legado (mesmo com `xmlPath` nulo) e só remove a
  cópia antiga depois de persistir o novo caminho no banco.
- XMLs de **evento** (ciência, cancelamento etc.) também seguem a árvore do
  documento (mesma pasta `XML` da direção), nunca mais `dfe/<empresa>/`.
- **Reconciliação automática do acervo** (`electron/main/dfe/dfe-acervo-layout.ts`,
  executada ao fim de cada ronda do worker): arquivos do layout antigo (sem
  `ENTRADA/SAIDA` ou em `dfe/<empresa>/`) são organizados **sem exclusão**:
  - com cópia canônica existente → movidos para
    `.quarantine/dfe-legado/<caminho original>` (preservados, fora do acervo);
  - com canônico ausente → o XML (não-evento) é restaurado no caminho do banco;
  - sem cadastro/atribuição → quarentena.
  O passo é limitado por ronda (4.000 arquivos), nunca toca em `ENTRADA/SAIDA`,
  NFS-e ou outros departamentos e poda pastas vazias do layout antigo.

## 8. Robô de leitura (Obrigações › Robô)

- Área dedicada: escolher cliente + obrigação + competência opcional, arrastar/
  colar PDFs (até 100/lote), concorrência configurável
  (`filesRobotConcurrency`, padrão 5, teto 8).
- Fila visível com `queued/uploading/submitted/done/failed/dead`, backpressure
  por lotes, retry (3x) e DLQ com reprocessamento manual.
- Idempotente: reenviar o mesmo arquivo não duplica (`idempotencyKey` + chave
  `sha256+obrigação+competência`).
- Baixa automática só com mandato + auto-protocolo; senão vai para conferência.

## 9. Duplicidade e bolinhas

- Chave: `sha256 + obligationId + competence (+ departmentId via obrigação)`.
  Modo configurável (`filesDuplicateMode`: `strict` padrão).
- `●verde` = pronto (`ready`, confiança ≥90, sem conflito); `●vermelha` clicável =
  `duplicate`/`protocol-exists`; âmbar = demais atenções.
- Popup da vermelha mostra nome, cliente, obrigação, competência, data, protocolo
  e status, com **Sobrescrever** (antigo → `superseded` + quarentena),
  **Complementar** (2º protocolo linkado) e **Cancelar**.

## 10. Contratos

`shared/client-folders.ts` expõe a árvore canônica e os tipos de view/relatório;
`shared/contracts.ts` registra os canais `files:clientFolders`,
`files:ensureClientFolders` e `files:attach`, todos protegidos por
`assertEnabled` (módulo ligado + cofre desbloqueado). A migração `16`
(`client_folders`) é aditiva.
