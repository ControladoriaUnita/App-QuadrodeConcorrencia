/**
 * Endereço do app para os links dos e-mails: APP_URL (produção) ou o endereço que o navegador usou
 * (cabeçalho Host; o servidor de desenvolvimento monta a URL interna sem a porta).
 */
export function appUrl(req: Request): string {
  const fixed = process.env.APP_URL?.trim()
  if (fixed) return fixed.replace(/\/+$/, '')
  const url = new URL(req.url)
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host')
  const proto = req.headers.get('x-forwarded-proto') ?? url.protocol.replace(':', '')
  return host ? `${proto}://${host}` : url.origin
}
