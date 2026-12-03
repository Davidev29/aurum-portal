import { test, expect } from '@playwright/test'
import type { PortalTestWindow } from './helpers/portal-window'
import path from 'node:path'
import { launchAurumBitPortal, createUserDataDir, removeUserDataDir } from './helpers/app'

test('diagnostico de injecao de certificado', async () => {
  const userData = createUserDataDir()
  const { app, page } = await launchAurumBitPortal({ userData })
  try {
    const pfxPath = path.resolve(process.cwd(), 'scripts/spike/.certs/spike-a1-test.pfx')
    const imported = await page.evaluate(
      async (args) => {
        return (globalThis as unknown as PortalTestWindow).aurumBitPortal.certificates.import({
          filePath: args.pfxPath,
          password: args.password,
          install: true,
          consent: true,
        })
      },
      { pfxPath, password: 'SpikeSenha123!' },
    )
    console.log('IMPORTED:', JSON.stringify(imported))
    const certId = imported?.items?.[0]?.certificateId
    expect(certId).toBeTruthy()
    if (!certId) throw new Error('Importacao de teste nao retornou certificateId')
    const result = await page.evaluate(async (id) => {
      return (globalThis as unknown as PortalTestWindow).aurumBitPortal.certificates.test(id)
    }, certId)
    console.log('TEST RESULT:', JSON.stringify(result))
    expect(result.ok).toBe(true)
  } finally {
    await app.close()
    removeUserDataDir(userData)
  }
})
