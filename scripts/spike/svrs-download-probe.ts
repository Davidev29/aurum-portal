/**
 * Sondagem de calibração do Download XML do Portal DFe SVRS.
 * Uso: npx tsx scripts/spike/svrs-download-probe.ts <thumbprint-sha1> [chave] [saida] [url]
 * Exporta o A1 do Windows apenas em memória, abre a página por mTLS, lê o
 * formulário e (com chave) o submete. NUNCA loga PFX, senha ou certificado.
 */
import { writeFileSync } from 'node:fs'
import { exportPfxFromWindowsStore } from '../../electron/main/certificates/windows-store'
import { createMtlsFetch } from '../../electron/main/nfse/infrastructure/mtls-transport'

const BASE = 'https://dfe-portal.svrs.rs.gov.br'

function inputsDoFormulario(html: string): Record<string, string> {
  const form = html.match(/<form[^>]*id="frmDownloadXmlDfe"[\s\S]*?<\/form>/i)?.[0] ?? ''
  const out: Record<string, string> = {}
  for (const m of form.matchAll(/<input\b([^>]*)>/gi)) {
    const attrs = m[1] ?? ''
    const name = attrs.match(/\bname="([^"]+)"/i)?.[1]
    if (!name) continue
    const tipo = attrs.match(/\btype="([^"]+)"/i)?.[1]?.toLowerCase() ?? 'text'
    if (tipo === 'radio' && !/\bchecked="(?:true|checked)"/i.test(attrs)) continue
    out[name] = attrs.match(/\bvalue="([^"]*)"/i)?.[1] ?? ''
  }
  return out
}

async function main(): Promise<void> {
  const thumb = (process.argv[2] ?? process.env.SVRS_CERT_THUMBPRINT ?? '').trim()
  const chave = (process.argv[3] ?? '').replace(/\D/g, '')
  const saida = process.argv[4] ?? 'svrs-download.bin'
  const url = process.argv[5] ?? `${BASE}/NFESSL/DownloadXMLDFe`
  if (!thumb) throw new Error('informe o thumbprint SHA-1 do certificado')
  const material = await exportPfxFromWindowsStore(thumb)
  const fetchImpl = createMtlsFetch({ pfx: material.pfx, passphrase: material.password })

  const res = await fetchImpl(url, { headers: { Accept: 'text/html' } })
  const html = await res.text()
  const formTag = html.match(/<form[^>]*id="frmDownloadXmlDfe"[^>]*>/i)?.[0] ?? ''
  const action = formTag.match(/\baction="([^"]+)"/i)?.[1]
  console.log(`GET HTTP ${res.status} bytes=${html.length} action=${action ?? '-'}`)
  const campos = inputsDoFormulario(html)
  console.log(`campos: ${JSON.stringify(campos)}`)
  if (!chave) {
    writeFileSync(saida, html)
    const links = [...html.matchAll(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)]
      .map(
        (m) =>
          `${m[1]} :: ${(m[2] ?? '')
            .replace(/<[^>]+>/g, '')
            .replace(/\s+/g, ' ')
            .trim()}`,
      )
      .filter((l) => /xml|download|cte|mdfe|nfe|consulta/i.test(l))
    console.log(`html em ${saida}`)
    console.log(links.slice(0, 40).join('\n'))
    return
  }
  if (!action) return

  const body = new URLSearchParams({ ...campos, ChaveAcessoDfe: chave })
  const post = await fetchImpl(new URL(action, BASE).toString(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'text/html,application/xml',
    },
    body: body.toString(),
  })
  const buf = Buffer.from(await post.arrayBuffer())
  writeFileSync(saida, buf)
  console.log(`POST HTTP ${post.status} bytes=${buf.length} -> ${saida}`)
  const texto = buf.toString('utf8')
  const xml = texto.match(/var\s+stringJson\s*=\s*(\{[\s\S]*?\})\s*;/)?.[1]
  if (xml) {
    try {
      const obj = JSON.parse(xml) as { xml?: string }
      console.log(`stringJson.xml: ${obj.xml ? `${obj.xml.length} bytes` : 'ausente'}`)
    } catch {
      console.log('stringJson presente mas não parseável')
    }
  } else {
    const erro =
      texto.match(/data-valmsg-for="ErroConsulta"[^>]*>([^<]*)</i)?.[1] ??
      texto.match(/class="[^"]*text-danger[^"]*"[^>]*>([^<]{5,300})</i)?.[1] ??
      ''
    console.log(`sem XML na resposta; erro visível: ${erro.trim() || '(nenhum)'}`)
  }
}

void main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exitCode = 1
})
