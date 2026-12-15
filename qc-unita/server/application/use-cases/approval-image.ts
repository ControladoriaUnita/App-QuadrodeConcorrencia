/**
 * Imagem (SVG) do fluxo de aprovação do QC de origem, anexada a todo contrato enviado ao UAU:
 * etapas em ordem, quem decidiu, quando e o comentário.
 */
import type { ApprovalDTO } from '../../../shared/contracts'
import type { ContractData } from '../ports'

const STATUS: Record<ApprovalDTO['status'], { label: string; color: string }> = {
  approved: { label: 'Aprovado', color: '#1f7a4d' },
  rejected: { label: 'Reprovado', color: '#b42318' },
  pending: { label: 'Pendente', color: '#8a6d1f' },
  skipped: { label: 'Dispensada', color: '#667085' },
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Quebra o texto em linhas de até `max` caracteres, respeitando as quebras do próprio texto */
function wrap(text: string, max: number): string[] {
  const out: string[] = []
  for (const para of text.split(/\r?\n/)) {
    let line = ''
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if (line && line.length + 1 + word.length > max) {
        out.push(line)
        line = ''
      }
      line = line ? `${line} ${word}` : word
      while (line.length > max) {
        out.push(line.slice(0, max))
        line = line.slice(max)
      }
    }
    out.push(line)
  }
  return out
}

const dateTime = (iso: string) =>
  new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

export function approvalFlowSvg(c: ContractData, steps: ApprovalDTO[], generatedAt: string): string {
  const W = 900
  const parts: string[] = []
  let y = 40
  const text = (x: number, size: number, value: string, attrs = '') =>
    parts.push(`<text x="${x}" y="${y}" font-size="${size}" ${attrs}>${esc(value)}</text>`)

  text(32, 22, `Fluxo de aprovação — ${c.competition.code}`, 'font-weight="700"')
  y += 26
  text(32, 14, `${c.competition.title}`)
  y += 22
  text(32, 13, `Obra ${c.work.code} · ${c.work.name}`, 'fill="#475467"')
  y += 20
  text(32, 13, `Contrato ${c.code} · ${c.supplier.legalName} · revisão ${c.revision.number}`, 'fill="#475467"')
  y += 16

  const ordered = [...steps].sort((a, b) => a.stepOrder - b.stepOrder)
  if (!ordered.length) {
    y += 16
    text(32, 14, 'Este QC não tem etapas de aprovação registradas.')
    y += 24
  }
  for (const s of ordered) {
    const st = STATUS[s.status]
    const who = s.directorName ? `${s.roleName} · ${s.directorName}` : s.roleName
    const decided = s.decidedByName ? `${s.decidedByName}${s.decidedAt ? ` em ${dateTime(s.decidedAt)}` : ''}` : 'Sem decisão'
    const comment = s.comment?.trim() ? wrap(`“${s.comment.trim()}”`, 100) : []
    // Cartão: título, papel, decisão e comentário, uma linha a cada 20 px
    const top = y
    const h = 78 + comment.length * 18
    parts.push(`<rect x="24" y="${top}" width="${W - 48}" height="${h}" rx="8" fill="#ffffff" stroke="#d0d5dd"/>`)
    parts.push(`<rect x="24" y="${top}" width="6" height="${h}" rx="3" fill="${st.color}"/>`)
    y = top + 24
    text(44, 15, `${s.stepOrder}. ${s.stepName}`, 'font-weight="700"')
    text(W - 40, 14, st.label, `text-anchor="end" font-weight="700" fill="${st.color}"`)
    y += 22
    text(44, 13, who, 'fill="#475467"')
    y += 20
    text(44, 13, decided)
    for (const line of comment) {
      y += 18
      text(44, 13, line, 'font-style="italic" fill="#344054"')
    }
    y = top + h + 12
  }
  y += 12

  text(32, 11, `Gerado pelo QC Unità em ${dateTime(generatedAt)}.`, 'fill="#667085"')
  y += 20
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${y}" viewBox="0 0 ${W} ${y}" font-family="Segoe UI, Arial, sans-serif" fill="#101828">
<rect width="100%" height="100%" fill="#f9fafb"/>
${parts.join('\n')}
</svg>
`
}
