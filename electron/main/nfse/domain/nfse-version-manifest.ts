/**
 * Manifesto de versões/layout por ambiente — NFS-e Nacional.
 *
 * NÃO é prova de conformidade oficial. Valores preenchidos com o que está
 * congelado no código/docs; campos não confirmados ficam como PENDENTE.
 * Usar como fonte única para auditoria, snapshot de emissão e drift-check.
 *
 * CONFIRMAR NO XSD/NT: hashes reais dos pacotes ZIP/XSD, vigências exatas,
 * URLs canônicas por ambiente e artefatos de Produção Restrita vs Produção.
 */

export type NfseAmbienteManifest = 'producao' | 'homologacao'

export type NfseArtifactKind =
  | 'xsd'
  | 'anexo_i'
  | 'anexo_ii'
  | 'anexo_vi'
  | 'anexo_vii'
  | 'nt_009'
  | 'nt_008'
  | 'anexo_b'
  | 'anexo_c'

export type NfseArtifactStatus = 'confirmed' | 'pending' | 'superseded' | 'unknown'

export interface NfseArtifactManifest {
  kind: NfseArtifactKind
  /** Nome humano/identificador do artefato. */
  name: string
  /** Versão declarada na documentação oficial. */
  version: string
  /** Data da versão/publicação (ISO-8601 YYYY-MM-DD) quando conhecida. */
  publishedAt: string | null
  /** URL oficial de origem; PENDENTE quando não capturada. */
  sourceUrl: string | null
  /** SHA-256 do pacote/arquivo oficial; PENDENTE até download verificado. */
  sha256: string | null
  /** Início de vigência no ambiente, se aplicável. */
  effectiveFrom: string | null
  /** Fim de vigência, se aplicável. */
  effectiveUntil: string | null
  status: NfseArtifactStatus
  notes?: string
}

export interface NfseEnvironmentManifest {
  ambiente: NfseAmbienteManifest
  /** Identificador do pacote de leiaute adotado neste ambiente. */
  leiauteVersion: string
  /** Última verificação manual/automatizada contra fonte oficial. */
  lastVerifiedAt: string | null
  artifacts: NfseArtifactManifest[]
}

export interface NfseVersionManifest {
  schemaVersion: 1
  generatedAt: string
  environments: Record<NfseAmbienteManifest, NfseEnvironmentManifest>
}

const PENDENTE_SHA = 'PENDENTE'
const PENDENTE_URL = 'PENDENTE'

/**
 * Manifesto congelado (baseline). Atualizar somente com evidência de versão/hash
 * por ambiente. NÃO usar para afirmar conformidade em produção.
 */
