import { describe, expect, it } from 'vitest'
import { parseNfseXml } from '@/lib/nfse-xml-import'

const DPS_NACIONAL = `<?xml version="1.0" encoding="UTF-8"?>
<DPS xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01">
  <infDPS Id="DPS000010000000001">
    <serie>00001</serie>
    <prest><CNPJ>11222333000181</CNPJ><xNome>Prestador Ltda</xNome></prest>
    <toma>
      <CNPJ>12345678000195</CNPJ>
      <xNome>Tomador Exemplo Ltda</xNome>
      <ender><xLgr>Av. Paulista</xLgr><nro>1000</nro><xBairro>Bela Vista</xBairro><xMun>Sao Paulo</xMun><cMun>3550308</cMun><UF>SP</UF><CEP>01310100</CEP></ender>
      <email>financeiro@exemplo.com.br</email>
    </toma>
    <serv><cTribNac>010101</cTribNac><cTribMun>0012</cTribMun><NBS>101011100</NBS><xDescServ>Consultoria mensal</xDescServ></serv>
    <valores><vServ>10000.00</vServ><vDescIncond>0.00</vDescIncond><vBC>10000.00</vBC><pAliq>5.00</pAliq><vISS>500.00</vISS><vPis>65.00</vPis><vCofins>300.00</vCofins><vIrrf>150.00</vIrrf><indRet>2</indRet></valores>
    <IBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib><cIndOp>100301</cIndOp></IBSCBS>
  </infDPS>
</DPS>`

const XML_MUNICIPAL = `<?xml version="1.0" encoding="utf-8"?>
<Nota>
  <Prestador><Cnpj>11222333000181</Cnpj><RazaoSocial>Prestador Ltda</RazaoSocial></Prestador>
  <Tomador>
    <CPF>52998224725</CPF>
    <Nome>Fulano de Tal</Nome>
    <Endereco><Logradouro>Rua das Flores</Logradouro><Numero>42</Numero><Bairro>Centro</Bairro><Cidade>Campinas</Cidade><UF>SP</UF><CEP>13010000</CEP></Endereco>
  </Tomador>
  <Servico>
    <CodigoTributacaoMunicipio>0012</CodigoTributacaoMunicipio>
    <Discriminacao>Auditoria contábil</Discriminacao>
    <Aliquota>2.00</Aliquota>
    <ValorServicos>5000.00</ValorServicos>
  </Servico>
</Nota>`

describe('nfse-xml-import', () => {
  it('extrai serviço + tomador do padrão nacional', () => {
    const parsed = parseNfseXml(DPS_NACIONAL)
    expect(parsed.origem).toBe('padrao-nacional')
    expect(parsed.servico.cTribNac).toBe('010101')
    expect(parsed.servico.cTribMun).toBe('0012')
    expect(parsed.servico.nbs).toBe('101011100')
    expect(parsed.servico.cst).toBe('000')
    expect(parsed.servico.cClassTrib).toBe('000001')
    expect(parsed.servico.cIndOp).toBe('100301')
    expect(parsed.servico.aliquotaIss).toBe('5,00')
    expect(parsed.servico.descricao).toBe('Consultoria mensal')
    // Retenções derivadas de valor ÷ base do documento.
    expect(parsed.servico.pisAliq).toBe('0,65')
    expect(parsed.servico.cofinsAliq).toBe('3,00')
    expect(parsed.servico.irrfAliq).toBe('1,50')
    expect(parsed.tomador.documento).toBe('12345678000195')
    expect(parsed.tomador.nome).toBe('Tomador Exemplo Ltda')
    expect(parsed.tomador.municipio).toBe('Sao Paulo')
    expect(parsed.tomador.uf).toBe('SP')
    expect(parsed.tomador.cMun).toBe('3550308')
    expect(parsed.avisos).toHaveLength(1) // aviso de preenchimento manual
    // Regra de parametrização: só códigos aplicam automaticamente.
    const auto = Object.fromEntries(parsed.mapeados.map((m) => [m.rotulo, m.auto]))
    expect(auto['cTribNac']).toBe(true)
    expect(auto['cTribMun']).toBe(true)
    expect(auto['NBS']).toBe(true)
    expect(auto['CST']).toBe(true)
    expect(auto['cClassTrib']).toBe(true)
    expect(auto['cIndOp']).toBe(true)
    expect(auto['Alíquota ISS']).toBe(false)
    expect(auto['Descrição']).toBe(false)
    expect(auto['PIS (XML)']).toBe(false)
  })

  it('extrai por melhor esforço do layout municipal', () => {
    const parsed = parseNfseXml(XML_MUNICIPAL)
    expect(parsed.servico.cTribMun).toBe('0012')
    expect(parsed.servico.descricao).toBe('Auditoria contábil')
    expect(parsed.servico.aliquotaIss).toBe('2,00')
    expect(parsed.servico.vServ).toBe('5000.00')
    expect(parsed.tomador.documento).toBe('52998224725')
    expect(parsed.tomador.nome).toBe('Fulano de Tal')
    expect(parsed.tomador.uf).toBe('SP')
    expect(parsed.origem).not.toBe('padrao-nacional')
  })

  it('retorna avisos em vez de lançar para XML estranho', () => {
    const parsed = parseNfseXml('<Pedido><Item>caneta</Item></Pedido>')
    expect(parsed.mapeados).toHaveLength(0)
    expect(parsed.avisos.length).toBeGreaterThan(0)
  })

  it('recusa arquivo vazio e acima de 2 MB', () => {
    expect(parseNfseXml('').avisos.length).toBeGreaterThan(0)
    expect(parseNfseXml('a'.repeat(2 * 1024 * 1024 + 1)).avisos[0]).toMatch(/2 MB/)
  })

  it('ignora DOCTYPE/comentários sem executar nada', () => {
    const evil = `<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><!-- c --><DPS><infDPS><serv><cTribNac>010101</cTribNac></serv></infDPS></DPS>`
    const parsed = parseNfseXml(evil)
    expect(parsed.servico.cTribNac).toBe('010101')
  })
})
