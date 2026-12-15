# Requisitos de acessibilidade — AurumBit Portal

> **Status:** vivo · **Última revisão:** 15/12/2026 · **Escopo:** aplicativo desktop
> Windows (Electron + Next.js estático), incluindo a Central de notas fiscais, a gestão de
> coletas NFS-e, a Central DF-e e a gravação assistida do robô de login.

O produto adota WCAG 2.2 nível AA como piso de acessibilidade em todas as telas.

---

## 1. Definição do nível

**Nível: Standard — WCAG 2.2 AA** para todas as telas. Não há áudio obrigatório; vídeo não
faz parte do produto. Justificativa: operação profissional prolongada em escritório
contábil, com dados fiscais e consequência jurídica de erro — falhas de leitura ou de foco
não são aceitáveis.

- Nível AA (4,5:1 para texto, 3:1 para ícones e bordas).
- Navegação completa por teclado; o ponteiro é alternativa, nunca requisito.
- Nenhuma informação transmitida apenas por cor.
- Respeito a `prefers-reduced-motion`.

## 2. Acessibilidade visual

- Tokens `pv-*` medidos em [DESIGN.md](../DESIGN.md) §2 (texto ≥ 15,9:1 no escuro e 17,7:1 no
  claro; muted/faint ≥ 4,5:1). O antigo `docs/COLOR_SYSTEM.md` é histórico e foi substituído
  pelo DESIGN.md.
- Foco visível: `outline: 2px solid var(--pv-accent-solid)` + offset de 2 px.
- Texto ≥ 12 px em rótulos e ≥ 13 px em corpo; zoom 200% sem perda de conteúdo.
- Estado por ícone + texto + cor; `Badge` com variante semântica e rótulo.
- Contraste dos tints semânticos já validado nos dois temas.

## 3. Acessibilidade motora

- Tab/Shift+Tab na ordem visual; `Esc` fecha diálogos e devolve o foco ao gatilho.
- Alvos ≥ 44 px (`min-h-11`) nas ações da Central, da gestão de coletas e do wizard de
  gravação; os tamanhos `sm` e `icon-xs` do botão global não bastam para essas ações.
- Abas por teclado: ←/→ e Home/End para navegar, `Enter`/`Space` para ativar, com roving
  `tabIndex`.
- Combobox: ↑/↓ navega, `Enter` seleciona, `Esc` fecha.

## 4. Acessibilidade cognitiva

- Confirmação explícita antes de ações destrutivas (remover do índice, substituir
  documento, manifestar nota).
- Timeout nunca dispara reenvio automático no robô; a recuperação exige ação do operador.
- Erros traduzidos para linguagem contábil, com uma ação concreta e código de correlação
  para o suporte.
- Representação explícita: "em nome de X", com autoria registrada na trilha de auditoria.
- Textos curtos e previsíveis; jargão fiscal sempre explicado.

## 5. Acessibilidade auditiva

Não aplicável: o produto não depende de áudio para transmitir informação. Notificações são
visuais (`aria-live` + Sonner com `richColors=false`).

## 6. Integração com APIs de acessibilidade da plataforma

- Windows: leitor de tela via Chromium (NVDA/Windows Narrator).
- `aria-live="polite"` para contagem de sugestões, estado de sincronização, progresso e
  erros.
- `aria-invalid` + `aria-describedby` em campos inválidos; `role="alert"` em erros.
- Radix Dialog/AlertDialog: foco preso, `Esc`, `aria-label` no fechamento.
- Skip link e `<main id="app-content" tabIndex={-1}>` no AppShell.

## 7. Matriz por recurso

| Recurso | Requisito | Verificação |
| --- | --- | --- |
| Abas da Central de notas fiscais | `role="tablist"`, `aria-selected`, `aria-controls`, roving `tabIndex`, ←/→/Home/End | teclado e leitor de tela |
| Filtros e contadores | chips `button` com `aria-pressed`; contagem em `aria-live="polite"` | teclado e daltonismo |
| Tabela de documentos | `caption` descritivo, `scope="col"` nos cabeçalhos, paginação anunciada | leitor de tela |
| Prévia de XML/PDF | diálogo com foco preso; `Esc` devolve o foco; object URL revogada ao fechar | teclado |
| Gestão de coletas (`/nfse/coletas`) | confirmação antes de remover ou substituir; alvos ≥ 44 px; nome do arquivo em `aria-label` | teclado |
| Gravação assistida do robô | foco preso no wizard; barra de gravação com `role="status"`; avisos em `aria-live`; nenhum valor de campo exibido | teclado e leitor de tela |
| Central DF-e e Worker | painel de progresso com `role="status"`; estado por ícone + texto + cor | leitor de tela e daltonismo |
| Credenciais e campos nomeados | valores nunca renderizados; erros com `aria-describedby`; rótulos associados | teclado e leitor de tela |
| Sessões isoladas | aviso de ação manual (`requiresHumanAction`) anunciado; foco não preso na janela remota | teclado |

## 8. Plano de teste de acessibilidade

1. Percorrer a Central de notas fiscais só com teclado: troca de abas, filtros, seleção de
   empresa, prévia e download.
2. Percorrer `/nfse/coletas` só com teclado: buscar no ADN, importar, remover (com
   confirmação) e regenerar PDF.
3. Gravar um login de fixture e revisar a gravação só com teclado, verificando os avisos
   em `aria-live`.
4. Rodar `axe`/Playwright: zero violações críticas ou altas em 1440, 1024, 768 e 390.
5. Medir o contraste dos tokens nos dois temas (já medido; revalidar ao alterar tokens).
6. Simular `prefers-reduced-motion: reduce`: sem transform ou spinner contínuo.
7. Zoom 200%: nenhum rótulo de vigência ou de status cortado.

## 9. Limitações intencionais conhecidas

- `icon-xs` (h-8) e `sm` (h-9) do botão global ficam abaixo de 44 px; usar apenas fora de
  ações principais, com alternativa acessível.

## 10. Histórico de auditoria

| Data | Auditoria | Resultado |
| --- | --- | --- |
| 02/dez/2026 | Time de Design (Fase 4 — web-design-guidelines) | a executar no protótipo |
| 15/12/2026 | Revisão documental de escopo (sem teste) | alinhado ao módulo somente-coleta |

## 11. Recursos externos

- WCAG 2.2 — https://www.w3.org/TR/WCAG22/
- Web Interface Guidelines — https://github.com/vercel-labs/agent-skills/tree/main/skills/web-design-guidelines

## 12. Questões em aberto

- Avaliar teste com NVDA real no Windows (o ambiente desta sessão não tem leitor de tela).
