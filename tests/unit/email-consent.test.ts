import { describe, expect, it } from 'vitest'
import {
  canAutoAcceptReply,
  parseAuthenticationResults,
  parseReplyIntent,
} from '../../electron/main/email/consent'

describe('e-mail — consentimento e autenticação do remetente', () => {
  it('aceita somente tokens exatos', () => {
    expect(parseReplyIntent('Sim!')).toBe('yes')
    expect(parseReplyIntent('pode enviar.')).toBe('yes')
    expect(parseReplyIntent('Não')).toBe('no')
    expect(parseReplyIntent('sair')).toBe('opt_out')
    expect(parseReplyIntent('sim, mas antes...')).toBe('ambiguous')
    expect(parseReplyIntent('segue o contrato assinado em anexo, obrigado')).toBeNull()
  })

  it('lê o primeiro Authentication-Results', () => {
    const auth = parseAuthenticationResults(
      'mx.google.com; spf=pass smtp.mailfrom=x; dkim=pass header.d=cliente.com; dmarc=pass header.from=cliente.com',
    )
    expect(auth).toMatchObject({
      spf: 'pass',
      dkim: 'pass',
      dmarc: 'pass',
      dmarcFrom: 'cliente.com',
      dkimDomain: 'cliente.com',
    })
  })

  it('só aceita resposta automática com DMARC ou DKIM alinhado', () => {
    const aligned = {
      spf: 'pass',
      dkim: 'pass',
      dmarc: 'pass',
      dmarcFrom: 'cliente.com',
      dkimDomain: 'cliente.com',
    }
    expect(canAutoAcceptReply(aligned, 'cliente.com')).toBe(true)
    expect(
      canAutoAcceptReply(
        { spf: 'fail', dkim: 'fail', dmarc: 'fail', dmarcFrom: 'outro.com', dkimDomain: null },
        'cliente.com',
      ),
    ).toBe(false)
    expect(
      canAutoAcceptReply(
        { spf: 'pass', dkim: 'pass', dmarc: null, dmarcFrom: null, dkimDomain: 'outro.com' },
        'cliente.com',
      ),
    ).toBe(false)
  })
})
