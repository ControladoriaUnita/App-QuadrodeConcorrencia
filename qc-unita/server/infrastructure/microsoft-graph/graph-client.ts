/**
 * Cliente mínimo do Microsoft Graph (app-only / client credentials), sem SDK. Roda só no servidor.
 *
 *  - Identidade do app no Entra ID: credencial federada da Vercel (token OIDC da implantação como
 *    client_assertion, sem segredo) ou, na falta dela, MS_GRAPH_CLIENT_SECRET.
 *  - Token em cache até pouco antes de expirar.
 *  - Planilhas grandes são lidas em BLOCOS de linhas por endereço (range(address='A2:V5001')),
 *    nunca num usedRange gigante: cada resposta fica pequena e dentro do tempo da função.
 *  - `fetch` injetável para testes.
 */
import { AppError } from '../../application/context'

export interface GraphCredentials {
  tenantId: string
  clientId: string
  /** Opcional quando há asserção federada */
  clientSecret?: string | null
  /** Token OIDC da implantação (Vercel), ou null fora dela */
  federatedAssertion?: () => string | null
}

/** Planilha: arquivo no SharePoint/OneDrive + aba */
export interface SheetRef {
  driveId: string
  /** ID do arquivo na biblioteca, ou o caminho dele começando com "/" (ex.: /Pasta/Arquivo.xlsx) */
  itemId: string
  sheet: string
}

/** Área usada da aba (linhas 1-based, colunas 0-based: A = 0) */
export interface SheetArea {
  address: string
  firstRow: number
  lastRow: number
  firstColumn: number
  lastColumn: number
}

export type CellValue = string | number | boolean | null

export interface ReadRowsOptions {
  /** Colunas a ler (0-based: A = 0). As demais ficam null na linha devolvida. */
  columns: number[]
  /** Faixas de linhas [de, até] (1-based, inclusivas), lidas na ordem dada */
  rows: [number, number][]
  /** Células por chamada (define o tamanho do bloco de linhas) */
  maxCells?: number
  /** Chamadas simultâneas */
  concurrency?: number
}

export class GraphError extends AppError {
  constructor(
    message: string,
    /** Status HTTP do Graph/Entra (0 = sem resposta) */
    readonly graphStatus: number,
  ) {
    super('SHAREPOINT', message, 502, { graphStatus })
    this.name = 'GraphError'
  }
}

/** O Excel na web (WAC) não abriu o arquivo (tamanho, proteção…): a aba é lida do arquivo baixado. */
class WacError extends GraphError {}

type Fetch = typeof fetch

const GRAPH = 'https://graph.microsoft.com/v1.0'
const JWT_BEARER = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer'
const DEFAULT_TIMEOUT_MS = 30_000
const MAX_RETRIES = 2
/** De quanto em quanto tempo o arquivo baixado confere se mudou no SharePoint (quando o Excel na web recusa) */
const FILE_TTL_MS = 5 * 60 * 1000

export class GraphClient {
  private token: { value: string; expiresAt: number } | null = null
  private pendingToken: Promise<string> | null = null
  private readonly files = new Map<string, { checkedAt: number; cTag: string; rows: Promise<CellValue[][]> }>()
  private readonly fetchImpl: Fetch
  private readonly timeoutMs: number
  /** Como o último token foi obtido */
  lastMethod: 'federated' | 'secret' | null = null

