'use client'

import * as React from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { Check, FolderOpen, HardDrive } from 'lucide-react'
import { filesApi, type RootPreviewResult } from '@/lib/files-api'
import { errorMessage } from '@/lib/api'
import { useInvalidate } from '@/lib/queries'
import { useInvalidateFiles } from '@/lib/files-queries'
import { RootPreviewDialog } from '@/components/files/root-preview-dialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'

const BENEFITS = [
  'PDFs e XMLs das notas coletadas ficam guardados e fáceis de abrir.',
  'Cada cliente ganha a sua estrutura de pastas, sem misturar documentos.',
  'Tudo fica no seu computador — nada é enviado para fora.',
] as const

/**
 * Único aviso de diretório da Central de notas fiscais.
 *
 * Substitui os banners empilhados (shell global + página + aba NFS-e) por um
 * modal que só aparece enquanto nenhum diretório base foi configurado. A
 * configuração rápida reaproveita o mesmo fluxo de Configurações:
 * `filesApi().pickRoot()` (só inspeciona) → `RootPreviewDialog` (conferência)
 * → `filesApi().setRoot({ adopt: true })` (grava e semeia sem sobrescrever).
 */
export function StorageRootSetupDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const invalidateApp = useInvalidate()
  const invalidateFiles = useInvalidateFiles()
  const [picking, setPicking] = React.useState(false)
  const [preview, setPreview] = React.useState<RootPreviewResult | null>(null)
  const [previewOpen, setPreviewOpen] = React.useState(false)
  const [applying, setApplying] = React.useState(false)
  const [applyError, setApplyError] = React.useState<string | null>(null)
  const applyingRef = React.useRef(false)

  const pickRoot = async () => {
    if (picking) return
    setPicking(true)
    try {
      const result = await filesApi().pickRoot()
      if (!result) {
        toast.info('Nenhum diretório foi escolhido.')
        return
      }
      setApplyError(null)
      setPreview(result)
      setPreviewOpen(true)
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setPicking(false)
    }
  }

  const applyPreview = async () => {
    if (!preview?.valid || applyingRef.current) return
    applyingRef.current = true
    setApplying(true)
    setApplyError(null)
    try {
      await filesApi().setRoot({ path: preview.path, adopt: true })
      await Promise.allSettled([
        invalidateApp.settings(),
        invalidateFiles.all(),
        invalidateFiles.foldersTree(),
      ])
      toast.success('Diretório configurado. Suas notas já têm onde ficar.')
      setPreviewOpen(false)
      onOpenChange(false)
    } catch (error) {
      const message = errorMessage(error)
      setApplyError(message)
      toast.error(message)
      // A raiz pode ter sido salva antes de uma falha de semeadura: reflete o
      // estado real do Main mesmo em erro, como faz o cartão de Configurações.
      await Promise.allSettled([invalidateApp.settings(), invalidateFiles.all()])
    } finally {
      applyingRef.current = false
      setApplying(false)
    }
  }

  return (
    <>
      <Dialog open={open && !previewOpen} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-md" data-testid="storage-root-setup-dialog">
          <DialogHeader>
            <span className="mb-1 flex h-11 w-11 items-center justify-center rounded-[var(--pv-radius)] bg-[var(--pv-warning-soft)] text-[var(--pv-warning)]">
              <HardDrive className="h-5 w-5" aria-hidden="true" />
            </span>
            <DialogTitle>Onde guardamos suas notas fiscais?</DialogTitle>
            <DialogDescription>
              Antes da primeira coleta, escolha uma pasta do seu computador para ser a casa dos
              documentos fiscais. É uma escolha única — depois disso o sistema cuida do resto.
            </DialogDescription>
          </DialogHeader>

          <ul className="space-y-2.5">
            {BENEFITS.map((benefit) => (
              <li key={benefit} className="flex items-start gap-2.5 text-sm leading-relaxed">
                <Check
                  className="mt-0.5 h-4 w-4 shrink-0 text-[var(--pv-success)]"
                  aria-hidden="true"
                />
                <span>{benefit}</span>
              </li>
            ))}
          </ul>

          <DialogFooter className="sm:items-center">
            <Link
              href="/settings"
              className="mr-auto text-xs font-semibold text-[var(--pv-muted)] underline-offset-4 hover:text-[var(--pv-text)] hover:underline"
              onClick={() => onOpenChange(false)}
            >
              Abrir Configurações
            </Link>
            <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={picking}>
              Agora não
            </Button>
            <Button onClick={() => void pickRoot()} disabled={picking} aria-busy={picking}>
              <FolderOpen className="h-4 w-4" aria-hidden="true" />
              {picking ? 'Abrindo…' : 'Configurar agora'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <RootPreviewDialog
        open={previewOpen}
        onOpenChange={(next) => {
          if (applying) return
          setPreviewOpen(next)
          if (!next) setApplyError(null)
        }}
        preview={preview}
        busy={applying}
        error={applyError}
        onConfirm={() => void applyPreview()}
      />
    </>
  )
}
