/**
 * Backup no SharePoint (só o administrador global): a pasta onde cada concorrência e cada registro dos outros módulos é gravado,
 * independente do banco do app, e como estão os envios.
 */
import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import type { BackupStatusDTO } from '@shared/contracts'
import { PageHeader } from '@/components/layout/PageHeader'
import { Alert, Button, Card, CardBody, CardHeader, Field, Input, Kpi, Skeleton } from '@/components/ui'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { formatDateTime } from '@/utils/format'

interface RunResult {
  sent: number
  unchanged: number
  failed: number
  remaining: number
}

export function BackupPage() {
  const { isAdmin } = useAuth()
  const qc = useQueryClient()
  const status = useQuery({ queryKey: ['backup'], queryFn: () => api<BackupStatusDTO>('/backup'), enabled: isAdmin })
  const [url, setUrl] = useState('')
  const [enabled, setEnabled] = useState(true)
  useEffect(() => {
    if (!status.data) return
    setUrl(status.data.settings?.folderUrl ?? status.data.defaultFolderUrl)
    setEnabled(status.data.settings?.enabled ?? true)
  }, [status.data])

  const save = useMutation({
    mutationFn: () => api<BackupStatusDTO>('/backup/settings', { method: 'PUT', body: { folderUrl: url, enabled } }),
    onSuccess: (d) => qc.setQueryData(['backup'], d),
  })
  const run = useMutation({
    mutationFn: () => api<RunResult>('/backup/run', { method: 'POST' }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['backup'] }),
  })
  const d = status.data

  return (
    <div>
      <PageHeader
        title="Backup SharePoint"
        description="Tudo é gravado também numa pasta do SharePoint, separado por obra: concorrências e contratos, medições, Assistente de Pagamentos, aditivos, distratos e fora de escopo, com anexos, aprovações e histórico de alterações. Nada é apagado lá."
      />
      {!isAdmin && <Alert tone="info">Só o administrador vê e altera o backup.</Alert>}
      {status.error && <Alert tone="error" title={status.error.message} />}
      {status.isLoading && <Skeleton className="h-64" />}
      {d && (
        <div className="grid gap-3">
          {!d.configured && (
            <Alert tone="warning" title="O servidor não tem as credenciais da Microsoft (MS_GRAPH_*).">
              Sem elas o app não grava no SharePoint. Veja docs/BACKUP_SHAREPOINT.md.
            </Alert>
          )}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Kpi label="Situação" value={d.settings?.enabled ? 'Ligado' : 'Desligado'} tone={d.settings?.enabled ? 'success' : 'warning'} hint={d.settings ? d.settings.folderName : 'pasta não escolhida'} />
            <Kpi label="Registros no backup" value={d.backedUp} />
            <Kpi label="Esperando envio" value={d.pending} />
            <Kpi label="Último envio" value={d.lastBackupAt ? formatDateTime(d.lastBackupAt) : '—'} />
          </div>

          <Card>
            <CardHeader title="Pasta do backup" description="Cole o link da pasta do SharePoint. Ao salvar, o app grava um LEIA-ME.txt nela para testar a permissão." />
            <CardBody className="grid gap-3">
              <Field label="Link da pasta">
                <Input value={url} onChange={(e) => setUrl(e.target.value)} />
              </Field>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
                Backup ligado
              </label>
              {save.error && <Alert tone="error" title="Não foi possível salvar">{save.error.message}</Alert>}
              {save.isSuccess && <Alert tone="success">Pasta testada e salva.</Alert>}
              <div className="flex flex-wrap gap-2">
                <Button variant="primary" loading={save.isPending} disabled={!url.trim() || !d.configured} onClick={() => save.mutate()}>
                  Testar e salvar
                </Button>
                <Button icon={<RefreshCw className="size-4" />} loading={run.isPending} disabled={!d.settings?.enabled} onClick={() => run.mutate()}>
                  Enviar tudo agora
                </Button>
              </div>
              {run.error && <Alert tone="error">{run.error.message}</Alert>}
              {run.data && (
                <Alert tone={run.data.failed ? 'warning' : 'success'}>
                  {run.data.sent} enviado(s), {run.data.unchanged} sem mudança, {run.data.failed} com erro
                  {run.data.remaining > 0 && `, ${run.data.remaining} para a próxima rodada (clique de novo para continuar)`}.
                </Alert>
              )}
              <p className="text-xs text-text-muted">
                O envio é automático: cada registro alterado sobe em instantes, e uma rotina diária confere todos e reenvia o que falhou.
              </p>
            </CardBody>
          </Card>

          {d.errors.length > 0 && (
            <Card>
              <CardHeader title="Erros recentes" description="O app tenta de novo a cada alteração do registro e na rotina diária." />
              <ul className="divide-y divide-border text-sm">
                {d.errors.map((e) => (
                  <li key={e.folderPath} className="px-4 py-2">
                    <p className="font-medium">{e.folderPath}</p>
                    <p className="text-text-muted">
                      {formatDateTime(e.at)} · {e.attempts} tentativa(s) · {e.message}
                    </p>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
    </div>
  )
}
