import { describe, expect, it } from 'vitest'
import {
  ATTENTION_ACTIONS,
  FILES_UI_STRINGS,
  attentionAction,
  friendlyFileError,
  parseCompetenceBr,
} from '@/lib/files/anchor-geometry'
import { FILE_ATTENTION_REASONS } from '@shared/constants'

describe('files-ui-contracts — strings pt-BR do plano §9.4', () => {
  it('mantém as strings exatas exigidas', () => {
    expect(FILES_UI_STRINGS.moduleTitle).toBe('Arquivos e Automação Documental')
    expect(FILES_UI_STRINGS.rootDirectory).toBe('Diretório raiz dos arquivos')
    expect(FILES_UI_STRINGS.validateRoot).toBe('Validar e salvar diretório')
    expect(FILES_UI_STRINGS.importTemplate).toBe('Importar modelo de documento')
    expect(FILES_UI_STRINGS.dragToMark).toBe('Arraste para marcar o campo')
    expect(FILES_UI_STRINGS.addAnchor).toBe('Adicionar âncora')
    expect(FILES_UI_STRINGS.confirmMove).toBe('Confirmar movimentação')
    expect(FILES_UI_STRINGS.undoMove).toBe('Desfazer movimentação')
    expect(FILES_UI_STRINGS.ambiguousCompetence).toBe(
      'Encontrei mais de uma competência possível. Escolha a correta:',
    )
    expect(FILES_UI_STRINGS.unchanged).toBe(
      'O arquivo não foi alterado. Nenhuma movimentação foi realizada.',
    )
    expect(FILES_UI_STRINGS.organized).toBe(
      'Arquivo organizado. A prova de entrega é o recibo/protocolo do portal.',
    )
    expect(FILES_UI_STRINGS.sessionClosed).toBe('Sessão encerrada por inatividade.')
    expect(FILES_UI_STRINGS.readyTitle(3)).toBe('Prontos para protocolar (3)')
    expect(FILES_UI_STRINGS.attentionTitle(1)).toBe('Atenção necessária (1)')
    expect(FILES_UI_STRINGS.protocol).toBe('Protocolar')
    expect(FILES_UI_STRINGS.protocolAll(4)).toBe('Protocolar todos os 4')
    expect(FILES_UI_STRINGS.conflict).toBe(
      'Já existe protocolo para esta competência. O que deseja fazer?',
    )
    expect(FILES_UI_STRINGS.replace).toBe('Substituir')
    expect(FILES_UI_STRINGS.complement).toBe('Complementar')
    expect(FILES_UI_STRINGS.keep).toBe('Manter atual')
    expect(FILES_UI_STRINGS.wideRegion).toBe('Região ampla — ler todo o texto dentro')
    expect(FILES_UI_STRINGS.noText).toBe(
      'Nenhum texto detectado — reposicione ou marque como âncora por região',
    )
  })

  it('monta o aviso "em nome de Cliente X" com acentuação correta', () => {
    expect(FILES_UI_STRINGS.onBehalf('Cliente X')).toBe(
      'Você está acessando os arquivos de Cliente X em seu nome. Esta ação será registrada.',
    )
  })
})

describe('files-ui-contracts — motivo → ação', () => {
  it('cobre todos os attentionReason do contrato de A1', () => {
    for (const reason of FILE_ATTENTION_REASONS) {
      expect(ATTENTION_ACTIONS[reason]).toBeDefined()
      expect(ATTENTION_ACTIONS[reason].label.length).toBeGreaterThan(0)
    }
  })

  it('abre o diálogo de conflito somente em protocol-exists', () => {
    expect(attentionAction('protocol-exists').key).toBe('conflict')
    expect(attentionAction('protocol-exists').label).toBe('Substituir')
    expect(ATTENTION_ACTIONS['protocol-exists'].secondary).toBe('Complementar / Manter atual')
  })

  it('mapeia parametrização, competência e conferência', () => {
    expect(attentionAction('no-template').key).toBe('parameterize')
    expect(attentionAction('template-mismatch').secondary).toBe('Usar outro template')
    expect(attentionAction('ambiguous-competence').label).toBe('Escolher competência')
    expect(attentionAction('missing-competence').label).toBe('Informar competência')
    expect(attentionAction('invalid-month').label).toBe('Informar competência')
    expect(attentionAction('low-confidence').label).toBe('Conferir')
    expect(attentionAction('protocol-missing').key).toBe('informProtocol')
    expect(attentionAction('duplicate').label).toBe('Mesclar ao existente')
    expect(attentionAction('encrypted').label).toBe('Ver motivo')
    expect(attentionAction('corrupt').secondary).toBe('Remover da fila')
  })

  it('tem fallback seguro para motivo ausente', () => {
    expect(attentionAction(null)).toEqual({ key: 'review', label: 'Conferir' })
    expect(attentionAction(undefined)).toEqual({ key: 'review', label: 'Conferir' })
  })
})

describe('files-ui-contracts — formatação e erros amigáveis', () => {
  it('converte MM.AAAA para a competência canônica AAAA-MM', () => {
    expect(parseCompetenceBr('10.2026')).toBe('2026-10')
    expect(parseCompetenceBr(' 11/2026 ')).toBe('2026-11')
    expect(parseCompetenceBr('13.2026')).toBeNull()
    expect(parseCompetenceBr('2026-10')).toBeNull()
  })

  it('esconde códigos técnicos atrás de mensagens em pt-BR', () => {
    const error = Object.assign(new Error('stack'), { code: 'ENCRYPTED_PDF' })
    expect(friendlyFileError(error)).toBe('Este PDF está criptografado e não pode ser processado.')
    expect(friendlyFileError(new Error('qualquer'))).toBe('Não foi possível concluir a operação.')
  })
})
