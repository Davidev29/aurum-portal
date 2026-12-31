/**
 * Classificação das âncoras de protocolo/código de barras.
 *
 * O wizard grava o papel `barcode` ("Código de barras" da guia de pagamento)
 * como `type: 'protocol'` e `fieldName: 'codigo_barras'`. Sem distinguishing o
 * nome, um molde de guia exigiria `isOfficialProtocol` sobre uma linha
 * digitável de 44–47 dígitos e nunca poderia ser protocolado automaticamente.
 * A fonte única desta distinção evita divergência entre `prepareArchive` e
 * `registerProtocol`.
 */
import type { DocumentAnchor } from './types'

export function isPaymentGuideBarcodeAnchor(
  anchor: Pick<DocumentAnchor, 'type' | 'fieldName'>,
): boolean {
  return anchor.type === 'protocol' && /barras|barcode|linha[_-]?digit/i.test(anchor.fieldName)
}

/** true somente quando o molde exige identificador de protocolo oficial. */
export function hasOfficialProtocolAnchor(anchors: readonly DocumentAnchor[]): boolean {
  return anchors.some(
    (anchor) => anchor.type === 'protocol' && !isPaymentGuideBarcodeAnchor(anchor),
  )
}

/** Âncora que fornece o protocolo oficial (ou null quando o molde só tem barras). */
export function officialProtocolAnchor(anchors: readonly DocumentAnchor[]): DocumentAnchor | null {
  return (
    anchors.find((anchor) => anchor.type === 'protocol' && !isPaymentGuideBarcodeAnchor(anchor)) ??
    null
  )
}
