import { describe, expect, it } from 'vitest'
import { beforeDeadline, inviteStatus, maskEmail, portalLockReason, proposalErrors, quoteSubmissionErrors, quoteTotal, todayInBrasilia } from './quote-portal'

const at = (iso: string) => new Date(iso)

describe('prazo do link de cotação', () => {
  it('vale até 23:59:59 de Brasília da data limite', () => {
    expect(beforeDeadline('2026-12-20', at('2026-12-21T02:59:59Z'))).toBe(true) // 23:59:59 em Brasília
    expect(beforeDeadline('2026-12-20', at('2026-12-21T03:00:01Z'))).toBe(false)
  })

  it('hoje em Brasília vira o dia só às 3h UTC', () => {
    expect(todayInBrasilia(at('2026-12-10T02:00:00Z'))).toBe('2026-12-09')
    expect(todayInBrasilia(at('2026-12-10T03:30:00Z'))).toBe('2026-12-10')
  })
})

describe('trava da cotação pelo link', () => {
  const base = { deadline: '2026-12-20', revisionStatus: 'draft' as const, inRevision: true, now: at('2026-12-15T12:00:00Z') }
  it('rascunho, no prazo e participando: pode alterar', () => {
    expect(portalLockReason(base)).toBeNull()
  })
  it('QC enviado para aprovação trava o link', () => {
    expect(portalLockReason({ ...base, revisionStatus: 'in_approval' })).toMatch(/em análise/)
  })
  it('prazo vencido trava o link e mostra a data', () => {
    expect(portalLockReason({ ...base, now: at('2026-12-22T12:00:00Z') })).toMatch(/20\/12\/2026/)
  })
  it('fornecedor removido do QC não altera mais', () => {
    expect(portalLockReason({ ...base, inRevision: false })).toMatch(/não participa/)
  })
})

describe('situação do link para o comprador', () => {
  const now = at('2026-12-15T12:00:00Z')
  it('enviado → aberto → respondido; vencido sem resposta', () => {
    expect(inviteStatus({ deadline: '2026-12-20', verifiedAt: null, submittedAt: null }, now)).toBe('sent')
    expect(inviteStatus({ deadline: '2026-12-20', verifiedAt: '2026-12-14', submittedAt: null }, now)).toBe('opened')
    expect(inviteStatus({ deadline: '2026-12-10', verifiedAt: '2026-12-09', submittedAt: '2026-12-09' }, now)).toBe('submitted')
    expect(inviteStatus({ deadline: '2026-12-10', verifiedAt: null, submittedAt: null }, now)).toBe('expired')
  })
})

describe('envio da cotação', () => {
  const items = ['a', 'b', 'c']
  it('todo insumo precisa de preço ou "Não possuo"', () => {
    expect(quoteSubmissionErrors(items, [{ itemId: 'a', unitPrice: '10', unavailable: false }, { itemId: 'b', unitPrice: null, unavailable: true }])).toEqual([
      'Falta o preço de 1 insumo(s). Informe o unitário ou marque "Não possuo".',
    ])
  })
  it('preço e "Não possuo" juntos é erro', () => {
    expect(quoteSubmissionErrors(['a'], [{ itemId: 'a', unitPrice: '10', unavailable: true }])[0]).toMatch(/ao mesmo tempo/)
  })
  it('insumo que não é do mapa é recusado', () => {
    expect(quoteSubmissionErrors(['a'], [{ itemId: 'x', unitPrice: '10', unavailable: false }])[0]).toMatch(/não está mais/)
  })
  it('preço zero vale como cotado', () => {
    expect(quoteSubmissionErrors(['a'], [{ itemId: 'a', unitPrice: '0', unavailable: false }])).toEqual([])
  })
  it('total ignora os itens "Não possuo"', () => {
    const t = quoteTotal(
      [{ id: 'a', quantity: '2' }, { id: 'b', quantity: '3' }],
      [{ itemId: 'a', unitPrice: '10.5', unavailable: false }, { itemId: 'b', unitPrice: null, unavailable: true }],
    )
    expect(t.toFixed(2)).toBe('21.00')
  })
})

describe('condições comerciais e arquivo da proposta', () => {
  const quoted = [{ itemId: 'a', unitPrice: '10', unavailable: false }]
  const terms = { deliveryTerms: '15', paymentTerms: '28 ddl', readjustmentTerms: 'Fixo', proposalRef: 'S/N', proposalValidUntil: '2027-01-30' }
  it('completos: pode enviar', () => expect(proposalErrors(quoted, terms, 1)).toEqual([]))
  it('diz o que falta; só espaços conta como vazio; observações são livres', () => {
    expect(proposalErrors(quoted, { ...terms, paymentTerms: '  ', proposalRef: null }, 0)).toEqual([
      'Preencha as condições comerciais: Condição de pagamento, Nº da proposta.',
      'Anexe o arquivo da proposta.',
    ])
  })
  it('"Não possuo" em tudo é recusa: não exige proposta', () => {
    expect(proposalErrors([{ itemId: 'a', unitPrice: null, unavailable: true }], {}, 0)).toEqual([])
  })
})

describe('e-mail mascarado', () => {
  it('mostra as duas primeiras letras e o domínio', () => {
    expect(maskEmail('comercial@fornecedor.com.br')).toBe('co•••••••@fornecedor.com.br')
  })
})