  constructor(
    private readonly credentials: GraphCredentials,
    opts: { fetch?: Fetch; timeoutMs?: number } = {},
  ) {
    this.fetchImpl = opts.fetch ?? ((...args) => fetch(...args))
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  // --------------------------------------------------------------------------- planilhas
  /** Endereço da área usada da aba (sem os valores). */
  async usedRange(ref: SheetRef): Promise<SheetArea> {
    return this.viaFile(
      ref,
      async () => {
        const body = (await this.get(`${sheetUrl(ref)}/usedRange(valuesOnly=true)?$select=address`, ref)) as { address?: string }
        if (!body.address) throw new GraphError(`O Microsoft Graph não informou a área usada da aba "${ref.sheet}".`, 200)
        return parseArea(body.address)
      },
      (rows) => parseArea(`A1:${columnName(Math.max(1, ...rows.map((r) => r.length)) - 1)}${Math.max(1, rows.length)}`),
    )
  }

  /** Valores de uma faixa (ex.: "A2:V5001"). */
  async rangeValues(ref: SheetRef, address: string): Promise<CellValue[][]> {
    return this.viaFile(
      ref,
      async () => {
        const url = `${sheetUrl(ref)}/range(address='${encodeURIComponent(address)}')?$select=values`
        const body = (await this.get(url, ref)) as { values?: CellValue[][] }
        return body.values ?? []
      },
      (rows) => {
        // Mesmo formato do Graph: matriz do tamanho pedido, célula vazia = ''
        const a = parseArea(address)
        return Array.from({ length: a.lastRow - a.firstRow + 1 }, (_, i) =>
          Array.from({ length: a.lastColumn - a.firstColumn + 1 }, (_, j) => rows[a.firstRow - 1 + i]?.[a.firstColumn + j] ?? ''),
        )
      },
    )
  }

  /** Lê pelo Excel na web; se ele recusar o arquivo (WAC), lê a aba do arquivo baixado. */
  private async viaFile<T>(ref: SheetRef, viaGraph: () => Promise<T>, viaRows: (rows: CellValue[][]) => T): Promise<T> {
    const key = `${ref.driveId}|${ref.itemId}|${ref.sheet}`
    if (!this.files.has(key)) {
      try {
        return await viaGraph()
      } catch (e) {
        if (!(e instanceof WacError)) throw e
      }
    }
    return viaRows(await this.fileRows(ref, key))
  }

  /** Arquivo baixado e lido; passado o prazo, confere a versão (cTag) e só baixa de novo se o arquivo mudou. */
  private fileRows(ref: SheetRef, key: string): Promise<CellValue[][]> {
    const old = this.files.get(key)
    if (old && Date.now() - old.checkedAt < FILE_TTL_MS) return old.rows
    const entry = { checkedAt: Date.now(), cTag: '', rows: Promise.resolve<CellValue[][]>([]) }
    entry.rows = (async () => {
      const meta = (await this.get(`${itemUrl(ref)}?$select=cTag`, ref)) as { cTag?: string }
      entry.cTag = meta.cTag ?? ''
      if (old && entry.cTag && entry.cTag === old.cTag) return old.rows
      return this.download(ref)
    })()
    this.files.set(key, entry)
    entry.rows.catch(() => {
      if (this.files.get(key) === entry) this.files.delete(key)
    })
    return entry.rows
  }

  private async download(ref: SheetRef): Promise<CellValue[][]> {
    const t0 = Date.now()
    const res = await this.send(`${itemUrl(ref)}/content`, { headers: { authorization: `Bearer ${await this.accessToken()}` } })
    if (!res.ok) throw new GraphError(`Não foi possível baixar o arquivo de orçamentos do SharePoint (Graph ${res.status}).`, res.status)
    const bytes = Buffer.from(await res.arrayBuffer())
    const t1 = Date.now()
    const { readSheet, SheetNotFoundError } = await import('read-excel-file/node')
    const data = await readSheet(bytes, ref.sheet).catch((e: unknown) => {
      if (e instanceof SheetNotFoundError) throw new GraphError(`O arquivo de orçamentos não tem a aba "${ref.sheet}". Renomeie a aba ou ajuste BUDGET_SHEET_NAME.`, 404)
      throw e
    })
    // Medida para acompanhar o crescimento do arquivo nos logs da Vercel
    console.info(`[sharepoint] aba ${ref.sheet}: ${(bytes.length / 1e6).toFixed(1)} MB baixados em ${t1 - t0} ms, ${data.length} linhas lidas em ${Date.now() - t1} ms`)
    // Datas viram o número de série do Excel, como o Graph devolve
    return data.map((row) => row.map((v) => (v instanceof Date ? v.getTime() / 86_400_000 + 25_569 : (v as CellValue))))
  }

  /**
   * Lê linhas em blocos: só as colunas pedidas (agrupadas em faixas contíguas) e só as faixas de
   * linhas pedidas. Devolve uma linha por linha pedida, na mesma ordem, indexada pela coluna.
   */
  async readRows(ref: SheetRef, opts: ReadRowsOptions): Promise<CellValue[][]> {
    const runs = columnRuns(opts.columns)
    const wanted = new Set(opts.columns)
    const width = Math.max(-1, ...opts.columns) + 1
    const total = opts.rows.reduce((n, [from, to]) => n + Math.max(0, to - from + 1), 0)
    const out: CellValue[][] = Array.from({ length: total }, () => new Array<CellValue>(width).fill(null))

    const tasks: (() => Promise<void>)[] = []
    let base = 0
    for (const [from, to] of opts.rows) {
      for (const run of runs) {
        const runWidth = run.to - run.from + 1
        const blockRows = Math.max(1, Math.floor((opts.maxCells ?? 100_000) / runWidth))
        for (let start = from; start <= to; start += blockRows) {
          const end = Math.min(to, start + blockRows - 1)
          const offset = base + (start - from)
          tasks.push(async () => {
            const values = await this.rangeValues(ref, `${columnName(run.from)}${start}:${columnName(run.to)}${end}`)
            values.forEach((row, i) => {
              const target = out[offset + i]
              if (!target) return
              row.forEach((v, j) => {
                if (wanted.has(run.from + j)) target[run.from + j] = v === '' ? null : v
              })
            })
          })
        }
      }
      base += Math.max(0, to - from + 1)
    }
    await runLimited(tasks, opts.concurrency ?? 4)
    return out
  }

  // --------------------------------------------------------------------------- e-mail
  /** Envia um e-mail HTML pela caixa `sender` (permissão de aplicativo Mail.Send). */
  async sendMail(sender: string, message: { to: string[]; subject: string; html: string }): Promise<void> {
    const res = await this.send(`${GRAPH}/users/${encodeURIComponent(sender)}/sendMail`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await this.accessToken()}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        message: {
          subject: message.subject,
          body: { contentType: 'HTML', content: message.html },
          toRecipients: message.to.map((address) => ({ emailAddress: { address } })),
        },
        saveToSentItems: true,
      }),
    })
    if (res.status === 202) return
    const detail = ((await res.json().catch(() => ({}))) as { error?: { message?: string } }).error?.message ?? res.statusText
    if (res.status === 401 || res.status === 403) {
      this.token = null
      throw new GraphError(
        `O login na Microsoft funcionou, mas o aplicativo não tem permissão para enviar e-mail pela caixa ${sender} (Graph ${res.status}). ` +
          'Falta a permissão de aplicativo Mail.Send com consentimento do administrador (ou a caixa está fora da política de acesso do Exchange).',
        res.status,
      )
    }
    if (res.status === 404) throw new GraphError(`A caixa de e-mail ${sender} não foi encontrada no Microsoft 365 (MAIL_SENDER): ${detail}`, 404)
    throw new GraphError(`O Microsoft 365 recusou o e-mail (Graph ${res.status}): ${detail}`, res.status)
  }

  // --------------------------------------------------------------------------- backup (gravação de arquivos)
  /** Pasta do SharePoint a partir do link copiado no navegador ("Copiar link" ou a barra de endereço) */
  async resolveFolder(url: string): Promise<{ driveId: string; folderId: string; name: string; webUrl: string }> {
    const share = 'u!' + Buffer.from(url.trim()).toString('base64url')
    const res = await this.call('GET', `${GRAPH}/shares/${share}/driveItem?$select=id,name,webUrl,folder,parentReference`)
    if (res.status === 404 || res.status === 400) throw new GraphError('O link não abriu nenhuma pasta do SharePoint. Copie o link da pasta pelo navegador e cole de novo.', res.status)
    const item = (await this.ok(res, 'abrir a pasta de backup')) as { id: string; name: string; webUrl: string; folder?: unknown; parentReference?: { driveId?: string } }
    if (!item.folder || !item.parentReference?.driveId) throw new GraphError(`"${item.name}" é um arquivo, não uma pasta. Cole o link de uma pasta.`, 400)
    return { driveId: item.parentReference.driveId, folderId: item.id, name: item.name, webUrl: item.webUrl }
  }

  /** Grava o arquivo no caminho relativo à pasta, substituindo o anterior (o SharePoint guarda as versões) */
  async upload(folder: { driveId: string; folderId: string }, path: string, content: Uint8Array): Promise<void> {
    const url = `${pathUrl(folder, path)}`
    if (content.length <= SIMPLE_UPLOAD_MAX) {
      await this.ok(await this.call('PUT', `${url}:/content`, { body: content, headers: { 'content-type': 'application/octet-stream' } }), `gravar ${path}`)
      return
    }
    // Acima de 4 MB o Graph exige sessão de envio em partes (múltiplos de 320 KiB)
    const session = (await this.ok(
      await this.call('POST', `${url}:/createUploadSession`, { json: { item: { '@microsoft.graph.conflictBehavior': 'replace' } } }),
      `gravar ${path}`,
    )) as { uploadUrl: string }
    for (let start = 0; start < content.length; start += UPLOAD_CHUNK) {
      const part = content.subarray(start, Math.min(start + UPLOAD_CHUNK, content.length))
      // A URL da sessão já é autorizada: não leva o token
      const res = await this.send(session.uploadUrl, {
        method: 'PUT',
        body: part as BodyInit,
        headers: { 'content-range': `bytes ${start}-${start + part.length - 1}/${content.length}` },
      })
      if (!res.ok) throw new GraphError(`O SharePoint recusou parte do arquivo ${path} (Graph ${res.status}).`, res.status)
    }
  }

  /** Move o arquivo para a subpasta `toFolderPath` (criada se faltar). Arquivo que já não existe: nada a fazer. */
  async move(folder: { driveId: string; folderId: string }, path: string, toFolderPath: string): Promise<void> {
    const cut = toFolderPath.lastIndexOf('/')
    const parent = cut < 0 ? '' : toFolderPath.slice(0, cut)
    const name = toFolderPath.slice(cut + 1)
    const create = await this.call('POST', `${parent ? `${pathUrl(folder, parent)}:` : itemBase(folder)}/children`, {
      json: { name, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' },
    })
    if (create.status !== 409) await this.ok(create, `criar a pasta ${toFolderPath}`)
    const target = (await this.ok(await this.call('GET', `${pathUrl(folder, toFolderPath)}?$select=id`), `abrir a pasta ${toFolderPath}`)) as { id: string }
    const res = await this.call('PATCH', `${pathUrl(folder, path)}?@microsoft.graph.conflictBehavior=rename`, { json: { parentReference: { id: target.id } } })
    if (res.status === 404) return
    await this.ok(res, `mover ${path}`)
  }

  /** Chamada autenticada ao Graph; 429/503/504 esperam e tentam de novo */
  private async call(method: string, url: string, opts: { json?: unknown; body?: Uint8Array; headers?: Record<string, string> } = {}): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.send(url, {
        method,
        headers: { authorization: `Bearer ${await this.accessToken()}`, ...(opts.json ? { 'content-type': 'application/json' } : {}), ...opts.headers },
        body: opts.json ? JSON.stringify(opts.json) : (opts.body as BodyInit | undefined),
      })
      if ((res.status === 429 || res.status === 503 || res.status === 504) && attempt < MAX_RETRIES) {
        await sleep(Math.min(Number(res.headers.get('retry-after') ?? 1) || 0, 10) * 1000)
        continue
      }
      return res
    }
  }

  private async ok(res: Response, what: string): Promise<unknown> {
    if (res.ok) return res.status === 204 ? null : res.json().catch(() => null)
    const detail = ((await res.json().catch(() => ({}))) as { error?: { message?: string } }).error?.message ?? res.statusText
    if (res.status === 401 || res.status === 403) {
      this.token = null
      throw new GraphError(
        `A Microsoft recusou ${what} (Graph ${res.status}: ${detail}). Confira se o registro do app no Entra tem a permissão de aplicativo Sites.ReadWrite.All com consentimento do administrador (a permissão leva alguns minutos para valer).`,
        res.status,
      )
    }
    throw new GraphError(`O SharePoint respondeu ${res.status} ao ${what}: ${detail}`, res.status)
  }

  // --------------------------------------------------------------------------- HTTP
  private async get(url: string, ref: SheetRef): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.send(url, { headers: { authorization: `Bearer ${await this.accessToken()}` } })
      // Limite de requisições / indisponibilidade momentânea: espera e tenta de novo
      if ((res.status === 429 || res.status === 503 || res.status === 504) && attempt < MAX_RETRIES) {
        await sleep(Math.min(Number(res.headers.get('retry-after') ?? 1) || 0, 10) * 1000)
        continue
      }
      if (res.ok) return res.json()
      const detail = ((await res.json().catch(() => ({}))) as { error?: { message?: string } }).error?.message ?? res.statusText
      if (res.status === 401 || res.status === 403) {
        // O login funcionou (há token), mas a Microsoft recusou o arquivo; o motivo dela diz se é permissão, rótulo etc.
        if (/WAC/.test(detail)) throw new WacError(`O Excel na web não abriu o arquivo de orçamentos (Graph ${res.status}: ${detail}).`, res.status)
        this.token = null
        throw new GraphError(
          `O login na Microsoft funcionou, mas ela recusou a leitura do arquivo de orçamentos do SharePoint (Graph ${res.status}: ${detail}). ` +
            'Confira se o app tem Sites.Read.All com consentimento do administrador e se o arquivo não tem rótulo de confidencialidade que o criptografe.',
          res.status,
        )
      }
      if (res.status === 404) throw new GraphError(await this.describeNotFound(ref, detail), 404)
      throw new GraphError(`O Microsoft Graph respondeu ${res.status} ao ler a aba "${ref.sheet}": ${detail}`, res.status)
    }
  }

  /** 404 na aba: separa "arquivo inacessível" de "aba com outro nome" (e lista as abas que existem). */
  private async describeNotFound(ref: SheetRef, detail: string): Promise<string> {
    const auth = { headers: { authorization: `Bearer ${await this.accessToken()}` } }
    const item = await this.send(`${itemUrl(ref)}?$select=name`, auth).catch(() => null)
    if (item?.ok) {
      const { name } = (await item.json().catch(() => ({}))) as { name?: string }
      const sheets = await this.send(`${itemUrl(ref)}/workbook/worksheets?$select=name`, auth).catch(() => null)
      const list = sheets?.ok ? (((await sheets.json().catch(() => ({}))) as { value?: { name?: string }[] }).value ?? []).map((s) => s.name) : []
      return (
        `O arquivo "${name ?? ref.itemId}" foi encontrado, mas não tem a aba "${ref.sheet}". ` +
        (list.length ? `Abas existentes: ${list.join(', ')}. ` : '') +
        'Renomeie a aba ou ajuste BUDGET_SHEET_NAME.'
      )
    }
    if (item?.status === 401 || item?.status === 403) {
      return 'O login na Microsoft funcionou, mas o aplicativo não tem permissão para abrir o arquivo de orçamentos do SharePoint. Confira o consentimento do administrador para Sites.Read.All.'
    }
    return (
      `O aplicativo não encontrou o arquivo de orçamentos no SharePoint (Graph 404: ${detail}). ` +
      'Confira se o app foi registrado no Entra ID do mesmo tenant do SharePoint (MS_GRAPH_TENANT_ID), ' +
      'se o consentimento para Sites.Read.All foi concedido e se BUDGET_SHEET_DRIVE_ID / BUDGET_SHEET_ITEM_ID apontam para o arquivo certo.'
    )
  }

  private async send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchImpl(url, { ...init, signal: AbortSignal.timeout(this.timeoutMs) })
    } catch (err) {
      const e = err as { name?: string; message?: string; cause?: { code?: string } }
      if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
        throw new GraphError(`A Microsoft não respondeu em ${Math.round(this.timeoutMs / 1000)} s. Tente de novo em instantes.`, 0)
      }
      throw new GraphError(`Falha de rede ao chamar a Microsoft: ${e?.cause?.code ?? e?.message ?? 'erro desconhecido'}.`, 0)
    }
  }

  private async accessToken(): Promise<string> {
    if (this.token && Date.now() < this.token.expiresAt) return this.token.value
    // Blocos lidos em paralelo compartilham o mesmo login
    this.pendingToken ??= this.login().finally(() => (this.pendingToken = null))
    return this.pendingToken
  }

  private async login(): Promise<string> {
    const { clientSecret } = this.credentials
    const assertion = this.credentials.federatedAssertion?.() ?? null
    let res: Response | null = null
    if (assertion) {
      res = await this.requestToken({ client_assertion_type: JWT_BEARER, client_assertion: assertion })
      this.lastMethod = 'federated'
    }
    // Credencial federada ausente ou recusada → segredo, se houver
    if ((!res || !res.ok) && clientSecret) {
      res = await this.requestToken({ client_secret: clientSecret })
      this.lastMethod = 'secret'
    }
    if (!res) throw new GraphError('Sem credencial para a Microsoft: configure a credencial federada (Vercel) ou MS_GRAPH_CLIENT_SECRET.', 401)
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string }
    if (!res.ok || !body.access_token) {
      // A descrição do Entra não contém o segredo; pode ser mostrada
      throw new GraphError(`Falha na autenticação com a Microsoft: ${body.error_description?.split('\r\n')[0] ?? `HTTP ${res.status}`}`, res.status)
    }
    this.token = { value: body.access_token, expiresAt: Date.now() + Math.max((body.expires_in ?? 3600) - 120, 60) * 1000 }
    return this.token.value
  }

  private requestToken(proof: Record<string, string>): Promise<Response> {
    const { tenantId, clientId } = this.credentials
    return this.send(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, scope: 'https://graph.microsoft.com/.default', ...proof }),
    })
  }
}

