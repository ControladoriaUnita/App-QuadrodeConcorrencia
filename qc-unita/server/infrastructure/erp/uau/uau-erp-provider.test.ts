import { afterEach, describe, expect, it, vi } from 'vitest'
import { createUauProvider } from '..'
import { UauClient } from './uau-client'
import { UauERPProvider } from './uau-erp-provider'

const config = { baseUrl: 'https://uau.example', integrationToken: 'int', login: 'user', password: 'pass' }
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
const pj = (code: number) => ({
  CodigoPessoa: code, NomePessoa: `Fornecedor ${code}`, TipoPessoa: 1, CpfPessoa: String(code).padStart(14, '0'), AtivoInativo: 0,
  ListaDadosPessoaEndereco: [], ListaDadosPessoaJuridica: [],
})

afterEach(() => vi.unstubAllGlobals())

/** UAU simulada: pessoas com os códigos dados, respondendo à condição "cod_pes > a and cod_pes <= b". */
function fakeUau(codes: number[], fail?: { from: number; status: number }) {
  const conditions: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/Autenticador/AutenticarUsuario')) return json(200, 'tok')
    const cond = (JSON.parse(String(init.body)) as { condicaoConsultarPessoa: string }).condicaoConsultarPessoa
    conditions.push(cond)
    const [, a, b] = /cod_pes > (\d+) and cod_pes <= (\d+)/.exec(cond)!.map(Number) as [number, number, number]
    if (fail && fail.from === a) return json(fail.status, { Descricao: 'Verifique os parâmetros da requisição.' })
    return json(200, codes.filter((c) => c > a && c <= b).map(pj))
  }))
  return conditions
}

describe('UauERPProvider.getSuppliers', () => {
  it('lê em faixas sequenciais até um trecho longo sem ninguém, atravessando buracos', async () => {
    const conditions = fakeUau([1, 50, 250, 420])
    const suppliers = await new UauERPProvider(config, { rangeSize: 100, stopAfterEmptyCodes: 200 }).getSuppliers()
    expect(suppliers.map((s) => s.erpId)).toEqual(['1', '50', '250', '420'])
    // 0–100, 100–200 (vazia), 200–300, 300–400 (vazia), 400–500, 500–600 e 600–700 (vazias) → para
    expect(conditions).toHaveLength(7)
    expect(conditions[0]).toBe('cod_pes > 0 and cod_pes <= 100')
  })

  it('respeita o teto de segurança', async () => {
    const conditions = fakeUau(Array.from({ length: 50 }, (_, i) => i + 1))
    await new UauERPProvider(config, { rangeSize: 10, maxCode: 30, stopAfterEmptyCodes: 20 }).getSuppliers()
    expect(conditions).toHaveLength(3)
  })

  it('passou do tempo total → erro claro antes do limite da Vercel', async () => {
    fakeUau([1])
    await expect(new UauERPProvider(config, { deadlineMs: 0 }).getSuppliers()).rejects.toThrow('passou de 0 s')
  })

  it('erro numa faixa falha a leitura inteira (sem lista parcial)', async () => {
    fakeUau([1, 150], { from: 100, status: 400 })
    await expect(new UauERPProvider(config, { rangeSize: 100 }).getSuppliers()).rejects.toThrow(/HTTP 400.*faixa 101–200.*Verifique/)
  })

  it('operações ainda não implementadas dão erro claro e ficam fora do "Tudo"', async () => {
    const p = new UauERPProvider(config)
    expect([...p.supports]).toEqual(['suppliers', 'materials', 'pushContract'])
    await expect(p.getWorks()).rejects.toThrow('ainda não implementado para a UAU')
  })
})

describe('UauERPProvider.getMaterials', () => {
  it('lê o cadastro inteiro numa chamada (descrição "%"), com situação e sem repetir código', async () => {
    const bodies: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/Autenticador/AutenticarUsuario')) return json(200, 'tok')
      expect(url).toContain('/InsumosGeral/ConsultarInsumosGeralPorDescricao')
      bodies.push(JSON.parse(String(init.body)))
      return json(200, [
        { Cod_ins: 'ip00001', Descr_ins: 'Aluguel de escritório', Unid_ins: 'VB', AtInat_ins: 0 },
        { Cod_ins: 'IM00012', Descr_ins: 'Cimento CP II-32', Unid_ins: 'kg', AtInat_ins: 1 },
        { Cod_ins: 'IM00012', Descr_ins: 'Cimento repetido', Unid_ins: 'kg', AtInat_ins: 0 },
        { Cod_ins: '', Descr_ins: 'sem código', Unid_ins: 'un', AtInat_ins: 0 },
      ])
    }))
    const materials = await new UauERPProvider(config).getMaterials()
    expect(bodies).toEqual([{ Descricao: '%' }])
    expect(materials).toEqual([
      { code: 'IP00001', description: 'Aluguel de escritório', unit: 'VB', active: true },
      { code: 'IM00012', description: 'Cimento CP II-32', unit: 'kg', active: false },
    ])
  })
})

