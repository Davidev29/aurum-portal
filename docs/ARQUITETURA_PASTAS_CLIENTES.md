# Arquitetura padrão de pastas por cliente

O módulo **Arquivos** semeia, no diretório raiz escolhido pelo operador, uma
árvore idêntica para cada cliente cadastrado. A razão social é o `name` do
cadastro — é ele que a Brasil API preenche para pessoa jurídica.

## Estrutura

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

## Gatilhos (sincronização idempotente)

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

## Anexo manual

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

## Contratos

`shared/client-folders.ts` expõe a árvore canônica e os tipos de view/relatório;
`shared/contracts.ts` registra os canais `files:clientFolders`,
`files:ensureClientFolders` e `files:attach`, todos protegidos por
`assertEnabled` (módulo ligado + cofre desbloqueado). A migração `16`
(`client_folders`) é aditiva.
