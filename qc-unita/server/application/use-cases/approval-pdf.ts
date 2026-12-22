/**
 * PDF do fluxo de aprovação do QC de origem, anexado a todo contrato (e AP de QC) enviado ao UAU. Segue o visual
 * do painel de aprovações do app (linha do tempo, selos, comentário em destaque) em página A4.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage, type RGB } from 'pdf-lib'
import type { ApprovalDTO } from '../../../shared/contracts'
import type { ContractData } from '../ports'
import { LOGO_PNG_BASE64 } from './brand-logo'

// Cores de src/styles/tokens.css
const hex = (h: string) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255)
const C = {
  orange: hex('#fe5000'),
  primarySoft: hex('#fff1ea'),
  white: hex('#ffffff'),
  ink50: hex('#f8f7f6'),
  ink100: hex('#f0eeec'),
  ink200: hex('#e2dfdc'),
  ink400: hex('#a19b96'),
  ink500: hex('#77716d'),
  ink700: hex('#3d3937'),
  ink900: hex('#1a1817'),
  success: hex('#1e8a4c'),
  successSoft: hex('#e7f5ec'),
  error: hex('#c62828'),
  errorSoft: hex('#fdecec'),
}

const STATUS: Record<ApprovalDTO['status'], { label: string; fg: RGB; bg: RGB }> = {
  approved: { label: 'Aprovado', fg: C.success, bg: C.successSoft },
  rejected: { label: 'Reprovado', fg: C.error, bg: C.errorSoft },
  pending: { label: 'Pendente', fg: C.ink500, bg: C.ink100 },
  skipped: { label: 'Não aplicável', fg: C.ink400, bg: C.ink100 },
}

// As fontes padrão do PDF só têm o alfabeto WinAnsi (Latin-1 e alguns sinais); o resto vira "?"
const WIN_ANSI_EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'
const pdfText = (s: string) =>
  [...s.normalize('NFC').replace(/\t/g, ' ')]
    .map((ch) => {
      const c = ch.codePointAt(0)!
      return (c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || WIN_ANSI_EXTRA.includes(ch) ? ch : '?'
    })
    .join('')

const dateTime = (iso: string) =>
  new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const brl = (v: string) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

const A4 = { w: 595.28, h: 841.89 }
const M = 40
const CONTENT_W = A4.w - 2 * M

/** Retângulo arredondado com o topo em `top` (coordenada do PDF, y para cima) */
function roundRect(page: PDFPage, x: number, top: number, w: number, h: number, r: number, fill: RGB, border?: RGB) {
  const path = `M ${r} 0 H ${w - r} Q ${w} 0 ${w} ${r} V ${h - r} Q ${w} ${h} ${w - r} ${h} H ${r} Q 0 ${h} 0 ${h - r} V ${r} Q 0 0 ${r} 0 Z`
  page.drawSvgPath(path, { x, y: top, color: fill, borderColor: border, borderWidth: border ? 0.75 : 0 })
}

/** Quebra o texto em linhas que cabem em `width` */
function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = []
  for (const para of pdfText(text).split(/\r?\n/)) {
    let line = ''
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word
      if (font.widthOfTextAtSize(next, size) <= width) {
        line = next
        continue
      }
      if (line) out.push(line)
      line = word
      while (font.widthOfTextAtSize(line, size) > width) {
        let cut = line.length - 1
        while (cut > 1 && font.widthOfTextAtSize(line.slice(0, cut), size) > width) cut--
        out.push(line.slice(0, cut))
        line = line.slice(cut)
      }
    }
    out.push(line)
  }
  return out
}

/** O contrato, ou o AP gerado pelo QC (sem tipo de contrato) */
type FlowSubject = Pick<ContractData, 'code' | 'totalAmount' | 'otherSuppliers'> & {
  competition: Pick<ContractData['competition'], 'code' | 'title'>
  work: Pick<ContractData['work'], 'code' | 'name'>
  supplier: Pick<ContractData['supplier'], 'legalName' | 'taxId' | 'erpId'>
  revision: Pick<ContractData['revision'], 'number'>
  contractType?: Pick<ContractData['contractType'], 'name'>
  erpContractId?: string | null
}

