# Proposta de reunião — Time de Design · Animação líquida dos steps (NFS-e)

> **Documento histórico.** Registra a proposta de 6 de dezembro de 2026 para o stepper de
> emissão, que não existe mais. Consulte
> [Padrão atual do módulo NFS-e](../../docs/NFSE_PADRAO_ATUAL.md) para o presente.

**Status:** Proposta enviada ao Time de Design para apreciação
**Data:** 06/dez/2026
**Alvo:** `src/app/nfse/emitir/page.tsx` (stepper do wizard) + `src/app/globals.css`
**Orquestração:** skill `time-de-design`

---

## Convite para reunião

**Pauta:** Revisar e aprovar a microanimação "onda líquida" no stepper de emissão da NFS-e,
garantindo coerência com o sistema visual `pv-*` e contenção estrita na área de cada step.

**Participantes convidados**
- Dono do produto (aprovação final da direção)
- Especialista UX (`ux-design`) — spec de interação
- Design Engineer (`design-taste-frontend`) — implementação
- Auditor de Interface (`web-design-guidelines`) — a11y / reduced-motion
- QA de Browser (`playwright-cli`) — verificação em viewport real

**Duração sugerida:** 30 min
**Formato:** 10 min demonstração · 10 min revisão de critérios · 10 min veredito

### Agenda
1. Demonstração do wizard em passos (Contexto → Tomador → Serviço → Valores).
2. Apresentação da animação proposta (onda com avanço escalonado).
3. Revisão de contenção: `overflow: hidden` + `isolation: isolate` no pill.
4. Revisão de acessibilidade: `prefers-reduced-motion`, foco, `aria-current`.
5. Veredito: aprovar / ajustar / rejeitar.

---

## A proposta

Cada step é um pill com uma **onda líquida** que varre o interior da esquerda para a direita
quando o progresso avança. A onda é um gradiente radial translúcido com borda orgânica
(`border-radius` assimétrico), com leve rotação e mudança de altura (`scaleY`), simulando
um líquido que avança. O atraso por step (`70 ms × índice`) cria a sensação de uma onda
que percorre a barra.

### Decisões visuais
- **Direção:** líquida, porém contida — sem respingo fora do pill.
- **Duração:** 900 ms por onda, `var(--pv-ease-out-expo)`.
- **Cor:** herda o token do estado do step (`--pv-accent-solid` / `--pv-success-soft`);
  a onda usa branco translúcido (máx. 38%) para não competir com o texto.
- **Conteúdo:** texto envolto em `<span class="relative z-10">` acima da onda (`z-index: 0`).
- **Contenção:** `.pv-step-liquid { position: relative; overflow: hidden; isolation: isolate; }`.
- **Reduced motion:** `@media (prefers-reduced-motion: reduce)` desliga a animação
  (opacity: 0), mantendo apenas a troca de cor do step.

### O que NÃO fazer
- Não deixar a onda ultrapassar o pill (sem `overflow: visible`).
- Não usar azul/verde saturado na onda — ela é realce, não informação de estado.
- Não girar em laço infinito — a onda dispara uma vez por mudança de passo.
- Não piscar nem usar `opacity` abaixo de 0.6 em movimento rápido.
- Não perder `aria-current="step"` nem o foco do teclado.

### Implementação de referência

```css
@keyframes pv-step-wave {
  0%   { transform: translateX(-130%) scaleY(.55) rotate(-4deg); opacity: 0; }
  25%  { opacity: .9; }
  70%  { opacity: .65; }
  100% { transform: translateX(130%) scaleY(1.35) rotate(3deg); opacity: 0; }
}
.pv-step-liquid { position: relative; overflow: hidden; isolation: isolate; }
.pv-step-wave {
  position: absolute; inset: -80% -12%; z-index: 0; pointer-events: none;
  border-radius: 46% 54% 52% 48% / 52% 48% 46% 54%;
  background: radial-gradient(ellipse at 32% 50%,
    rgba(255,255,255,.38), rgba(255,255,255,.1) 52%, transparent 72%);
  animation: pv-step-wave 900ms var(--pv-ease-out-expo) both;
}
@media (prefers-reduced-motion: reduce) {
  .pv-step-wave { animation: none; opacity: 0; }
}
```

```tsx
<button className="pv-step pv-step-liquid ...">
  <span key={`${activeStep}-${s.id}`} className="pv-step-wave"
        style={{ animationDelay: `${s.id * 70}ms` }} aria-hidden="true" />
  <span className="relative z-10">{s.id}. {s.label}{done ? ' ✓' : ''}</span>
</button>
```

O `key` com `activeStep` força o remount da onda a cada progresso — é isso que
garante o "efeito de onda avançando" e não apenas uma animação estática.

---

## Critérios de aceite para a reunião

- [ ] A onda reinicia a cada mudança de passo (inclusive ao voltar).
- [ ] Nenhum pixel da onda ultrapassa o limite do pill em 1440/1024/768/390.
- [ ] `prefers-reduced-motion` desliga a onda sem perder o estado do step.
- [ ] Foco visível (2 px + offset 2 px) preservado; `aria-current` correto.
- [ ] Contraste do texto sobre a onda ≥ 4.5:1 (texto fica em `z-10`, onda translúcida).
- [ ] Sem `pageerror` e sem overflow horizontal no e2e visual.

## Veredito do Time de Design

Aguardando reunião. Implementação de referência já aplicada no código e pronta para
demonstração. Se aprovada, promover `.pv-step-wave` para o `DESIGN.md` do projeto.