describe('UauERPProvider: listas para a nova obra', () => {
  it('empresas e obras ativas, ordenadas, sem repetição e guardadas por alguns minutos', async () => {
    const routes: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/Autenticador/AutenticarUsuario')) return json(200, 'tok')
      routes.push(url.split('/api/v1.0/')[1]!)
      expect(JSON.parse(String(init.body))).toEqual({})
      if (url.endsWith('/Empresa/ObterEmpresasAtivas')) {
        return json(200, [{ Codigo_emp: 71, Desc_emp: 'SPE 71 ' }, { Codigo_emp: 1, Desc_emp: 'Unità' }, { Codigo_emp: null, Desc_emp: 'x' }])
      }
      return json(200, [
        { Cod_obr: 'p071c', Empresa_obr: 1, Descr_obr: 'Residencial P071', Status_obr: 0, TipoObra_obr: 1 },
        { Cod_obr: 'A100', Empresa_obr: 71, Descr_obr: 'Obra A', Status_obr: 0, TipoObra_obr: 4 },
        { Cod_obr: 'A001', Empresa_obr: 1, Descr_obr: null, Status_obr: 0, TipoObra_obr: 2 },
        { Cod_obr: 'P071C', Empresa_obr: 1, Descr_obr: 'Residencial P071', Status_obr: 0, TipoObra_obr: 1 },
      ])
    }))
    const p = new UauERPProvider(config)
    expect(await p.listCompanies()).toEqual([{ code: '1', name: 'Unità' }, { code: '71', name: 'SPE 71' }])
    expect(await p.listWorkOptions()).toEqual([
      { company: '1', code: 'A001', name: 'A001' },
      { company: '1', code: 'P071C', name: 'Residencial P071' },
      { company: '71', code: 'A100', name: 'Obra A' },
    ])
    await p.listWorkOptions()
    expect(routes).toEqual(['Empresa/ObterEmpresasAtivas', 'Obras/ObterObrasAtivas'])
  })

  it('erro da UAU na lista → mensagem clara e nada em cache', async () => {
    let fail = true
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/Autenticador/AutenticarUsuario')) return json(200, 'tok')
      return fail ? json(500, { Descricao: 'Falha interna' }) : json(200, [{ Codigo_emp: 1, Desc_emp: 'Unità' }])
    }))
    const p = new UauERPProvider(config)
    await expect(p.listCompanies()).rejects.toThrow('A UAU respondeu HTTP 500 ao listar empresas. Falha interna')
    fail = false
    expect(await p.listCompanies()).toHaveLength(1)
  })
})

describe('createUauProvider', () => {
  it('lista as variáveis ausentes sem mostrar valores', () => {
    expect(() => createUauProvider({ UAU_BASE_URL: ' "https://uau.example" ', UAU_LOGIN: 'segredo-login' })).toThrow(
      /faltam .*UAU_INTEGRATION_TOKEN, UAU_PASSWORD\.$/,
    )
    try {
      createUauProvider({ UAU_LOGIN: 'segredo-login' })
    } catch (err) {
      expect((err as Error).message).not.toContain('segredo')
    }
    expect(createUauProvider({ UAU_BASE_URL: 'x', UAU_INTEGRATION_TOKEN: 'y', UAU_LOGIN: 'z', UAU_PASSWORD: "'w'" })).toBeInstanceOf(UauERPProvider)
  })
})

