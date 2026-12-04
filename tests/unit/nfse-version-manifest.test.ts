import { describe, expect, it } from 'vitest'
import {
  NFSE_VERSION_MANIFEST,
  getNfseArtifactManifest,
  getNfseEnvironmentManifest,
  listPendingManifestArtifacts,
} from '../../electron/main/nfse/domain/nfse-version-manifest'

describe('nfse version manifest scaffold', () => {
  it('expõe manifestos para produção e homologação', () => {
    expect(NFSE_VERSION_MANIFEST.schemaVersion).toBe(1)
    expect(getNfseEnvironmentManifest('producao').ambiente).toBe('producao')
    expect(getNfseEnvironmentManifest('homologacao').ambiente).toBe('homologacao')
  })

  it('contém artefatos críticos com status explícito', () => {
    const xsdProd = getNfseArtifactManifest('producao', 'xsd')
    expect(xsdProd).toBeDefined()
    expect(xsdProd?.kind).toBe('xsd')
    expect(xsdProd?.version).toBeTruthy()
    expect(['confirmed', 'pending', 'superseded', 'unknown']).toContain(xsdProd?.status)
  })

  it('lista pendências para impedir falsa conformidade', () => {
    const pending = listPendingManifestArtifacts('producao')
    expect(pending.length).toBeGreaterThan(0)
    expect(pending.some((p) => p.sha256 === 'PENDENTE' || p.status === 'pending')).toBe(true)
  })
})