// ----------------------------------------------------------------------------- endereços
const itemUrl = (ref: SheetRef) =>
  ref.itemId.startsWith('/')
    ? `${GRAPH}/drives/${encodeURIComponent(ref.driveId)}/root:${ref.itemId.split('/').map(encodeURIComponent).join('/')}:`
    : `${GRAPH}/drives/${encodeURIComponent(ref.driveId)}/items/${encodeURIComponent(ref.itemId)}`

/** Até 4 MB o arquivo vai num PUT só; acima, em partes de 10 MiB (múltiplo de 320 KiB, como o Graph pede) */
const SIMPLE_UPLOAD_MAX = 4 * 1024 * 1024
const UPLOAD_CHUNK = 32 * 320 * 1024

const itemBase = (f: { driveId: string; folderId: string }) => `${GRAPH}/drives/${encodeURIComponent(f.driveId)}/items/${encodeURIComponent(f.folderId)}`
/** Item pelo caminho relativo à pasta (sem o ":" final) */
const pathUrl = (f: { driveId: string; folderId: string }, path: string) => `${itemBase(f)}:/${path.split('/').map(encodeURIComponent).join('/')}`

const sheetUrl = (ref: SheetRef) => `${itemUrl(ref)}/workbook/worksheets('${encodeURIComponent(ref.sheet.replace(/'/g, "''"))}')`