describe('UauERPProvider.pushContract', () => {
  const payload = {
    contractRequestId: 'c1', company: '2', work: 'CTEST', supplierCode: '6528', contractTypeCode: 'CTD08',
    object: 'QC-001 · Topografia', startOn: '2027-01-04', endOn: '2027-06-30',
    items: [
      { code: 'IS00002', kind: 'service' as const, quantity: '10', unitPrice: '1300', links: [{ planningCode: 'IP00101', amount: '8000' }, { planningCode: 'IP00101', amount: '1000.005' }, { planningCode: 'IP00102', amount: '4000' }] },
    ],
  }

  /** UAU simulada: planejamento com 2 produtos/contratos; devolve o corpo enviado ao CriarContrato */
  function fakePlanning(inputs: Record<string, { Item: string; Servico: string }[]>, create: () => Response = () => json(200, [{ NumeroContrato: 77 }])) {
    const sent: { route: string; body: Record<string, unknown> }[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/Autenticador/AutenticarUsuario')) return json(200, 'tok')
      const route = url.split('/api/v1.0/')[1]!
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      sent.push({ route, body })
      if (route === 'Planejamento/ConsultarServicoPlanejamentoPorObra') {
        return json(200, [{ Prod_plt: 37, Contrato_plt: 1 }, { Prod_plt: 37, Contrato_plt: 1 }, { Prod_plt: 38, Contrato_plt: 1 }, { Prod_plt: -3, Contrato_plt: -3 }])
      }
      if (route === 'Planejamento/ConsultarSaldoSIPlanejada') {
        return json(200, Object.entries(inputs).flatMap(([ip, keys]) => keys
          .map((k) => ({ ...k, Insumo: ip, Produto: body.Produto, Contrato: body.Contrato }))
          .filter((_, i) => (body.Produto === 37) === (i === 0))))
      }
      if (route === 'ContratoMaterialServico/CriarContrato') return create()
      throw new Error(`rota inesperada ${route}`)
    }))
    return sent
  }

  it('liga cada IP ao serviço do planejamento (somando o mesmo IP, centavos para baixo) e devolve o número do UAU', async () => {
    const sent = fakePlanning({ IP00101: [{ Item: '01.01', Servico: 'CPL00101' }], IP00102: [{ Item: '01.02', Servico: 'CPL00102' }] })
    expect(await new UauERPProvider(config).pushContract(payload)).toEqual({ erpContractId: '77' })
    // Pares produto/contrato repetidos são lidos uma vez só; o Indireto (-3) nem é lido
    const reads = sent.filter((s) => s.route === 'Planejamento/ConsultarSaldoSIPlanejada')
    expect(reads.map((s) => s.body.Produto)).toEqual([37, 38])
    const body = sent.find((s) => s.route === 'ContratoMaterialServico/CriarContrato')!.body
    expect(body).toMatchObject({ Empresa: 2, Obra: 'CTEST', Contratado: 6528, Tipo: 'CTD08', Controle: 2, DtInicio: '2027-01-04' })
    expect(body).not.toHaveProperty('VinculoPL')
    expect((body.Itens as unknown[])[0]).toEqual({
      CodigoItem: 'IS00002', QtdeItem: 10, PrecoItem: 1300, TipoItem: 1,
      VinculoPL: [
        { Item: '01.01', CodigoProduto: 37, Contrato: 1, Servico: 'CPL00101', Insumo: 'IP00101', ValorVinculado: 9000 },
        { Item: '01.02', CodigoProduto: 37, Contrato: 1, Servico: 'CPL00102', Insumo: 'IP00102', ValorVinculado: 4000 },
      ],
    })
  })

  it('IS e IM vão como item de insumo (TipoItem 1): o "serviço" (0) do UAU é composição, e IS como 0 era recusado', async () => {
    const sent = fakePlanning({ IP00101: [{ Item: '01.01', Servico: 'CPL00101' }], IP00102: [{ Item: '01.02', Servico: 'CPL00102' }] })
    const im = { code: 'IM07922', kind: 'material' as const, quantity: '1', unitPrice: '100', links: [] }
    await new UauERPProvider(config).pushContract({ ...payload, items: [...payload.items, im] })
    const mixed = sent.find((s) => s.route === 'ContratoMaterialServico/CriarContrato')!.body
    expect(mixed.Controle).toBe(2)
    expect((mixed.Itens as { TipoItem: number }[]).map((i) => i.TipoItem)).toEqual([1, 1])
    sent.length = 0
    await new UauERPProvider(config).pushContract({ ...payload, items: [im] })
    expect(sent.find((s) => s.route === 'ContratoMaterialServico/CriarContrato')!.body.Controle).toBe(1)
  })

  it('múltiplos contratados: só o indicador vai, com o principal em Contratado', async () => {
    const sent = fakePlanning({ IP00101: [{ Item: '01.01', Servico: 'CPL00101' }], IP00102: [{ Item: '01.02', Servico: 'CPL00102' }] })
    await new UauERPProvider(config).pushContract({ ...payload, multipleSuppliers: true })
    await new UauERPProvider(config).pushContract(payload)
    const [multi, single] = sent.filter((s) => s.route === 'ContratoMaterialServico/CriarContrato').map((s) => s.body)
    expect(multi).toMatchObject({ Contratado: 6528, MultiplosContratados: true })
    expect(single).not.toHaveProperty('MultiplosContratados')
  })

  it('retenção técnica vai como desconto só dos itens com % (código 012, ou o configurado)', async () => {
    const sent = fakePlanning({ IP00101: [{ Item: '01.01', Servico: 'CPL00101' }], IP00102: [{ Item: '01.02', Servico: 'CPL00102' }] })
    const im = { code: 'IM07922', kind: 'material' as const, quantity: '1', unitPrice: '100', links: [] }
    const p = { ...payload, items: [{ ...payload.items[0]!, pctRetention: '0.050000' }, { ...im, pctRetention: '0.000000' }] }
    await new UauERPProvider(config).pushContract(p)
    await new UauERPProvider(config, { retentionDiscountCode: '099' }).pushContract(p)
    const [itens, other] = sent.filter((s) => s.route === 'ContratoMaterialServico/CriarContrato').map((s) => s.body.Itens as Record<string, unknown>[])
    expect(itens![0]!.Descontos).toEqual([{ CodigoDesconto: '012', Taxa: 0.05 }])
    expect(other![0]!.Descontos).toEqual([{ CodigoDesconto: '099', Taxa: 0.05 }])
    expect(itens![1]).not.toHaveProperty('Descontos')
  })

  it('adiantamento vai no campo de adiantamento do próprio contrato (permite parcial + limite em R$), sem pedido de compra', async () => {
    const sent = fakePlanning({ IP00101: [{ Item: '01.01', Servico: 'CPL00101' }], IP00102: [{ Item: '01.02', Servico: 'CPL00102' }] })
    await new UauERPProvider(config).pushContract({ ...payload, advanceAmount: '4000.50' })
    expect(sent.find((s) => s.route === 'ContratoMaterialServico/CriarContrato')!.body).toMatchObject({ AdiantamentoParcial: true, LimiteAdiantamentoValor: 4000.5 })
    expect(sent.some((s) => s.route.startsWith('PedidoCompra/'))).toBe(false)
    sent.length = 0
    await new UauERPProvider(config).pushContract(payload)
    const body = sent.find((s) => s.route === 'ContratoMaterialServico/CriarContrato')!.body
    expect(body).not.toHaveProperty('AdiantamentoParcial')
    expect(body).not.toHaveProperty('LimiteAdiantamentoValor')
  })

  it('IP fora do planejamento ou em dois serviços barra o envio antes de gravar', async () => {
    const sent = fakePlanning({ IP00101: [{ Item: '01.01', Servico: 'CPL00101' }, { Item: '02.01', Servico: 'CPL00201' }] })
    const err = (await new UauERPProvider(config).pushContract(payload).catch((e: Error) => e)) as Error
    expect(err.message).toContain('IP fora do planejamento da obra CTEST no UAU (o planejamento Indireto não aceita vínculo pela API): IP00102')
    expect(err.message).toContain('IP00101 (01.01 CPL00101 / 02.01 CPL00201)')
    expect(sent.some((s) => s.route === 'ContratoMaterialServico/CriarContrato')).toBe(false)
  })

  it('item recusado pelo UAU ("não existe ou encontra-se inativo") vem explicado, com a descrição', async () => {
    fakePlanning({ IP00101: [{ Item: '01.01', Servico: 'CPL00101' }], IP00102: [{ Item: '01.02', Servico: 'CPL00102' }] },
      () => json(400, [{ Mensagem: 'O serviço com código IS00002 não existe ou encontra-se inativo.' }]))
    const err = (await new UauERPProvider(config).pushContract({ ...payload, items: [{ ...payload.items[0]!, description: 'Topografia' }] }).catch((e: Error) => e)) as Error
    const [first, more] = err.message.split('\n\n')
    expect(first).toBe('O UAU recusou o contrato (HTTP 400). O serviço com código IS00002 não existe ou encontra-se inativo.')
    expect(more).toContain('Itens recusados: IS00002 (Topografia).')
    expect(more).toContain('não no orçamento da obra')
    expect(more).toContain('Nada foi criado no UAU')
  })

  it('recusa do UAU volta com a mensagem dele', async () => {
    fakePlanning({ IP00101: [{ Item: '01.01', Servico: 'CPL00101' }], IP00102: [{ Item: '01.02', Servico: 'CPL00102' }] },
      () => json(400, [{ Detalhe: 'Contratado', Mensagem: 'O fornecedor informado está inativo.', Descricao: 'Erro' }]))
    await expect(new UauERPProvider(config).pushContract(payload)).rejects.toThrow('O UAU recusou o contrato (HTTP 400). O fornecedor informado está inativo.')
  })
})

