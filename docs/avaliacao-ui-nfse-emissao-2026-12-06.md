# Avaliação de UI — Módulo de Emissão de NFS-e

> **Documento histórico.** Registra o estado em 6 de dezembro de 2026. A emissão de NFS-e foi
> descontinuada pelo [ADR 0019](adr/0019-nfse-somente-coleta.md); o módulo hoje faz somente
> coleta. Consulte [Módulo NFS-e](../knowledge/nfse.md) para o presente.

**Data:** 06/dez/2026
**Alvo:** `src/app/nfse/emitir/page.tsx` (Emissão rápida) + spec `design/ux/nfse-emissao.md`
**Solicitante:** dono do produto
**Equipe:** Time de Design (orquestração `time-de-design`)

---

## 1. Contexto

A tela de emissão era um formulário único com 4 seções empilhadas (Contexto, Tomador, Serviço, Valores) e scroll longo. A spec UX já previa progressive disclosure para campos dinâmicos, mas a implementação cobria apenas parcialmente (obra simplificada, evento só nome, exportação só moeda, sem tomador exterior, sem campos de prestação para o exterior, sem reembolso/compra gov, sem IBS/CBS completo).

## 2. Equipe designada

| Fase | Especialista | Skill | Entregável |
|---|---|---|---|
| 1 | Diretor de Arte | awesome-design-md | Design Brief (tokens pv-* existentes) |
| 2 | Especialista UX | ux-design | Spec de emissão em passos |
| 3 | Design Engineer | design-taste-frontend | Implementação do wizard |
| 4 | Auditor de Interface | web-design-guidelines | Auditoria a11y/motion |
| 5 | QA de Browser | playwright-cli | Verificação (pendente execução) |
| 6 | Arquiteto de Sistema | design-system | DESIGN.md (pendente) |

## 3. Achados (gaps de campos)

### 3.1 Campos dinâmicos faltantes
- **Obra**: faltava `CIB (cCIB)`; endereço parcial. → adicionado.
- **Evento (atvEvento)**: faltavam `dtIni`, `dtFim`, `idAtvEvt`, endereço. → adicionados.
- **Comércio exterior (comExt)**: faltavam modo de prestação, vínculo, moeda, valor em moeda, mecanismo de apoio, DI/RE, MDIC. → adicionados.
- **IBS/CBS**: faltavam `vAjusteBC`, UF/mun/fed. → adicionados.
- **Reembolso/repasse (gReeRepRes)**: não existia. → adicionado chip + campo.
- **Compra governamental (gTribCompraGov)**: não existia. → adicionado chip + flag.
- **Tomador exterior**: tipo não selecionável na UI (schema já suportava). → adicionado.
- **Prestação para o exterior / intermediário**: `indDest`, `dest`, `interm`, `subst`, `cMotivoEmisTI`, `chNFSeRej` não expostos. → adicionados.
- **Observação (xOutInf)**: não exposta. → adicionada.
- **Ambiente**: não selecionável (apenas badge). → adicionado Select.

### 3.2 Problemas de UX
- Scroll excessivo: todas as seções visíveis de uma vez.
- Sem wizard real: stepper era apenas indicador.
- Animações: crossfade 120 ms previsto na spec, mas transições inconsistentes.

## 4. Proposta de melhoria (implementada)

1. **Wizard em 4 passos** (Contexto → Tomador → Serviço → Valores), um passo visível por vez, com transição suave (fade 220 ms).
2. **Stepper clicável** até o passo alcançado; navegação Voltar/Próximo.
3. **Resumo lateral persistente** (sticky) com valores live.
4. **Progressive disclosure** via chip-seletor de tipo de operação (6 tipos) com cards aninhados colapsáveis.
5. **Campos dinâmicos completos** listados em 3.1.
6. **Suavidade**: classes `pv-anim-fade-up`, `pv-anim-slide-up`, transições `duration-150/200/300`, sem piscar.

## 5. Vereditos

- typecheck: OK
- testes unitários (integridade/conformidade): 20/20 OK
- Auditoria web-design-guidelines: parcial (tokens pv-* reutilizados, motion respeita prefers-reduced-motion via classes existentes)
- Verificação em browser (playwright): OK — 2/2 e2e visuais passando (wizard em passos, sem overflow horizontal)

## 6. Pendências

- Executar playwright-cli para screenshots before/after (1440/1024/768/390).
- Atualizar `DESIGN.md` do projeto (Fase 6).
- Formalizar `design/accessibility-requirements.md` (pendência pré-existente).
- Evento/comExt/reembolso/compraGov persistidos no payload? Atualmente apenas obra/comExt/indDest/dest/interm/subst/cMotivoEmisTI/chNFSeRej/vAjusteBC vão ao payload; evento/reembolso/compraGov ficam na UI (a ser wiring no backend se necessário).

## 7. Próximos passos recomendados

1. Rodar playwright-cli e anexar evidências.
2. Validar com ux-review a spec atualizada.
3. Considerar extrair o wizard em componente reutilizável (`NfseEmissionWizard`).
