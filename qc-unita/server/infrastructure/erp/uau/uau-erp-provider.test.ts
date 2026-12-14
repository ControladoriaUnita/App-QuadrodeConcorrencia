import { afterEach, describe, expect, it, vi } from 'vitest'
import { createUauProvider } from '..'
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
    expect(body).toMatchObject({ Empresa: 2, Obra: 'CTEST', Contratado: 6528, Tipo: 'CTD08', Controle: 0, DtInicio: '2027-01-04' })
    expect(body).not.toHaveProperty('VinculoPL')
    expect((body.Itens as unknown[])[0]).toEqual({
      CodigoItem: 'IS00002', QtdeItem: 10, PrecoItem: 1300, TipoItem: 0,
      VinculoPL: [
        { Item: '01.01', CodigoProduto: 37, Contrato: 1, Servico: 'CPL00101', Insumo: 'IP00101', ValorVinculado: 9000 },
        { Item: '01.02', CodigoProduto: 37, Contrato: 1, Servico: 'CPL00102', Insumo: 'IP00102', ValorVinculado: 4000 },
      ],
    })
  })

  it('IP fora do planejamento ou em dois serviços barra o envio antes de gravar', async () => {
    const sent = fakePlanning({ IP00101: [{ Item: '01.01', Servico: 'CPL00101' }, { Item: '02.01', Servico: 'CPL00201' }] })
    const err = (await new UauERPProvider(config).pushContract(payload).catch((e: Error) => e)) as Error
    expect(err.message).toContain('IP fora do planejamento da obra CTEST no UAU (o planejamento Indireto não aceita vínculo pela API): IP00102')
    expect(err.message).toContain('IP00101 (01.01 CPL00101 / 02.01 CPL00201)')
    expect(sent.some((s) => s.route === 'ContratoMaterialServico/CriarContrato')).toBe(false)
  })

  it('recusa do UAU volta com a mensagem dele', async () => {
    fakePlanning({ IP00101: [{ Item: '01.01', Servico: 'CPL00101' }], IP00102: [{ Item: '01.02', Servico: 'CPL00102' }] },
      () => json(400, [{ Detalhe: 'Contratado', Mensagem: 'O fornecedor informado está inativo.', Descricao: 'Erro' }]))
    await expect(new UauERPProvider(config).pushContract(payload)).rejects.toThrow('O UAU recusou o contrato (HTTP 400). O fornecedor informado está inativo.')
  })
})