describe('UauERPProvider: anexos, contratos, estrutura e medição', () => {
  /** UAU simulada por rota; guarda o corpo de cada chamada */
  function fakeRoutes(answers: Record<string, (body: Record<string, unknown>) => unknown>) {
    const sent: { route: string; body: Record<string, unknown> }[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/Autenticador/AutenticarUsuario')) return json(200, 'tok')
      const route = url.split('/api/v1.0/')[1]!
      const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>
      sent.push({ route, body })
      const answer = answers[route]
      if (!answer) throw new Error(`rota inesperada ${route}`)
      const r = answer(body)
      return r instanceof Response ? r : json(200, r)
    }))
    return sent
  }

  it('estrutura: item, estrutura e linhas na ordem; item já cadastrado e linha que já entrou seguem; para quando pedem', async () => {
    const sent = fakeRoutes({
      'Estrutura/InserirItemDeEstrutura': (b) => (b.codigoItem === 'P2' ? json(400, { Mensagem: 'Item de estrutura já existe' }) : 'ok'),
      'Estrutura/InserirEstrutura': () => ({ codigoEstrutura: 12 }),
      'Estrutura/InserirItemNaEstrutura': (b) => (b.sequencia === '01.02' ? json(400, { Mensagem: 'Sequência já cadastrada na estrutura' }) : 'ok'),
    })
    const done: string[] = []
    const e = (sequence: string, kind: 'level' | 'item', itemCode: string, was = false) => ({ sequence, kind, itemCode, itemDescription: itemCode, sent: was })
    const push = (erpCode: number | null, stopAt = '') => new UauERPProvider(config).pushStructure(
      { description: 'Torre A', erpCode, entries: [e('01.03', 'item', 'P3'), e('01.02', 'item', 'P2'), e('01', 'level', 'TA'), e('01.01', 'item', 'P1', true)] },
      { onCreated: async (c) => { done.push(`nº ${c}`) }, onEntry: async (s) => { done.push(s); return s !== stopAt } },
    )
    await push(null, '01.02')
    expect(done).toEqual(['nº 12', '01', '01.02'])
    expect(sent.filter((s) => s.route === 'Estrutura/InserirItemNaEstrutura').map((s) => s.body)).toEqual([
      { codigoEstrutura: 12, tipoEstrutura: 0, sequencia: '01', codigoItem: 'TA' },
      { codigoEstrutura: 12, tipoEstrutura: 1, sequencia: '01.02', codigoItem: 'P2' },
    ])
    fakeRoutes({ 'Estrutura/InserirItemDeEstrutura': () => 'ok', 'Estrutura/InserirItemNaEstrutura': () => json(400, { Mensagem: 'Item não cadastrado' }) })
    await expect(push(12)).rejects.toThrow(/recusou a linha 01 /)
  })

  it('anexos: vão para a pasta de contratos da obra, com a chave "Contrato <nº>", sem repetir o que já está no contrato', async () => {
    const sent = fakeRoutes({
      'Anexo/ListaArquivoPorChave': () => ({ Chave: 'Contrato 28', Arquivos: [{ CaminhoCompleto: '\\\\srv\\#Arquivos\\x\\Proposta.pdf', Origem: 1 }] }),
      'Anexo/ListarDiretorios': () => [{ Nome: '68-PLUGIN - OBRAS' }, { Nome: '68-PLUGIN' }, { Nome: '7-ORÇAMENTOS' }, { Nome: '1-UNITA' }],
      'Anexo/AnexarArquivosBase64Request': () => '',
    })
    const read = vi.fn(async () => new TextEncoder().encode('oi'))
    await new UauERPProvider(config).pushAttachments({
      company: '68', work: 'P068C', erpContractId: '28', title: 'Instalações: elétrica/hidráulica',
      files: [{ fileName: 'proposta.PDF', read }, { fileName: 'Minuta final.v2.docx', read }],
    })
    expect(sent.filter((s) => s.route === 'Anexo/ListaArquivoPorChave')[0]!.body).toEqual({ Chave: 'Contrato', Valores: ['68', '28'] })
    const uploads = sent.filter((s) => s.route === 'Anexo/AnexarArquivosBase64Request')
    expect(uploads).toHaveLength(1)
    expect(read).toHaveBeenCalledTimes(1)
    expect(uploads[0]!.body).toMatchObject({ empresa: 68, usuario: config.login })
    expect((uploads[0]!.body.lista_arquivos as unknown[])[0]).toEqual({
      ConteudoArquivo: 'b2k=', NomeArquivo: 'Minuta final.v2', Extension: 'docx', Identificador: 'Contrato 28', Origem: 1,
      CaminhoArquivo: '68-PLUGIN\\2-CONSTRUCAO\\2-SUPRIMENTOS\\8-CONTRATOS\\28 - Instalações elétrica hidráulica',
    })
  })

  it('anexos: nome repetido no envio ganha número, e o reenvio manda só o que falta', async () => {
    const long = 'x'.repeat(90)
    let there: string[] = []
    const sent = fakeRoutes({
      'Anexo/ListaArquivoPorChave': () => ({ Arquivos: there.map((n) => ({ CaminhoCompleto: `\\\\srv\\${n}` })) }),
      'Anexo/ListarDiretorios': () => [{ Nome: '1-UNITA' }],
      'Anexo/AnexarArquivosBase64Request': () => '',
    })
    const names = () => sent.filter((s) => s.route === 'Anexo/AnexarArquivosBase64Request').map((s) => (s.body.lista_arquivos as { NomeArquivo: string }[])[0]!.NomeArquivo)
    const files = ['Proposta.pdf', 'proposta.PDF', `${long}1.pdf`, `${long}2.pdf`].map((fileName) => ({ fileName, read: async () => new Uint8Array() }))
    const p = { company: '2', work: 'CTEST', erpContractId: '28', title: 'Teste', files }
    await new UauERPProvider(config).pushAttachments(p)
    expect(names()).toEqual(['Proposta', 'proposta (2)', 'x'.repeat(80), `${'x'.repeat(80)} (2)`])
    sent.length = 0
    there = ['Proposta.pdf', `${'x'.repeat(80)}.pdf`]
    await new UauERPProvider(config).pushAttachments(p)
    expect(names()).toEqual(['proposta (2)', `${'x'.repeat(80)} (2)`])
  })

  it('anexos: empresa sem pasta própria vai para a pasta do QC em Suprimentos; nada a enviar não lista pastas', async () => {
    const sent = fakeRoutes({
      'Anexo/ListaArquivoPorChave': () => null,
      'Anexo/ListarDiretorios': () => [{ Nome: '1-UNITA' }, { Nome: '20-OUTRA' }],
      'Anexo/AnexarArquivosBase64Request': () => '',
    })
    const p = { company: '2', work: 'CTEST', erpContractId: '28', title: 'Teste', files: [{ fileName: 'a.pdf', read: async () => new Uint8Array() }] }
    await new UauERPProvider(config).pushAttachments(p)
    const body = sent.find((s) => s.route === 'Anexo/AnexarArquivosBase64Request')!.body
    expect((body.lista_arquivos as { CaminhoArquivo: string }[])[0]!.CaminhoArquivo).toBe('1-UNITA\\UNITA\\3-Suprimentos\\QC Unita\\2-CTEST\\28 - Teste')
    sent.length = 0
    await new UauERPProvider(config).pushAttachments({ ...p, files: [] })
    expect(sent.map((s) => s.route)).toEqual(['Anexo/ListaArquivoPorChave'])
  })

  it('contratos da obra: só os com serviço (IS), só os itens IS; medido no UAU somado por item do contrato', async () => {
    const sent = fakeRoutes({
      'ContratoMaterialServico/ConsultarSaldoReajustadoPorItemContrato': () => [
        { Contrato: 5, Objeto: 'TOPOGRAFIA', CodContratado: 77, Contratado: 'MENSURAR', Itens: [{ Item: 1, Codigo: 'IS00002', Descricao: 'Topografia', Unid: 'dia', Qtde: 3.5, Preco_Unit: 1000 }, { Item: 2, Codigo: 'IM00010', Descricao: 'Estaca', Unid: 'un', Qtde: 1, Preco_Unit: 5 }] },
        { Contrato: 14, Objeto: 'CESTA BÁSICA', CodContratado: 8, Contratado: 'NUTRIFAZ', Itens: [{ Item: 1, Codigo: 'IM04899', Descricao: 'Cesta', Unid: 'un', Qtde: 7, Preco_Unit: 235.85 }] },
      ],
      'Medicao/ConsultarItensMedicaoPorContrato': () => [{ ItensCont_Item: 1, Qtde_Item: 0.5 }, { ItensCont_Item: 1, Qtde_Item: 0.25 }, { ItensCont_Item: 2, Qtde_Item: 1 }],
    })
    const uau = new UauERPProvider(config)
    expect(await uau.listServiceContracts({ company: '35', work: 'U002C' })).toEqual([
      { number: 5, object: 'TOPOGRAFIA', supplierCode: '77', supplierName: 'MENSURAR', items: [{ item: 1, code: 'IS00002', description: 'Topografia', unit: 'dia', quantity: '3.5000', unitPrice: '1000.0000' }] },
    ])
    expect(sent[0]!.body).toEqual({ empresa: 35, obra: 'U002C', contratos: [], situacoes: [] })
    expect([...(await uau.measuredQuantities({ company: '35', contract: 5 }))]).toEqual([[1, '0.7500'], [2, '1.0000']])
  })

  it('estrutura: sem o Id da Consulta Geral não chama o UAU; com ele, agrupa por contrato e ordena pela sequência', async () => {
    const sent = fakeRoutes({
      'RotinasGerais/ExecutarConsultaGeral': () => [
        // Estrutura = 0: o UAU não guarda o número da estrutura no contrato (EstruturaContrato)
        { CONTRATO: 5, Estrutura: 0, Sequencia: '01.02', Tipo: 1, CodItem: 'P2', Descricao: '2º pav' },
        { contrato: 5, estrutura: 0, sequencia: '01', tipo: 0, coditem: 'TA', descricao: 'Torre A' },
        { Contrato: 9, Estrutura: 0, Sequencia: '01', Tipo: 1, CodItem: 'U', Descricao: '' },
      ],
    })
    expect((await new UauERPProvider(config).listContractStructures({ company: '2', work: 'CTEST' })).size).toBe(0)
    expect(sent).toEqual([])
    const all = await new UauERPProvider(config, { structureQueryId: '45' }).listContractStructures({ company: '2', work: 'CTEST' })
    expect(all.get(5)).toEqual({ entries: [
      { sequence: '01', kind: 'level', itemCode: 'TA', itemDescription: 'Torre A' },
      { sequence: '01.02', kind: 'item', itemCode: 'P2', itemDescription: '2º pav' },
    ] })
    expect(all.get(9)!.entries[0]).toMatchObject({ kind: 'item', itemDescription: 'U' })
    expect(sent[0]!.body).toEqual({ Id: 45, Personalizado: 1, Parameters: ['Empresa', '2'] })
  })

  it('acordos corporativos: junta os insumos por acordo, lê vigência e obras excluídas e guarda a leitura', async () => {
    const row = { Acordo: 35, Fornecedor: 1857, Objeto: 'CONCRETO', Inicio: '2026-03-18T00:00:00', Termino: '2027-06-30T00:00:00', AtInat: 0, Confirmado: 1, ControlaEstoque: 0, AcompanhaEntrega: 1, DiasPagamento: 28, Insumo: 'IM00100', Unidade: 'm³ ', Preco: 0.055, ObrasExcluidas: 'P077C,P078C' }
    const sent = fakeRoutes({ 'RotinasGerais/ExecutarConsultaGeral': () => [row, { ...row, Insumo: 'IM00101', Preco: 410 }, { ...row, Acordo: 4, Confirmado: 0, ObrasExcluidas: null }] })
    const uau = new UauERPProvider(config, { agreementQueryId: '29' })
    const [a, b] = await uau.listAgreements('77')
    expect(a).toEqual({
      number: 35, object: 'CONCRETO', supplierCode: '1857', startsOn: '2026-03-18', endsOn: '2027-06-30', active: true, controlStock: false, trackDelivery: true, paymentDays: 28,
      excludedWorks: ['P077C', 'P078C'], items: [{ code: 'IM00100', unit: 'm³', unitPrice: '0.055' }, { code: 'IM00101', unit: 'm³', unitPrice: '410' }],
    })
    expect(b).toMatchObject({ number: 4, active: false, excludedWorks: [] })
    await uau.listAgreements('77')
    expect(sent.map((s) => s.body)).toEqual([{ Id: 29, Personalizado: 1, Parameters: ['Empresa', '77'] }])
    await expect(uau.listAgreements('')).rejects.toThrow(/código da empresa/)
  })

  it('medição: acompanhamento de cada item (código lido de volta no UAU) e a medição em aberto com eles', async () => {
    const sent = fakeRoutes({
      'AcompanhamentosServicos/AcompanharServicoContrato': () => 'Acompanhamento gravado',
      'AcompanhamentosServicos/ConsultarAcompanhamentoContratoServicoPorContratoEServico': () => [
        { Cod_aec: 3, Item_aec: 1, CodMed_aec: 2 }, { Cod_aec: 7, Item_aec: 1, CodMed_aec: 0 }, { Cod_aec: 8, Item_aec: 2, CodMed_aec: 0 },
      ],
      'Medicao/ManterMedicao': () => [{ NumeroMedicao: 4 }],
    })
    const tracked: string[] = []
    const r = await new UauERPProvider(config).pushMeasurement(
      {
        company: '2', work: 'CTEST', erpContractId: '77', supplierCode: '6528', periodStart: '2026-12-01', periodEnd: '2026-12-10', planningMonth: '2027-01', notes: null,
        lines: [{ item: 1, code: 'IS00002', quantity: '2.5', sequence: '01.01', structureItem: 'P1', trackingCode: null }, { item: 1, code: 'IS00002', quantity: '1', sequence: '01.02', structureItem: 'P2', trackingCode: 9 }],
      },
      async (i, c) => { tracked.push(`${i}:${c}`) },
    )
    expect(r).toEqual({ erpNumber: 4 })
    expect(tracked).toEqual(['0:7'])
    expect(sent.find((s) => s.route === 'AcompanhamentosServicos/AcompanharServicoContrato')!.body).toMatchObject({
      empresa: 2, contrato_servico: 77, item_contrato: 1, servico: 'IS00002', data_inicio: '01/12/2026', data_fim: '10/12/2026', mes_pl: '01/2027', quantidade: 2.5, cod_estrutura: 'P1', sequencia: '01.01',
    })
    // Item = número do item do contrato no UAU, repetido quando o mesmo serviço vem em dois pavimentos
    expect(sent.find((s) => s.route === 'Medicao/ManterMedicao')!.body).toMatchObject({ Empresa: 2, NumeroContrato: 77, CodigoFornecedor: 6528, Status: 0, Itens: [{ Item: 1, CodigoAcompanhamento: 7 }, { Item: 1, CodigoAcompanhamento: 9 }] })
  })

  it('medição: contrato não aprovado no UAU explica que é preciso aprovar lá; erro 500 mostra a causa (Mensagem)', async () => {
    const payload = {
      company: '2', work: 'CTEST', erpContractId: '28', supplierCode: '5030', periodStart: '2026-12-01', periodEnd: '2026-12-15', planningMonth: '2026-12', notes: null,
      lines: [{ item: 1, code: 'IS00002', quantity: '0.3', sequence: '01.01', structureItem: 'P1', trackingCode: null }],
    }
    fakeRoutes({
      'AcompanhamentosServicos/AcompanharServicoContrato': () =>
        json(400, { Detalhe: '', Mensagem: '', Descricao: "Não é possível inserir o registro, pois o contrato não está com o Status de ''Aprovado''." }),
    })
    await expect(new UauERPProvider(config).pushMeasurement(payload, async () => {})).rejects.toThrow(/não está com o Status de ''Aprovado''\.[^]*Aprove o contrato no UAU e envie a medição de novo/)
    fakeRoutes({
      'AcompanhamentosServicos/AcompanharServicoContrato': () =>
        json(500, { Detalhe: 'Erro interno do servidor.', Mensagem: "A conversão da cadeia de caracteres '12/15/2026' no tipo 'Date' não é válida.", Descricao: 'Ocorreu um erro ao processar sua requisição.' }),
    })
    await expect(new UauERPProvider(config).pushMeasurement(payload, async () => {})).rejects.toThrow(/conversão da cadeia de caracteres/)
  })
})

