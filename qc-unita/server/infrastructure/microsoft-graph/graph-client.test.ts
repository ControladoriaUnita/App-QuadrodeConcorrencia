import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeGraph, json } from './fake-graph'
import { columnIndex, columnName, columnRuns, GraphClient, parseArea, rowSpans, type CellValue, type SheetRef } from './graph-client'

const ref: SheetRef = { driveId: 'b!drive', itemId: 'ITEM', sheet: 'BD_Orcamento' }
const credentials = { tenantId: 'tenant', clientId: 'client', clientSecret: 'secret' }

describe('endereços de planilha', () => {
  it('converte colunas e áreas', () => {
    expect([columnName(0), columnName(21), columnName(26), columnName(701)]).toEqual(['A', 'V', 'AA', 'ZZ'])
    expect([columnIndex('A'), columnIndex('V'), columnIndex('AA')]).toEqual([0, 21, 26])
    expect(parseArea("'BD Orçamentos'!B3:V250000")).toMatchObject({ firstColumn: 1, firstRow: 3, lastColumn: 21, lastRow: 250000 })
    expect(parseArea('Aba!C7')).toMatchObject({ firstColumn: 2, lastColumn: 2, firstRow: 7, lastRow: 7 })
  })

  it('agrupa colunas próximas e linhas contíguas', () => {
    expect(columnRuns([0, 1, 2, 4, 7, 12, 13])).toEqual([{ from: 0, to: 7 }, { from: 12, to: 13 }])
    expect(rowSpans([2, 3, 4, 9, 10, 15])).toEqual([[2, 4], [9, 10], [15, 15]])
  })
})

describe('GraphClient', () => {
  const sheet: CellValue[][] = [
    ['A', 'B', 'C', 'D', 'E'],
    ...Array.from({ length: 10 }, (_, i) => [i + 2, `b${i + 2}`, '', `d${i + 2}`, (i + 2) * 10]),
  ]

  it('lê a área usada e faixas em blocos, só as colunas pedidas', async () => {
    const g = fakeGraph(sheet)
    const client = new GraphClient(credentials, { fetch: g.fetch })
    expect(await client.usedRange(ref)).toMatchObject({ firstRow: 1, lastRow: 11, firstColumn: 0, lastColumn: 4 })
    // Colunas A, B e E: lidas juntas (A:E, buraco pequeno), mas só elas preenchidas; 15 células → 3 linhas por bloco
    const rows = await client.readRows(ref, { columns: [0, 1, 4], rows: [[2, 6], [9, 11]], maxCells: 15, concurrency: 2 })
    expect(rows).toHaveLength(8)
    expect(rows[0]).toEqual([2, 'b2', null, null, 20])
    expect(rows[5]).toEqual([9, 'b9', null, null, 90])
    expect(rows[7]).toEqual([11, 'b11', null, null, 110])
    expect(g.calls.filter((c) => c !== 'usedRange')).toEqual(['A2:E4', 'A5:E6', 'A9:E11'])
    // Colunas distantes: uma faixa por coluna
    g.calls.length = 0
    const sparse = await client.readRows(ref, { columns: [0, 4], rows: [[2, 11]], maxCells: 6 })
    expect(sparse.map((r) => r[4])).toEqual([20, 30, 40, 50, 60, 70, 80, 90, 100, 110])
    expect(g.calls.sort()).toEqual(['A2:A7', 'A8:A11', 'E2:E7', 'E8:E11'])
    // Um único login para todas as chamadas
    expect(g.tokens()).toBe(1)
  })

  it('espera e repete quando o Graph limita as requisições (429)', async () => {
    let throttled = 0
    const g = fakeGraph(sheet, { onRange: () => (throttled++ < 1 ? json(429, {}, { 'retry-after': '0' }) : null) })
    const rows = await new GraphClient(credentials, { fetch: g.fetch }).readRows(ref, { columns: [0], rows: [[2, 3]] })
    expect(rows.map((r) => r[0])).toEqual([2, 3])
    expect(throttled).toBe(2)
  })

  it('sem permissão no arquivo → mostra o motivo da Microsoft e o que conferir', async () => {
    const g = fakeGraph(sheet, { onRange: () => json(403, { error: { message: 'Access denied' } }) })
    await expect(new GraphClient(credentials, { fetch: g.fetch }).rangeValues(ref, 'A1:A2')).rejects.toThrow(/Graph 403: Access denied.*Sites\.Read\.All.*rótulo/)
  })

  it('arquivo inacessível → aponta tenant, consentimento e as variáveis da planilha', async () => {
    const g = fakeGraph(sheet, { onRange: () => json(404, { error: { message: 'ItemNotFound' } }) })
    await expect(new GraphClient(credentials, { fetch: g.fetch }).rangeValues(ref, 'A1:A2')).rejects.toThrow(/ItemNotFound.*MS_GRAPH_TENANT_ID.*BUDGET_SHEET_ITEM_ID/)
  })

  it('arquivo existe mas sem a aba → lista as abas existentes', async () => {
    const file = { name: 'Orçamentos.xlsx', sheets: ['BD_Físico por atividade', 'BD_Orçamentos'] }
    const g = fakeGraph(sheet, { file, onRange: () => json(404, { error: { message: 'ItemNotFound' } }) })
    const err = (await new GraphClient(credentials, { fetch: g.fetch }).rangeValues(ref, 'A1:A2').catch((e: unknown) => e)) as Error
    expect(err.message).toContain('"Orçamentos.xlsx" foi encontrado, mas não tem a aba "BD_Orcamento"')
    expect(err.message).toContain('Abas existentes: BD_Físico por atividade, BD_Orçamentos.')
  })

  it('login recusado → mensagem do Entra sem o segredo', async () => {
    const fetch = (async () => json(401, { error_description: 'AADSTS7000215: Invalid client secret provided.\r\nTrace ID: x' })) as typeof globalThis.fetch
    const err = (await new GraphClient(credentials, { fetch }).usedRange(ref).catch((e: unknown) => e)) as Error
    expect(err.message).toBe('Falha na autenticação com a Microsoft: AADSTS7000215: Invalid client secret provided.')
    expect(err.message).not.toContain('secret provided.\r')
  })

  it('credencial federada tem prioridade; recusada, cai no segredo', async () => {
    const proofs: string[] = []
    const fetch = (async (_url: string, init: RequestInit) => {
      const body = new URLSearchParams(String(init.body))
      if (body.get('client_assertion')) {
        proofs.push('federated')
        return json(400, { error_description: 'AADSTS70021: No matching federated identity record found.' })
      }
      if (body.get('client_secret')) {
        proofs.push('secret')
        return json(200, { access_token: 't', expires_in: 3600 })
      }
      return json(200, { address: 'BD_Orcamento!A1:B2' })
    }) as unknown as typeof globalThis.fetch
    const client = new GraphClient({ ...credentials, federatedAssertion: () => 'oidc' }, { fetch })
    await client.usedRange(ref)
    expect([proofs, client.lastMethod]).toEqual([['federated', 'secret'], 'secret'])
  })

  it('tempo esgotado → mensagem clara', async () => {
    const fetch = (async (_url: string, init: RequestInit) =>
      new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('t'), { name: 'TimeoutError' }))))) as unknown as typeof globalThis.fetch
    await expect(new GraphClient(credentials, { fetch, timeoutMs: 10 }).usedRange(ref)).rejects.toThrow('não respondeu em 0 s')
  })
})

