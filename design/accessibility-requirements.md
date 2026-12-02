# Accessibility Requirements — AurumBit Portal

> **Status**: committed (WCAG 2.2 AA)
> **Author**: Time de Design (ux-design) · dono do produto
> **Last Updated**: 02/dez/2026
> **Escopo**: aplicativo desktop Windows (Electron + Next.js), incluindo o
> módulo de emissão NFS-e. Consultado por `design/ux/nfse-emissao.md`.

## Accessibility Tier Definition

**Tier: Standard — WCAG 2.2 AA** para todas as telas. Não há áudio
obrigatório; vídeo não faz parte do produto. Justificativa: operação
profissional prolongada em escritório contábil, com dados fiscais e
consequência jurídica de erro — falhas de leitura/foco não são aceitáveis.

- Nível AA (4,5:1 para texto, 3:1 para ícones/bordas).
- Navegação completa por teclado; ponteiro é alternativa, nunca requisito.
- Sem informação por cor isolada.
- Respeito a `prefers-reduced-motion`.

## Visual Accessibility

- Tokens `pv-*` medidos em `docs/COLOR_SYSTEM.md` e `DESIGN.md`
  (texto ≥ 15,9:1 no escuro e 17,7:1 no claro; muted/faint ≥ 4,5:1).
- Foco visível: `outline: 2px solid var(--pv-accent-solid)` + offset 2 px.
- Texto ≥ 12 px em labels e ≥ 13 px em corpo; zoom 200% sem perda de conteúdo.
- Estado por ícone + texto + cor; `Badge` com variante semântica e rótulo.
- Contraste de tints semânticos já validado nos dois temas.

## Motor Accessibility

- Tab/Shift+Tab em ordem visual; `Esc` fecha modais e devolve foco.
- Alvos ≥ 44 px (`min-h-11`) nas ações do módulo NFS-e; os sizes `sm`/`icon-xs`
  do botão global não bastam para este módulo.
- Combobox: `↑`/`↓` navega, `Enter` seleciona, `Esc` fecha.
- Atalhos globais não dependem de combinações de três teclas; `Ctrl+L`
  bloqueia sessão de qualquer ponto.

## Cognitive Accessibility

- Prévia fiscal antes de qualquer ato com efeito fiscal.
- Timeout **nunca** dispara reenvio automático; exige "Verificar status".
- Erros traduzidos para linguagem contábil, com **uma** ação concreta e
  código de correlação para suporte.
- Representação explícita: "em nome de X", com autoria registrada.
- Textos curtos e previsíveis; sem termos de jargão sem explicação.

## Auditory Accessibility

Não aplicável: o produto não emite áudio obrigatório para informação.
Notificações visuais (`aria-live` + Sonner com `richColors=false`).

## Platform Accessibility API Integration

- Windows: leitor de tela via navegador/Chromium (NVDA/Windows Narrator).
- `aria-live="polite"` para contagem de sugestões, estado do job e erros.
- `aria-invalid` + `aria-describedby` em campos inválidos; `role="alert"` em erros.
- Radix Dialog/AlertDialog: foco preso, `Esc`, `aria-label` no fechamento.
- `skip link` e `<main id="app-content" tabIndex={-1}>` já presentes no AppShell.

## Per-Feature Accessibility Matrix

| Recurso | Requisito | Verificação |
| --- | --- | --- |
| Combobox de códigos fiscais | `role=combobox`, `aria-expanded`, `aria-controls`, `aria-activedescendant`, `aria-autocomplete=list` | leitor de tela anuncia código, descrição e origem |
| Sugestão de cidade/CEP | diff confirmado antes de aplicar; sem escrita silenciosa | teclado aplica/cancela |
| Prévia fiscal | foco preso; `Ctrl+Enter` envia; `Esc` cancela | Tab não sai do modal |
| Estados da nota | ícone + texto + cor; `aria-live` na mudança | daltonismo e leitor de tela |
| Listagem | tabela com cabeçalhos e filtros alcançáveis; visões salvas por teclado | `Ctrl+F` foca busca |
| Exportação em lote | progresso com `role=progressbar` e `aria-valuenow`; falhas listadas | leitor de tela anuncia contagem |
| Dashboard | sem dados de tomador; uso de recurso em texto | RBAC visível |

## Accessibility Test Plan

1. Navegar a emissão completa só com teclado (cliente → tomador → serviço →
   valores → prévia → envio).
2. Verificar foco visível em todos os controles e foco preso/ devolvido no modal.
3. `axe`/Playwright: zero violações críticas/altas em 1440, 1024, 768, 390.
4. Medir contraste dos tokens nos dois temas (já medido; revalidar ao alterar tokens).
5. Simular `prefers-reduced-motion: reduce`: sem transform/spinner contínuo.
6. Zoom 200%: nenhum corte de rótulo de vigência nos comboboxes.

## Known Intentional Limitations

- `icon-xs` (h-8) e sizes `sm` (h-9) do botão global ficam abaixo de 44 px;
  fora do módulo NFS-e são herdados — corrigir na Fase 4 se usados em ação principal.
- Algumas telas legadas ainda usam `text-red-600 dark:text-red-400`; aceitável
  enquanto o par aprovado for equivalente, migrar para `--pv-*`.

## Audit History

| Data | Auditoria | Resultado |
| --- | --- | --- |
| 02/dez/2026 | Time de Design (Fase 4 — web-design-guidelines) | a executar no protótipo |

## External Resources

- WCAG 2.2 — https://www.w3.org/TR/WCAG22/
- Web Interface Guidelines — https://github.com/vercel-labs/agent-skills/tree/main/skills/web-design-guidelines

## Open Questions

- Avaliar teste com NVDA real no Windows ( o ambiente desta sessão não tem leitor de tela ).