describe('UauClient: erro 500 passageiro do UAU', () => {
  const failing = (times: number) => {
    let calls = 0
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/Autenticador/AutenticarUsuario')) return json(200, 'tok')
      return ++calls <= times ? json(500, { Mensagem: 'Ocorreu um erro interno' }) : json(200, [])
    }))
    return () => calls
  }
  it('repete a consulta', async () => {
    const calls = failing(1)
    expect((await new UauClient(config).call('AcompanharEntrega/ConsultarProcessos', {})).status).toBe(200)
    expect(calls()).toBe(2)
  })
  it('desiste depois de duas repetições', async () => {
    const calls = failing(9)
    expect((await new UauClient(config).call('AcompanharEntrega/ConsultarProcessos', {})).status).toBe(500)
    expect(calls()).toBe(3)
  })
  it('nunca repete uma gravação: o UAU pode ter gravado antes do erro', async () => {
    const calls = failing(1)
    expect((await new UauClient(config).call('ProcessoPagamento/GerarProcesso', {})).status).toBe(500)
    expect(calls()).toBe(1)
  })
})

describe('UauERPProvider.readPaymentOrders', () => {
  const proc = (NumeroProcesso: number, OrdemCompra: number, Valor: number, Status: number, nota = '') => ({
    NumeroProcesso, OrdemCompra, Data: '2026-11-18T00:00:00', Parcelas: [{ Valor, Status, DataVencimento: '2027-02-10T00:00:00', NumeroDocumentofiscal: nota }],
  })
  const all = [proc(1678, 958, 319.8, 2, '208'), proc(1764, 958, 60.94, 0), proc(1700, 959, 10, 0)]
  const stub = () => {
    const sent: { route: string; body: Record<string, unknown> }[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/Autenticador/AutenticarUsuario')) return json(200, 'tok')
      const route = url.split('/api/v1.0/')[1]!
      const body = JSON.parse(String(init.body)) as { Processos?: { NumeroProcesso: number }[] }
      sent.push({ route, body: body as Record<string, unknown> })
      if (route === 'AcompanharEntrega/ConsultarProcessos') {
        return json(200, [
          { Processo: 1764, OrdemDeCompra: 958, Itens: [{ Insumo: 'IS01468', Quantidade: 60.94, Total: 60.94 }] },
          { Processo: 1700, OrdemDeCompra: 959, Itens: [{ Insumo: 'IS01468', Quantidade: 10, Total: 10 }] },
        ])
      }
      if (route === 'ProcessoPagamento/ConsultarProcessos') return json(200, body.Processos ? all.filter((p) => body.Processos!.some((x) => x.NumeroProcesso === p.NumeroProcesso)) : all)
      throw new Error(`rota inesperada ${route}`)
    }))
    return sent
  }

  it('o saldo é da OC inteira: na entrega parcial o que falta fica em outro processo', async () => {
    const sent = stub()
    const [o] = await new UauERPProvider(config).readPaymentOrders({ company: '71', work: 'P071C' }, [1678], true)
    expect(o).toMatchObject({ erpNumber: 1678, orderNumber: 958, pending: [{ code: 'IS01468', quantity: '60.9400', amount: '60.9400' }] })
    expect(o!.processes.map((p) => [p.number, p.pending, p.installments[0]!.status, p.installments[0]!.invoice])).toEqual([[1678, false, 'paid', '208'], [1764, true, 'open', null]])
    expect(sent.at(-1)!.body).toMatchObject({ EmpresaObraPeriodo: { PeriodoInicial: '2026-11-18T00:00:00', PeriodoFinal: '2026-11-18T23:59:59' } })
  })

  it('na lista não lê os demais processos; processo que não existe mais fica de fora', async () => {
    const sent = stub()
    const orders = await new UauERPProvider(config).readPaymentOrders({ company: '71', work: 'P071C' }, [1678, 9999], false)
    expect(orders.map((o) => o.erpNumber)).toEqual([1678])
    expect(orders[0]!.processes).toEqual([])
    expect(sent).toHaveLength(2)
  })
})