/** 0 → A, 25 → Z, 26 → AA */
export function columnName(index: number): string {
  let name = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name
  return name
}

/** A → 0, Z → 25, AA → 26 */
export function columnIndex(name: string): number {
  return [...name.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1
}

/** "BD_Orcamento!A1:V250000" (ou "'Aba X'!B3") → área */
export function parseArea(address: string): SheetArea {
  const ref = address.slice(address.lastIndexOf('!') + 1)
  const m = /^\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/i.exec(ref)
  if (!m) throw new GraphError(`Endereço da área usada inesperado: ${address}`, 200)
  return {
    address,
    firstColumn: columnIndex(m[1]!),
    firstRow: Number(m[2]),
    lastColumn: columnIndex(m[3] ?? m[1]!),
    lastRow: Number(m[4] ?? m[2]),
  }
}

/** Agrupa colunas em faixas contíguas; buracos de até 2 colunas são lidos junto (menos chamadas). */
export function columnRuns(columns: number[], maxGap = 2): { from: number; to: number }[] {
  const sorted = [...new Set(columns)].filter((c) => c >= 0).sort((a, b) => a - b)
  const runs: { from: number; to: number }[] = []
  for (const c of sorted) {
    const last = runs.at(-1)
    if (last && c - last.to - 1 <= maxGap) last.to = c
    else runs.push({ from: c, to: c })
  }
  return runs
}

/** Agrupa números de linha (em ordem) em faixas contíguas [de, até]. */
export function rowSpans(rows: number[]): [number, number][] {
  const spans: [number, number][] = []
  for (const r of rows) {
    const last = spans.at(-1)
    if (last && r === last[1] + 1) last[1] = r
    else spans.push([r, r])
  }
  return spans
}

async function runLimited(tasks: (() => Promise<void>)[], limit: number) {
  let next = 0
  const worker = async () => {
    while (next < tasks.length) await tasks[next++]!()
  }
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), tasks.length) }, worker))
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
