import { describe, expect, it } from 'vitest'
import { BUSINESS_DAYS_PATTERN, businessDaysFromStored, digitsOnly, validityInPast } from './proposal-terms'

describe('prazo de execução em dias úteis', () => {
  it('o campo aceita só números', () => {
    expect(digitsOnly('20 dias')).toBe('20')
    expect(digitsOnly('a1b2c')).toBe('12')
    expect(digitsOnly('123456')).toBe('1234')
    expect(digitsOnly('')).toBe('')
  })
  it('valor antigo em texto vira o número de dias', () => {
    expect(businessDaysFromStored('30 dias após mobilização')).toBe('30')
    expect(businessDaysFromStored('45')).toBe('45')
    expect(businessDaysFromStored('a combinar')).toBe('')
    expect(businessDaysFromStored(null)).toBe('')
  })
  it('o servidor aceita só de 1 a 4 dígitos', () => {
    expect(BUSINESS_DAYS_PATTERN.test('20')).toBe(true)
    expect(BUSINESS_DAYS_PATTERN.test('20 dias')).toBe(false)
    expect(BUSINESS_DAYS_PATTERN.test('-5')).toBe(false)
    expect(BUSINESS_DAYS_PATTERN.test('2,5')).toBe(false)
  })
})

describe('validade da proposta', () => {
  it('hoje e datas futuras valem; o passado não', () => {
    expect(validityInPast('2026-12-09', '2026-12-09')).toBe(false)
    expect(validityInPast('2026-12-10', '2026-12-09')).toBe(false)
    expect(validityInPast('2026-12-08', '2026-12-09')).toBe(true)
    expect(validityInPast(null, '2026-12-09')).toBe(false)
  })
})
