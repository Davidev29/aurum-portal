// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { buildSolicitarXmlScript } from '../../electron/main/dfe/dfe-saida-portal'

/**
 * Executa de verdade o script gerado para o portal num DOM mínimo. O teste
 * antigo só validava a sintaxe: o bug real de parênteses/`getDate()` passava.
 * jsdom não calcula layout, então todo elemento "visível" recebe um rect.
 */
function stubLayout() {
  Element.prototype.getBoundingClientRect = () =>
    ({
      width: 100,
      height: 20,
      top: 0,
      left: 0,
      right: 100,
      bottom: 20,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect
}

function run(competencia: string): string {
  // O script é uma IIFE: `return (IIFE)` captura o valor de retorno.
  return new Function(`return (${buildSolicitarXmlScript(competencia)})`)() as string
}

beforeEach(() => {
  document.body.innerHTML = ''
  stubLayout()
})

describe('DF-e SAÍDA — script de solicitação executado no DOM', () => {
  it('preenche input type=month e clica no envio', () => {
    document.body.innerHTML = `
      <a href="#">Documentos Fiscais</a>
      <a href="#">Solicitar XML</a>
      <input type="month" id="competencia" />
      <label>Emitidas pela sua empresa</label>
      <button type="button" id="enviar">Solicitar</button>
    `
    let cliques = 0
    document.getElementById('enviar')!.addEventListener('click', () => cliques++)

    expect(run('2024-02')).toBe('ok:solicitacao-enviada')
    expect((document.getElementById('competencia') as HTMLInputElement).value).toBe('2024-02')
    expect(cliques).toBe(1)
  })

  it('usa o último dia real do mês em ano bissexto (29/02/2024) e não bissexto', () => {
    document.body.innerHTML = `
      <a href="#">Documentos Fiscais</a>
      <a href="#">Solicitar XML</a>
      <input placeholder="Data inicial" />
      <input placeholder="Data final" />
      <label>Emitidas pela sua empresa</label>
      <button type="button">Solicitar</button>
    `
    expect(run('2024-02')).toBe('ok:solicitacao-enviada')
    const [inicial, final] = Array.from(document.querySelectorAll('input')) as HTMLInputElement[]
    expect(inicial!.value).toBe('01/02/2024')
    expect(final!.value).toBe('29/02/2024')

    document.body.innerHTML = `
      <a href="#">Documentos Fiscais</a>
      <a href="#">Solicitar XML</a>
      <input placeholder="Data inicial" />
      <input placeholder="Data final" />
      <label>Emitidas pela sua empresa</label>
      <button type="button">Solicitar</button>
    `
    expect(run('2026-12')).toBe('ok:solicitacao-enviada')
    const [ini2, fim2] = Array.from(document.querySelectorAll('input')) as HTMLInputElement[]
    expect(ini2!.value).toBe('01/12/2026')
    expect(fim2!.value).toBe('31/12/2026')
  })

  it('devolve manual quando o menu do portal não existe', () => {
    expect(run('2024-02')).toBe('manual:menu-documentos-fiscais-nao-encontrado')
  })
})
