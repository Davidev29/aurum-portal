# UX Spec: Empresas emissoras e painel NFS-e

**Status:** Aprovado para implementação
**Data:** 02/dez/2026
**Complementa:** `design/ux/nfse-emissao.md`

## Objetivo

Trocar a entrada do módulo NFS-e de uma listagem global de notas para um
**catálogo de empresas habilitadas** (padrão da tela de Acessos). Cada card abre
um **painel da empresa** com emissão, notas, coletas, perfis, tomadores e
relatórios.

## Fluxo

```text
Trabalho → NFS-e
  └─ Empresas emissoras (cards)
       ├─ Abrir painel → /nfse/painel?clientId=…
       │    ├─ Últimas notas emitidas (PDF/XML, reemitir)
       │    ├─ Coletas (nosso cliente como tomador)
       │    ├─ Perfis de serviço
       │    ├─ Tomadores
       │    ├─ Relatórios / exportação em lote
       │    └─ Fila e status em tempo real
       ├─ Nova janela (window.open)
       └─ Nova emissão → /nfse/emitir?clientId=…
```

## Tela 1 — Empresas emissoras (`/nfse`)

- **Card** (mesmo `pv-access-card` da tela de Acessos):
  - Avatar com iniciais, razão social, CNPJ mascarado.
  - Badge **Emissor NFS-e** (verde) + tipo PF/PJ + estado do módulo.
  - Linha "Habilitado em DD/MM/AAAA" e switch **Ativo** (somente leitura aqui;
    a habilitação é feita no cadastro do cliente).
  - Ações: **Abrir painel** (sólido), **Nova janela**, ícone **Nova emissão**.
- Busca por razão social/CNPJ; contador de habilitadas.
- Vazio: "Nenhuma empresa habilitada" com CTA para `/clients`.
- Erro: `Alert` com "Tentar novamente".

### Janela exclusiva do emissor

A janela separada não usa o shell do sistema. Ela carrega `NfseEmitterShell`:

- Sidebar própria com grupos **Emissor** (Visão geral, Emitir NFS-e, Notas
  emitidas, Coletas), **Cadastros** (Tomadores, Perfis de serviço) e
  **Operação** (Relatórios, Fila e status).
- Cabeçalho com nome/CNPJ da empresa emissora, badge "Emissor Nacional" e
  ambiente.
- Rodapé "Fechar janela do emissor".
- Nenhum atalho para Acessos, Clientes, Obrigações, Certificados, Assinatura,
  Sessões, Arquivos, Auditoria ou Configurações gerais.
- Rotas internas: `/nfse/painel?clientId=…&emitter=1&view=…`,
  `/nfse/emitir?clientId=…&emitter=1`, `/nfse/exportar?…&emitter=1`,
  `/nfse/fila?…&emitter=1`.

## Tela 2 — Painel da empresa (`/nfse/painel?clientId=…`)

- Cabeçalho: nome, CNPJ, badge "Emissor nacional ativo", voltar para Empresas.
- Barra de ações: **Importar nota recebida**, **Exportar lote**, **Cadastro do
  cliente**.
- 4 `StatCard`: emitidas no mês, pendentes, falhas, coletas.
- Abas (`role="tablist"`):
  1. **Últimas notas**: tabela DPS, chave mascarada, competência, situação
     (`NfseStateBadge`), ação Reemitir.
  2. **Coletas (tomador)**: tabela número, emitente, competência, situação,
     chave; CTA importar.
  3. **Perfis de serviço**: contador + link para `/nfse/perfis`.
  4. **Tomadores**: contador + link para `/nfse/tomadores`.
  5. **Relatórios**: exportação em lote + fila/status.
- Rodapé: acervo canônico `DEPARTAMENTOS/FISCAL/NFS-e`.

## Habilitação no cadastro do cliente

- No modal de cliente (`ClientForm`), bloco **Emissor nacional habilitado**:
  - Ícone `Receipt`, borda/soft verde quando ativo.
  - `Switch` com label "Ativo/Inativo" e animação `pv-star-pop` (460 ms,
    `prefers-reduced-motion` respeitado).
  - Texto: "Permite emitir NFS-e para esta empresa. A alteração é registrada na
    auditoria e exige certificado A1 vinculado."
- Ao salvar, se o valor mudou, chama `nfse:clientsEnabled` com motivo e
  auditoria (`nfse.client_enabled`/`nfse.client_disabled`).

## Listagem de clientes

- Nova coluna **NFS-e**:
  - Habilitado: badge verde "Emite NFS-e" com ícone.
  - Não habilitado: "—".

## Backend e dados

- `nfse_collected_notes` (migração v22): notas recebidas pelo cliente como
  tomador; unique `(client_id, chave_acesso)`; paths XML/PDF + sha256.
- `nfse_notes.ultima_verificacao` e `situacao_evento`: worker de status.
- Worker `startNfseStatusWorker` (Main): single-flight, 45 s, máx. 50 notas,
  fail-closed, atualiza situação e registra evento/auditoria.
- Arquivamento: `CanonicalFileStore` grava
  `DEPARTAMENTOS/FISCAL/NFS-e/ANO/COMPETENCIA/NFS-E N° numero.pdf|xml` com
  staging → rename atômico, sem sobrescrever.

## Acessibilidade

- Cards são `<article>` com botões reais (não `div onClick`).
- Abas com `role="tablist"`, `aria-selected`, foco visível, alvos ≥ 44 px.
- Switch com `aria-label` e `htmlFor`.
- Badges sempre com texto (nunca só cor).
- `prefers-reduced-motion` desliga a animação de pulso.

## Critérios de aceite

- [ ] `/nfse` lista somente clientes com `nfseEmissionEnabled = true`.
- [ ] Card abre `/nfse/[clientId]` e "Nova janela" tenta janela separada.
- [ ] Painel mostra últimas notas, coletas, perfis, tomadores e relatórios.
- [ ] Toggle no modal persiste e audita; lista de clientes reflete o badge.
- [ ] Worker atualiza situação sem reenviar DPS e sem logar PII.
- [ ] Documentos coletados são arquivados no caminho canônico.