export const NFSE_VERSION_MANIFEST: NfseVersionManifest = {
  schemaVersion: 1,
  generatedAt: '2026-12-03',
  environments: {
    producao: {
      ambiente: 'producao',
      leiauteVersion: '1.01',
      lastVerifiedAt: '2026-12-03',
      artifacts: [
        {
          kind: 'xsd',
          name: 'NFSe-ESQUEMAS_XSD-v1.01',
          version: 'v1.01-20260209',
          publishedAt: '2026-02-09',
          sourceUrl: PENDENTE_URL,
          sha256: PENDENTE_SHA,
          effectiveFrom: null,
          effectiveUntil: null,
          status: 'pending',
          notes:
            'CONFIRMAR NO XSD/NT: hash real do pacote ZIP/XSD de Produção. Nome/data coletados do hub oficial (doc 02).',
        },
        {
          kind: 'anexo_i',
          name: 'SEFIN_ADN DPS_NFSe',
          version: 'v1.01-20260209',
          publishedAt: '2026-02-09',
          sourceUrl: PENDENTE_URL,
          sha256: PENDENTE_SHA,
          effectiveFrom: null,
          effectiveUntil: null,
          status: 'pending',
          notes: 'CONFIRMAR NO XSD/NT: layout completo de campos/grupos e regras condicionais.',
        },
        {
          kind: 'anexo_ii',
          name: 'SEFIN_ADN PEDREGEVT_EVT',
          version: 'v1.01-20260122',
          publishedAt: '2026-01-22',
          sourceUrl: PENDENTE_URL,
          sha256: PENDENTE_SHA,
          effectiveFrom: null,
          effectiveUntil: null,
          status: 'pending',
          notes: 'Eventos devem ser validados como XML assinado; CONFIRMAR NO XSD/NT.',
        },
        {
          kind: 'anexo_vi',
          name: 'Anexo VI - Leiaute RTC IBSCBS',
          version: 'v1.04.02',
          publishedAt: null,
          sourceUrl: PENDENTE_URL,
          sha256: PENDENTE_SHA,
          effectiveFrom: null,
          effectiveUntil: null,
          status: 'pending',
          notes:
            'CONFIRMAR NO XSD/NT: grupos IBSCBS completos, pAliqEfet, verCalcIBSCBS, vAjusteBC.',
        },
        {
          kind: 'anexo_vii',
          name: 'Anexo VII - IndOp IBSCBS',
          version: 'v1.03.00',
          publishedAt: null,
          sourceUrl: PENDENTE_URL,
          sha256: PENDENTE_SHA,
          effectiveFrom: null,
          effectiveUntil: null,
          status: 'pending',
          notes: 'CONFIRMAR NO XSD/NT: vigências de cIndOp/CBS por operação.',
        },
        {
          kind: 'nt_009',
          name: 'NT 009 - IBS/CBS',
          version: 'v1.02',
          publishedAt: '2026-10-23',
          sourceUrl: PENDENTE_URL,
          sha256: PENDENTE_SHA,
          effectiveFrom: null,
          effectiveUntil: null,
          status: 'pending',
          notes: 'CONFIRMAR NO XSD/NT: regras de negócio e campos RTC obrigatórios por cenário.',
        },
        {
          kind: 'nt_008',
          name: 'NT 008 - DANFSe',
          version: 'PENDENTE',
          publishedAt: null,
          sourceUrl: PENDENTE_URL,
          sha256: PENDENTE_SHA,
          effectiveFrom: null,
          effectiveUntil: null,
          status: 'pending',
          notes: 'CONFIRMAR NO XSD/NT: layout DANFSe oficial; API DANFSe ADN v1.0 desativada.',
        },
        {
          kind: 'anexo_b',
          name: 'NBS2/Lista Serviço Nacional',
          version: 'v1.01-20260122',
          publishedAt: '2026-01-22',
          sourceUrl: PENDENTE_URL,
          sha256: PENDENTE_SHA,
          effectiveFrom: null,
          effectiveUntil: null,
          status: 'pending',
        },
        {
          kind: 'anexo_c',
          name: 'IndOp IBSCBS (Anexo C)',
          version: 'v1.01',
          publishedAt: null,
          sourceUrl: PENDENTE_URL,
          sha256: PENDENTE_SHA,
          effectiveFrom: null,
          effectiveUntil: null,
          status: 'pending',
        },
      ],
    },
    homologacao: {
      ambiente: 'homologacao',
      leiauteVersion: '1.01',
      lastVerifiedAt: '2026-12-03',
      artifacts: [
        {
          kind: 'xsd',
          name: 'XSD Produção Restrita',
          version: '20261124',
          publishedAt: '2026-11-24',
          sourceUrl:
            'https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/esquemas-xsd-producao-restrita-20261124.zip',
          sha256: '1ca83c1a7929f6d5684c9a17700fe3d3a375e4ea12b7ccb832bfc369768902c0',
          effectiveFrom: null,
          effectiveUntil: null,
          status: 'confirmed',
          notes:
            'BAIXADO+HASH 2026-12-03 (artefatos-oficiais/2026-12-03). Confirmar vigência e diferenças vs Produção antes de promover.',
        },
        {
          kind: 'anexo_i',
          name: 'Anexo I Produção Restrita',
          version: 'v1.01-20261124',
          publishedAt: '2026-11-24',
          sourceUrl:
            'https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/anexo_i-sefin_adn-dps_nfse-snnfse_prodrest-v1-01-20261124.xlsx',
          sha256: 'cf4d1d36daae5600060db2b36d9a84a703aa209cb099a0abbd7d3793c3e7e928',
          effectiveFrom: null,
          effectiveUntil: null,
          status: 'confirmed',
          notes: 'BAIXADO+HASH 2026-12-03; reconciliar com Anexo I de Produção antes do go-live.',
        },
        {
          kind: 'anexo_ii',
          name: 'Anexo II Produção Restrita',
          version: 'v1.01-20261020',
          publishedAt: '2026-10-20',
          sourceUrl:
            'https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/anexo_ii-sefin_adn-pedregevt_evt-snnfse_prodrest-v1-01-20261020.xlsx',
          sha256: '6e0660d18def5dc674923f0e2f3731ada5bdbfac966f1dc615c090104d28688d',
          effectiveFrom: null,
          effectiveUntil: null,
          status: 'confirmed',
          notes: 'BAIXADO+HASH 2026-12-03; confirmar diferenças vs Produção.',
        },
        {
          kind: 'anexo_b',
          name: 'NBS2/Lista Serviço Nacional Produção Restrita',
          version: 'v1.01-20260122',
          publishedAt: '2026-01-22',
          sourceUrl:
            'https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/anexo_b-nbs2-lista_servico_nacional-snnfse-prodrest-v1-01-20260122.xlsx',
          sha256: '1c07fd27ea447adca6c55efef3bb1de1efd97dfe4bac019389844dad9d86fd35',
          effectiveFrom: null,
          effectiveUntil: null,
          status: 'confirmed',
          notes: 'BAIXADO+HASH 2026-12-03; confirmar equivalência com produção.',
        },
        {
          kind: 'anexo_c',
          name: 'IndOp IBSCBS Produção Restrita',
          version: 'v1.01-20260122',
          publishedAt: '2026-01-22',
          sourceUrl:
            'https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/anexo_c-indop_ibscbs-snnfse-prodrest-v1-01-20260122.xlsx',
          sha256: 'f13b08dc802e82c3c43d591d06575922095595a17c94e61bc4a37c41633a744b',
          effectiveFrom: null,
          effectiveUntil: null,
          status: 'confirmed',
          notes: 'BAIXADO+HASH 2026-12-03; confirmar equivalência com RTC/produção.',
        },
        {
          kind: 'anexo_vi',
          name: 'Anexo VI - Leiaute RTC IBSCBS',
          version: 'v1.04.02',
          publishedAt: null,
          sourceUrl: PENDENTE_URL,
          sha256: PENDENTE_SHA,
          effectiveFrom: null,
          effectiveUntil: null,
          status: 'pending',
          notes: 'CONFIRMAR NO XSD/NT: mesma versão do RTC; vigência pode diferir por ambiente.',
        },
        {
          kind: 'nt_009',
          name: 'NT 009 - IBS/CBS',
          version: 'v1.02',
          publishedAt: '2026-10-23',
          sourceUrl: PENDENTE_URL,
          sha256: PENDENTE_SHA,
          effectiveFrom: null,
          effectiveUntil: null,
          status: 'pending',
        },
      ],
    },
  },
}

export function getNfseEnvironmentManifest(
  ambiente: NfseAmbienteManifest,
): NfseEnvironmentManifest {
  return NFSE_VERSION_MANIFEST.environments[ambiente]
}

export function getNfseArtifactManifest(
  ambiente: NfseAmbienteManifest,
  kind: NfseArtifactKind,
): NfseArtifactManifest | undefined {
  return getNfseEnvironmentManifest(ambiente).artifacts.find((a) => a.kind === kind)
}

export function listPendingManifestArtifacts(
  ambiente?: NfseAmbienteManifest,
): Array<NfseArtifactManifest & { ambiente: NfseAmbienteManifest }> {
  const envs: NfseAmbienteManifest[] = ambiente ? [ambiente] : ['producao', 'homologacao']
  const out: Array<NfseArtifactManifest & { ambiente: NfseAmbienteManifest }> = []
  for (const env of envs) {
    for (const artifact of getNfseEnvironmentManifest(env).artifacts) {
      if (artifact.status === 'pending' || artifact.sha256 === PENDENTE_SHA) {
        out.push({ ...artifact, ambiente: env })
      }
    }
  }
  return out
}
