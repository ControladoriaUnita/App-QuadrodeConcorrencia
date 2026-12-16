/**
 * Contrato com múltiplos fornecedores: sim ou não e, se sim, quais. A vencedora é sempre o contratado
 * principal no UAU; os demais podem ser escolhidos em cada medição.
 */
import { useState } from 'react'
import { X } from 'lucide-react'
import type { ContractSupplierRefDTO } from '@shared/contracts'
import { Combobox, Field, Select } from '@/components/ui'
import { formatTaxId } from '@/utils/format'
import { useSuppliers } from './api'

/** null = um fornecedor só; lista = múltiplos fornecedores */
export type ContractSuppliersValue = ContractSupplierRefDTO[] | null
export const contractSuppliersComplete = (v: ContractSuppliersValue) => v === null || v.length >= 2
export const CONTRACT_SUPPLIERS_MESSAGE = 'Informe ao menos dois fornecedores do contrato'

export function ContractSuppliersFields({ value, onChange, disabled, error }: {
  value: ContractSuppliersValue
  onChange: (v: ContractSuppliersValue) => void
  disabled?: boolean
  error?: string | null
}) {
  const [search, setSearch] = useState('')
  const catalog = useSuppliers(search)
  const chosen = new Set(value?.map((s) => s.id))
  const options = (catalog.data ?? [])
    .filter((s) => !s.isPlaceholder)
    .map((s) => ({
      value: s.id,
      label: s.tradeName && s.tradeName !== s.legalName ? `${s.tradeName} — ${s.legalName}` : s.legalName,
      hint: formatTaxId(s.taxId),
      aside: chosen.has(s.id) ? 'já incluído' : undefined,
      disabled: chosen.has(s.id),
    }))
  const add = (id: string) => {
    const s = catalog.data?.find((x) => x.id === id)
    if (s) onChange([...(value ?? []), { id, name: s.tradeName || s.legalName }])
  }

  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <Field label="Contrato com múltiplos fornecedores?">
        <Select disabled={disabled} value={value ? 'yes' : 'no'} onChange={(e) => onChange(e.target.value === 'yes' ? [] : null)}>
          <option value="no">Não, um fornecedor</option>
          <option value="yes">Sim, mais de um</option>
        </Select>
      </Field>
      {value && (
        <div className="grid content-start gap-2 sm:col-span-2">
          <Field label="Fornecedores do contrato" required error={error} hint="Inclua todos. A empresa vencedora será o contratado principal; os demais podem ser escolhidos em cada medição.">
            <Combobox options={options} value={null} onChange={add} onQueryChange={setSearch} loading={catalog.isFetching && !catalog.data} disabled={disabled} placeholder="Buscar fornecedor por nome ou CNPJ…" emptyText="Nenhum fornecedor encontrado" maxResults={50} />
          </Field>
          {value.length > 0 && (
            <ul className="flex flex-wrap gap-2" aria-label="Fornecedores incluídos no contrato">
              {value.map((s) => (
                <li key={s.id} className="flex items-center gap-1.5 rounded-control border border-border bg-ink-50 px-2 py-1 text-sm">
                  {s.name}
                  {!disabled && (
                    <button type="button" aria-label={`Tirar ${s.name} do contrato`} className="text-text-muted hover:text-text" onClick={() => onChange(value.filter((x) => x.id !== s.id))}>
                      <X className="size-3.5" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