describe('arquivo pelo caminho na biblioteca', () => {
  it('itemId começando com "/" vira root:/caminho: (cada pasta codificada)', async () => {
    const urls: string[] = []
    const fetch = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('login.microsoftonline.com')) return json(200, { access_token: 't', expires_in: 3600 })
      urls.push(url)
      return json(200, { values: [['x']] })
    }) as typeof globalThis.fetch
    const byPath = { driveId: 'b!drive', itemId: '/06 - API/BD_Orçamentos.xlsx', sheet: 'Orçamento' }
    await new GraphClient(credentials, { fetch }).rangeValues(byPath, 'A1:A1')
    expect(decodeURIComponent(urls[0]!)).toContain("/drives/b!drive/root:/06 - API/BD_Orçamentos.xlsx:/workbook/worksheets('Orçamento')/range(address='A1:A1')")
    expect(urls[0]).not.toContain('/items/')
  })
})

describe('Excel na web recusa o arquivo (WAC)', () => {
  // xlsx mínimo de verdade: aba "Orçamento" com A1:B2 = Obra_pla | Valor / 2041 | 10,5
  const xlsx = async () => {
    const { zipSync, strToU8 } = await import('fflate')
    const x = (s: string) => strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${s}`)
    return zipSync({
      '[Content_Types].xml': x('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'),
      '_rels/.rels': x('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
      'xl/workbook.xml': x('<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Orçamento" sheetId="1" r:id="rId1"/></sheets></workbook>'),
      'xl/_rels/workbook.xml.rels': x('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
      'xl/worksheets/sheet1.xml': x('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Obra_pla</t></is></c><c r="B1" t="inlineStr"><is><t>Valor</t></is></c></row><row r="2"><c r="A2"><v>2041</v></c><c r="B2"><v>10.5</v></c></row></sheetData></worksheet>'),
    })
  }

  afterEach(() => vi.useRealTimers())
  const orc = { driveId: 'b!drive', itemId: '/06 - API/BD_Orçamentos.xlsx', sheet: 'Orçamento' }
  const wacGraph = async () => {
    const bytes = await xlsx()
    const state = { downloads: 0, cTag: 'v1' }
    const fetch = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('login.microsoftonline.com')) return json(200, { access_token: 't', expires_in: 3600 })
      if (url.endsWith('/content')) {
        state.downloads++
        return new Response(bytes, { status: 200 })
      }
      if (url.includes('select=cTag')) return json(200, { cTag: state.cTag })
      return json(403, { error: { message: 'Could not obtain a WAC access token.' } })
    }) as typeof globalThis.fetch
    return { client: new GraphClient(credentials, { fetch }), state }
  }

  it('baixa o arquivo uma vez e lê a aba dele, no mesmo formato do Graph', async () => {
    const { client, state } = await wacGraph()
    expect(await client.usedRange(orc)).toMatchObject({ firstRow: 1, lastRow: 2, firstColumn: 0, lastColumn: 1 })
    expect(await client.rangeValues(orc, 'A1:C2')).toEqual([
      ['Obra_pla', 'Valor', ''],
      [2041, 10.5, ''],
    ])
    expect(await client.readRows(orc, { columns: [0, 1], rows: [[2, 2]] })).toEqual([[2041, 10.5]])
    expect(state.downloads).toBe(1)
  })

  it('passado o prazo, só baixa de novo se o arquivo mudou (cTag)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { client, state } = await wacGraph()
    await client.usedRange(orc)
    vi.setSystemTime(Date.now() + 6 * 60_000)
    await client.usedRange(orc)
    expect(state.downloads).toBe(1)
    state.cTag = 'v2'
    vi.setSystemTime(Date.now() + 6 * 60_000)
    await client.usedRange(orc)
    expect(state.downloads).toBe(2)
  })
})

describe('GraphClient: gravação do backup', () => {
  /** Graph de mentira só para escrita: guarda cada chamada (método, URL sem o host, cabeçalho de faixa) */
  function writer(respond: (method: string, url: string) => Response | null = () => null) {
    const calls: string[] = []
    const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('login.microsoftonline.com')) return json(200, { access_token: 't', expires_in: 3600 })
      const method = init?.method ?? 'GET'
      const range = (init?.headers as Record<string, string> | undefined)?.['content-range']
      calls.push(`${method} ${url.replace('https://graph.microsoft.com/v1.0', '')}${range ? ` [${range}]` : ''}`)
      return respond(method, url) ?? (url.includes('createUploadSession') ? json(200, { uploadUrl: 'https://upload.example/s' }) : json(200, { id: 'NEW' }))
    }
    return { client: new GraphClient(credentials, { fetch: fetch as typeof globalThis.fetch }), calls }
  }
  const folder = { driveId: 'D', folderId: 'F' }

  it('arquivo pequeno vai num PUT; grande vai em partes de 10 MiB pela sessão de envio, sem o token', async () => {
    const { client, calls } = writer()
    await client.upload(folder, 'Obra 1/QC-0001 - Aço/QC-0001.json', new Uint8Array(10))
    expect(calls).toEqual(['PUT /drives/D/items/F:/Obra%201/QC-0001%20-%20A%C3%A7o/QC-0001.json:/content'])
    calls.length = 0
    await client.upload(folder, 'a/grande.pdf', new Uint8Array(12 * 1024 * 1024))
    expect(calls).toEqual([
      'POST /drives/D/items/F:/a/grande.pdf:/createUploadSession',
      'PUT https://upload.example/s [bytes 0-10485759/12582912]',
      'PUT https://upload.example/s [bytes 10485760-12582911/12582912]',
    ])
  })

  it('move para Removidos: pasta que já existe (409) segue, arquivo sumido (404) não é erro', async () => {
    const { client, calls } = writer((method) => (method === 'POST' ? json(409, {}) : method === 'PATCH' ? json(404, {}) : null))
    await client.move(folder, 'qc/Anexos/x.pdf', 'qc/Anexos/Removidos')
    expect(calls).toEqual([
      'POST /drives/D/items/F:/qc/Anexos:/children',
      'GET /drives/D/items/F:/qc/Anexos/Removidos?$select=id',
      'PATCH /drives/D/items/F:/qc/Anexos/x.pdf?@microsoft.graph.conflictBehavior=rename',
    ])
  })

  it('sem permissão de escrita explica o Sites.ReadWrite.All', async () => {
    const { client } = writer(() => json(403, { error: { message: 'Access denied' } }))
    await expect(client.upload(folder, 'LEIA-ME.txt', new Uint8Array(1))).rejects.toThrow(/Sites\.ReadWrite\.All/)
  })
})