export async function approvalFlowPdf(c: FlowSubject, steps: ApprovalDTO[], generatedAt: string, erpContractId?: string | null): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  doc.setTitle(pdfText(`Fluxo de aprovação — ${c.competition.code}`))
  doc.setAuthor('QC Unità')
  doc.setCreationDate(new Date(generatedAt))
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const italic = await doc.embedFont(StandardFonts.HelveticaOblique)
  const logo = await doc.embedPng(Uint8Array.from(atob(LOGO_PNG_BASE64), (ch) => ch.charCodeAt(0)))

  let page!: PDFPage
  let y = 0
  const text = (value: string, x: number, size: number, f: PDFFont = font, color: RGB = C.ink900) =>
    page.drawText(pdfText(value), { x, y, size, font: f, color })

  const newPage = () => {
    page = doc.addPage([A4.w, A4.h])
    const lh = 26
    page.drawImage(logo, { x: M, y: A4.h - M - lh, width: (lh * 459) / 178, height: lh })
    y = A4.h - M - 10
    text('QC Unità · Fluxo de aprovação', A4.w - M - font.widthOfTextAtSize('QC Unità · Fluxo de aprovação', 9), 9, font, C.ink500)
    y -= 12
    const code = pdfText(c.competition.code)
    text(code, A4.w - M - bold.widthOfTextAtSize(code, 9), 9, bold, C.ink700)
    page.drawRectangle({ x: M, y: A4.h - M - lh - 10, width: CONTENT_W, height: 2, color: C.orange })
    y = A4.h - M - lh - 36
  }
  newPage()

  // Título
  text('Fluxo de aprovação', M, 18, bold)
  y -= 18
  for (const line of wrap(c.competition.title, font, 11, CONTENT_W)) {
    text(line, M, 11, font, C.ink700)
    y -= 14
  }
  y -= 8

  // Dados do contrato (cartão em duas colunas)
  const fields: [string, string][] = [
    ['QC', c.competition.code],
    ['Obra', `${c.work.code} · ${c.work.name}`],
    ...(c.contractType
      ? ([
          ['Solicitação de contrato', c.code],
          ['Contrato no UAU', erpContractId ? `nº ${erpContractId}` : (c.erpContractId ? `nº ${c.erpContractId}` : '—')],
        ] as [string, string][])
      : ([['Processo de pagamento', c.code]] as [string, string][])),
    ['Fornecedor', c.supplier.legalName],
    [c.contractType ? 'Valor do contrato' : 'Valor do processo', brl(c.totalAmount)],
    ['Revisão aprovada', String(c.revision.number).padStart(2, '0')],
    ...(c.contractType ? ([['Tipo de contrato', c.contractType.name]] as [string, string][]) : []),
  ]
  const colW = (CONTENT_W - 32) / 2
  const cells = fields.map(([k, v]) => ({ k, lines: wrap(v, bold, 10, colW - 8) }))
  const rows: (typeof cells)[] = []
  for (let i = 0; i < cells.length; i += 2) rows.push(cells.slice(i, i + 2))
  const rowH = (r: typeof cells) => 14 + Math.max(...r.map((x) => x.lines.length)) * 13 + 8
  const cardH = 16 + rows.reduce((s, r) => s + rowH(r), 0)
  roundRect(page, M, y, CONTENT_W, cardH, 10, C.ink50, C.ink200)
  let rowTop = y - 16
  for (const r of rows) {
    r.forEach((cell, i) => {
      const x = M + 16 + i * (colW + 0)
      y = rowTop - 8
      text(cell.k.toUpperCase(), x, 7.5, bold, C.ink500)
      y -= 14
      for (const line of cell.lines) {
        text(line, x, 10, bold, C.ink900)
        y -= 13
      }
    })
    rowTop -= rowH(r)
  }
  y = rowTop - 24

  // Múltiplos contratados: a API do UAU só recebe o principal; alguém amarra os demais no ERP por esta lista
  if (c.otherSuppliers.length) {
    text('Fornecedores do contrato', M, 13, bold)
    y -= 15
    text('Contrato com múltiplos contratados: vincular os demais fornecedores ao contrato no UAU.', M, 9, font, C.ink500)
    y -= 18
    for (const [i, s] of [c.supplier, ...c.otherSuppliers].entries()) {
      const lines = wrap(s.legalName, bold, 10, CONTENT_W - 100)
      if (y - lines.length * 13 - 22 < M + 30) newPage()
      const label = i ? 'Vincular' : 'Principal'
      roundRect(page, M, y + 10, 64, 14, 7, i ? C.primarySoft : C.ink100)
      text(label, M + (64 - bold.widthOfTextAtSize(label, 8)) / 2, 8, bold, i ? C.orange : C.ink500)
      for (const line of lines) {
        text(line, M + 76, 10, bold)
        y -= 13
      }
      const taxId = s.taxId.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')
      text(`Código no UAU: ${s.erpId ?? 'sem cadastro'} · CNPJ: ${taxId}`, M + 76, 9, font, C.ink500)
      y -= 22
    }
    y -= 8
  }

  // Etapas (linha do tempo como no painel de aprovações)
  const ordered = [...steps].sort((a, b) => a.stepOrder - b.stepOrder)
  const current = ordered.find((s) => s.status === 'pending')
  text('Etapas', M, 13, bold)
  const sub = `Revisão ${String(c.revision.number).padStart(2, '0')} · aprovação sequencial`
  text(sub, M + 50, 9, font, C.ink500)
  y -= 22
  if (!ordered.length) {
    text('Este QC não tem etapas de aprovação registradas.', M, 10, font, C.ink700)
    y -= 16
  }

  const ICON = 22
  const bodyX = M + ICON + 14
  const bodyW = A4.w - M - bodyX
  let prevIconCenter: number | null = null
  for (const s of ordered) {
    const st = s === current ? { ...STATUS.pending, label: 'Aguardando', fg: C.orange, bg: C.primarySoft } : STATUS[s.status]
    const meta = [`Papel: ${s.roleName}`, s.directorName, s.decidedAt ? `${s.decidedByName ?? '—'} em ${dateTime(s.decidedAt)}` : null].filter(Boolean).join(' · ')
    const metaLines = wrap(meta, font, 9, bodyW)
    const commentLines = s.comment?.trim() ? wrap(`“${s.comment.trim()}”`, italic, 9.5, bodyW - 20) : []
    const commentH = commentLines.length ? commentLines.length * 13 + 14 : 0
    const blockH = 18 + metaLines.length * 12 + (commentH ? commentH + 6 : 0) + 16

    if (y - blockH < M + 30) {
      newPage()
      prevIconCenter = null
    }
    const top = y
    const cx = M + ICON / 2
    const cy = top - ICON / 2 + 4
    if (prevIconCenter !== null) page.drawLine({ start: { x: cx, y: prevIconCenter - ICON / 2 - 3 }, end: { x: cx, y: cy + ICON / 2 + 3 }, thickness: 1, color: C.ink200 })
    page.drawCircle({ x: cx, y: cy, size: ICON / 2, color: st.bg, borderColor: s === current ? C.orange : undefined, borderWidth: s === current ? 1.2 : 0 })
    // Ícone da situação
    if (s.status === 'approved') page.drawSvgPath('M -5 0 L -1.5 3.5 L 5 -3.5', { x: cx, y: cy, borderColor: st.fg, borderWidth: 1.8 })
    else if (s.status === 'rejected') {
      page.drawLine({ start: { x: cx - 4, y: cy - 4 }, end: { x: cx + 4, y: cy + 4 }, thickness: 1.8, color: st.fg })
      page.drawLine({ start: { x: cx - 4, y: cy + 4 }, end: { x: cx + 4, y: cy - 4 }, thickness: 1.8, color: st.fg })
    } else if (s.status === 'skipped') page.drawLine({ start: { x: cx - 4.5, y: cy }, end: { x: cx + 4.5, y: cy }, thickness: 1.8, color: st.fg })
    else page.drawCircle({ x: cx, y: cy, size: 5, borderColor: st.fg, borderWidth: 1.2, borderDashArray: [1.5, 1.5] })

    // Nome da etapa e selo
    y = top - 8
    const name = pdfText(`${s.stepOrder}. ${s.stepName}`)
    text(name, bodyX, 11, bold)
    const bx = bodyX + bold.widthOfTextAtSize(name, 11) + 8
    const bw = bold.widthOfTextAtSize(pdfText(st.label), 8) + 14
    roundRect(page, bx, y + 10, bw, 14, 7, st.bg)
    text(st.label, bx + 7, 8, bold, st.fg)
    y -= 15
    for (const line of metaLines) {
      text(line, bodyX, 9, font, C.ink500)
      y -= 12
    }
    if (commentLines.length) {
      y -= 2
      roundRect(page, bodyX, y + 8, bodyW, commentH, 6, C.ink50)
      y -= 6
      for (const line of commentLines) {
        text(line, bodyX + 10, 9.5, italic, C.ink700)
        y -= 13
      }
      y -= 4
    }
    prevIconCenter = cy
    y = top - blockH
  }

  // Rodapé em todas as páginas
  const pages = doc.getPages()
  pages.forEach((p, i) => {
    page = p
    y = M - 8
    page.drawLine({ start: { x: M, y: M + 6 }, end: { x: A4.w - M, y: M + 6 }, thickness: 0.5, color: C.ink200 })
    text(`Gerado pelo QC Unità em ${dateTime(generatedAt)} e anexado ao contrato no UAU.`, M, 8, font, C.ink500)
    const n = `Página ${i + 1} de ${pages.length}`
    text(n, A4.w - M - font.widthOfTextAtSize(n, 8), 8, font, C.ink500)
  })
  return doc.save()
}
