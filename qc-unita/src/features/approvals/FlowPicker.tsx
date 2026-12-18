/** Escolha do fluxo de aprovação no envio do QC: todos os fluxos de contratação ativos, com o que combina com o pedido já marcado. */
import { useEffect } from 'react'
import type { RequestKind, RequestOrigin } from '@shared/contracts'
import { matchFlow } from '@shared/domain/approval/flows'
import { Field, Select } from '@/components/ui'
import { useApprovalConfig } from './api'

interface Props {
  request: { origin: RequestOrigin | null; requestKind: RequestKind | null; directorId: string | null }
  value: string
  onChange: (flowId: string) => void
}

export function FlowPicker({ request, value, onChange }: Props) {
  const config = useApprovalConfig()
  const flows = (config.data?.flows ?? []).filter((f) => f.kind === 'competition' && f.active)
  const suggested = config.data ? matchFlow(config.data.flows, 'competition', request) : null
  useEffect(() => {
    if (!value && suggested) onChange(suggested.id)
  }, [value, suggested, onChange])

  return (
    <Field
      label="Fluxo de aprovação"
      required
      hint={flows.length ? 'Sugerido pelo tipo, origem e diretor do pedido; pode trocar.' : 'Nenhum fluxo de contratação ativo: peça ao administrador para cadastrar na tela Aprovações.'}
    >
      <Select value={value} onChange={(e) => onChange(e.target.value)} disabled={config.isLoading}>
        <option value="">Selecione…</option>
        {flows.map((f) => (
          <option key={f.id} value={f.id}>
            {f.name}
            {f.id === suggested?.id ? ' (sugerido)' : ''}
          </option>
        ))}
      </Select>
    </Field>
  )
}
