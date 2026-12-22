/**
 * Regras das condições comerciais da proposta (portal do fornecedor e cartão do fornecedor no QC):
 *  - prazo de execução em DIAS ÚTEIS, só números (guardado como texto com dígitos em delivery_terms);
 *  - validade da proposta: no mínimo hoje (fuso de Brasília), nunca no passado.
 */
export const BUSINESS_DAYS_PATTERN = /^\d{1,4}$/
export const BUSINESS_DAYS_MESSAGE = 'Informe o prazo de execução em dias úteis, só números.'
export const VALIDITY_PAST_MESSAGE = 'A validade da proposta não pode ser anterior a hoje.'

/** Só os dígitos digitados (até 4), para o campo de dias úteis */
export function digitsOnly(value: string): string {
  return value.replace(/\D/g, '').slice(0, 4)
}

/**
 * Valor guardado antes da regra (ex.: "30 dias após mobilização") → número de dias para o campo
 * ("30"). Sem número, vazio.
 */
export function businessDaysFromStored(value: string | null | undefined): string {
  const m = /\d{1,4}/.exec(value ?? '')
  return m ? m[0] : ''
}

/** A validade informada é anterior a hoje? (datas ISO yyyy-mm-dd) */
export function validityInPast(validUntil: string | null | undefined, today: string): boolean {
  return !!validUntil && validUntil < today
}

/** Programas e scripts: o único tipo de arquivo que a proposta não aceita */
export const isExecutable = (fileName: string) => /\.(exe|msi|bat|cmd|com|scr|pif|cpl|js|jse|vbs|vbe|wsf|hta|ps1|jar|lnk|reg)$/i.test(fileName.trim())
export const EXECUTABLE_MESSAGE = 'Programas e scripts (.exe, .bat, .js…) não são aceitos. Envie a proposta em outro formato.'
