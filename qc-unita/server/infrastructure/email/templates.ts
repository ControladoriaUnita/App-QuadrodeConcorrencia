/**
 * Modelos de e-mail do link de cotação e dos avisos à equipe (HTML simples, compatível com Outlook),
 * no mesmo visual dos e-mails do Cadastro de Fornecedores.
 */
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const br = (iso: string) => iso.split('-').reverse().join('/')

function layout(title: string, bodyHtml: string, footer = 'Mensagem automática. Em caso de dúvida, fale com o comprador da Unità que enviou a cotação.'): string {
  return `<!doctype html><html><body style="margin:0;background:#f8f7f6;font-family:Segoe UI,Arial,sans-serif;color:#1a1817">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px">
<table width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #e2dfdc;border-radius:12px">
<tr><td style="background:#231f20;border-bottom:3px solid #fe5000;padding:16px 24px;border-radius:12px 12px 0 0;color:#ffffff;font-weight:600">Unità Engenharia · Suprimentos</td></tr>
<tr><td style="padding:24px"><h2 style="margin:0 0 12px;font-size:18px">${esc(title)}</h2>${bodyHtml}</td></tr>
<tr><td style="padding:12px 24px;color:#77716d;font-size:12px;border-top:1px solid #f0eeec">${footer}</td></tr>
</table></td></tr></table></body></html>`
}

const button = (href: string, label: string) =>
  `<p style="margin:20px 0"><a href="${esc(href)}" style="background:#fe5000;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">${esc(label)}</a></p>`

export function quoteInviteEmail(p: { supplierName: string; competitionTitle: string; workName: string; deadline: string; itemCount: number; url: string }) {
  const subject = `Unità Engenharia — cotação: ${p.competitionTitle}`
  const html = layout(
    'Pedido de cotação',
    `<p>Olá! A Unità Engenharia convida <b>${esc(p.supplierName)}</b> a cotar <b>${esc(p.competitionTitle)}</b> para a obra <b>${esc(p.workName)}</b> (${p.itemCount} ${p.itemCount === 1 ? 'item' : 'itens'}).</p>
<p>Pelo link abaixo você informa o preço unitário de cada item (ou marca “Não possuo”), as condições comerciais e anexa a proposta em PDF. Ao abrir, enviaremos um código de confirmação para este e-mail.</p>
${button(p.url, 'Abrir a cotação')}
<p style="color:#77716d;font-size:13px">O link é pessoal e aceita respostas até <b>${br(p.deadline)}</b>. Até lá você pode corrigir e reenviar.</p>`,
  )
  return { subject, html }
}

/** Aviso à equipe: o que aconteceu, os dados em linhas e o botão que abre o app */
export function noticeEmail(p: { title: string; ref: string; lines: [string, string][]; url: string; button: string }) {
  const rows = p.lines
    .map(([k, v]) => `<tr><td style="padding:4px 16px 4px 0;color:#77716d;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:4px 0">${esc(v)}</td></tr>`)
    .join('')
  const html = layout(p.title, `<table cellpadding="0" cellspacing="0" style="font-size:14px">${rows}</table>${button(p.url, p.button)}`, 'Mensagem automática do Quadro de Concorrência.')
  return { subject: `QC Unità — ${p.title} (${p.ref})`, html }
}

export function quoteCodeEmail(p: { code: string; competitionTitle: string }) {
  const subject = `Unità Engenharia — código de acesso: ${p.code}`
  const html = layout(
    'Código de acesso à cotação',
    `<p>Use o código abaixo para abrir a cotação <b>${esc(p.competitionTitle)}</b>:</p>
<p style="font-size:28px;letter-spacing:6px;font-weight:700;margin:16px 0">${esc(p.code)}</p>
<p style="color:#77716d;font-size:13px">O código vale por 10 minutos. Se você não pediu, ignore esta mensagem.</p>`,
  )
  return { subject, html }
}
