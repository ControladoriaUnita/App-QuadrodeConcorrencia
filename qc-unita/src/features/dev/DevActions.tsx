/**
 * Correções do dev em qualquer situação: reabrir (volta a rascunho) ou excluir de vez, com motivo.
 * Quem não é dev não vê nada.
 */
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { RotateCcw, Trash2 } from 'lucide-react'
import type { DevEntity } from '@shared/contracts'
import { Alert, Button, ConfirmDialog, Field, Input } from '@/components/ui'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'

interface Props {
  entity: DevEntity
  id: string
  /** Como aparece na pergunta: "o QC-0001" */
  label: string
  /** Texto do que acontece; sem ele, o botão não aparece */
  reopen?: string | null
  remove?: string | null
  /** Sai da página do registro excluído */
  onDeleted?: () => void
}

export function DevActions({ entity, id, label, reopen, remove, onDeleted }: Props) {
  const { isDev } = useAuth()
  const qc = useQueryClient()
  const [action, setAction] = useState<'reopen' | 'delete' | null>(null)
  const [reason, setReason] = useState('')
  const run = useMutation({
    mutationFn: () => api(`/dev/${entity}/${id}/${action}`, { method: 'POST', body: { reason } }),
    onSuccess: async () => {
      const leaving = action === 'delete' && onDeleted
      close()
      if (leaving) onDeleted()
      // Saindo da página, não relê o registro que acabou de ser excluído
      await qc.invalidateQueries(leaving ? { refetchType: 'none' } : {})
    },
  })
  const close = () => {
    setAction(null)
    setReason('')
    run.reset()
  }

  if (!isDev) return null
  return (
    <>
      {reopen && <Button size="sm" variant="ghost" icon={<RotateCcw className="size-4" />} onClick={() => setAction('reopen')}>Reabrir (dev)</Button>}
      {remove && <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setAction('delete')}>Apagar (dev)</Button>}
      <ConfirmDialog
        open={!!action}
        title={action === 'delete' ? `Apagar ${label} de vez?` : `Reabrir ${label}?`}
        description={action === 'delete' ? `${remove} Não há como desfazer.` : reopen}
        confirmLabel={action === 'delete' ? 'Apagar de vez' : 'Reabrir'}
        tone={action === 'delete' ? 'danger' : 'primary'}
        loading={run.isPending}
        confirmDisabled={reason.trim().length < 5}
        onCancel={close}
        onConfirm={() => run.mutate()}
      >
        <Field label="Motivo (fica no histórico)" required>
          <Input value={reason} maxLength={500} autoComplete="off" onChange={(e) => setReason(e.target.value)} />
        </Field>
        {run.error && <Alert tone="error" className="mt-3">{run.error.message}</Alert>}
      </ConfirmDialog>
    </>
  )
}