describe('UauERPProvider.pushPayment', () => {
  const payload = {
    company: '2', work: 'CTEST', supplierCode: '5030', processType: 1, itemType: 0, controlStock: true, trackDelivery: true, deliveryOn: '2027-01-20', notes: 'GP-001',
    items: [{ code: 'IM00012', description: 'Cimento CP II-32 - (NBR 11578)', unit: 'kg', quantity: '3', amount: '100.00', planningCode: 'IP00101' }],
    installments: [{ dueOn: '2027-01-10', amount: '100.00', invoice: { number: '123', series: '1', kind: 'NF', scope: 0, electronic: true, key: null }, barcode: null }],
    files: [{ fileName: 'NF 123.pdf', read: async () => new TextEncoder().encode('pdf') }],
  }

  function fakeUauPayment(opts: { cap?: string | null; ips?: string[]; control?: string } = {}) {
    const sent: { route: string; body: Record<string, unknown> }[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/Autenticador/AutenticarUsuario')) return json(200, 'tok')
      const route = url.split('/api/v1.0/')[1]!
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      sent.push({ route, body })
      if (route === 'Planejamento/ConsultarServicoPlanejamentoPorObra') return json(200, [{ Prod_plt: 37, Contrato_plt: 1 }])
      if (route === 'Planejamento/ConsultarSaldoSIPlanejada') {
        // Planejamento financeiro por mês: um registro por mês planejado (o UAU recusa o vínculo em mês sem planejamento)
        return json(200, (opts.ips ?? ['IP00101']).flatMap((ip) => [['11/2027', 50], ['12/2027', 5000]].map(([MesPl, TotalDisponivelMes]) => ({ Item: '01.01', Servico: 'CPL00101', Insumo: ip, Produto: 37, Contrato: 1, MesPl, TipoControle: opts.control, TotalDisponivelMes }))))
      }
      if (route === 'InsumosGeral/ConsultarInsumosGeralPorDescricao') {
        return json(200, [{ Cod_ins: 'IM00125', Cap_ins: 'X' }, { Cod_ins: 'IM00012', Cap_ins: opts.cap === undefined ? 'DES0001' : opts.cap }])
      }
      if (route === 'ProcessoPagamento/GerarProcesso') return json(200, { NumeroProcesso: 4321, MensagemAnexo: 'ok' })
      throw new Error(`rota inesperada ${route}`)
    }))
    return sent
  }

  it('manda o processo com CAP do cadastro, vínculo ao serviço do planejamento, nota e anexo', async () => {
    const sent = fakeUauPayment()
    expect(await new UauERPProvider(config).pushPayment(payload)).toEqual({ erpNumber: 4321 })
    expect(sent.find((s) => s.route === 'InsumosGeral/ConsultarInsumosGeralPorDescricao')!.body).toEqual({ Descricao: 'Cimento CP II-32 - (%' })
    const body = sent.find((s) => s.route === 'ProcessoPagamento/GerarProcesso')!.body
    expect(body).toMatchObject({
      Empresa: 2, Obra: 'CTEST', CodigoFornecedor: 5030, TipoProcesso: 1, TipoItem: 0, ControlarEstoque: 1, AcompanhaEntrega: 1, DataPrevisaoEntrega: '2027-01-20T00:00:00',
      Parcelas: [{ Datavencimento: '2027-01-10T00:00:00', Valor: 100, ObservacaoPagamento: 'GP-001', DocumentoFiscal: { NumeroNota: 123, SerieNota: '1', EspecieNota: 'NF', TipoNota: 0, NFEletronica: 1 } }],
      Anexos: [{ Arquivo: 'cGRm', Nome: 'NF 123', Extensao: 'pdf' }],
    })
    const item = (body.Itens as Record<string, unknown>[])[0]!
    expect(item).toMatchObject({ Item: 'IM00012', Quantidade: 3, Preco: 33.3333, Cap: 'DES0001', Unidade: 'kg' })
    expect((item.VinculoPL as Record<string, unknown>[])[0]).toMatchObject({ Item: '01.01', CodigoProduto: 37, Contrato: 1, Servico: 'CPL00101', Insumo: 'IP00101', MesPlanejamento: '2027-12-01T00:00:00', Quantidade: 3, Preco: 33.3333 })
  })

  it('IP controlado por verba (TipoControle 2): vínculo com quantidade 1 e o valor do item; o item mantém a quantidade', async () => {
    const sent = fakeUauPayment({ control: '2' })
    await new UauERPProvider(config).pushPayment({ ...payload, items: [{ ...payload.items[0]!, quantity: '8.5642', amount: '8.56' }] })
    const item = (sent.find((s) => s.route === 'ProcessoPagamento/GerarProcesso')!.body.Itens as Record<string, unknown>[])[0]!
    expect(item).toMatchObject({ Quantidade: 8.5642, Preco: 0.9995, VinculoPL: [{ Insumo: 'IP00101', Quantidade: 1, Preco: 8.56 }] })
  })

  it('recusa do UAU aparece inteira, sem caracteres de controle', async () => {
    const long = `Não existe planejamento disponível: DADOS: » Configuração da obra [P077C]:\u0001 Tipo de planejamento financeiro: Mês » ${'x'.repeat(300)} FIM`
    fakeUauPayment()
    const base = vi.mocked(fetch).getMockImplementation()!
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => (String(url).endsWith('GerarProcesso') ? new Response(JSON.stringify(long), { status: 400 }) : base(url, init))))
    const err = await new UauERPProvider(config).pushPayment(payload).catch((e: Error) => e.message)
    expect(err).toMatch(/\[P077C\]: Tipo de planejamento.* FIM$/)
  })

  it('manda a previsão de entrega mesmo sem acompanhar entrega (o UAU recusa sem ela)', async () => {
    const sent = fakeUauPayment()
    await new UauERPProvider(config).pushPayment({ ...payload, trackDelivery: false })
    expect(sent.find((s) => s.route === 'ProcessoPagamento/GerarProcesso')!.body).toMatchObject({ AcompanhaEntrega: 0, DataPrevisaoEntrega: '2027-01-20T00:00:00' })
  })

  it('IP fora do planejamento ou insumo sem CAP barram antes de gravar', async () => {
    let sent = fakeUauPayment({ ips: ['IP00999'] })
    await expect(new UauERPProvider(config).pushPayment(payload)).rejects.toThrow(/IP00101 não está no planejamento.*Nada foi enviado/)
    expect(sent.some((s) => s.route === 'ProcessoPagamento/GerarProcesso')).toBe(false)
    sent = fakeUauPayment({ cap: null })
    await expect(new UauERPProvider(config).pushPayment(payload)).rejects.toThrow(/CAP do insumo IM00012/)
    expect(sent.some((s) => s.route === 'ProcessoPagamento/GerarProcesso')).toBe(false)
  })
})
