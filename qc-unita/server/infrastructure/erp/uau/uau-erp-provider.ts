/**
 * ERPProvider da UAU. Implementa a leitura de fornecedores e do cadastro de insumos (sincronização),
 * as listas de empresas e obras ativas (seletor de "Nova obra"), os insumos do orçamento de uma
 * obra e a criação do contrato da solicitação concluída (CriarContrato, com o vínculo de cada IP ao
 * serviço do planejamento); o resto lança ErpNotConfiguredError e fica fora da sincronização "Tudo".
 */
import { Decimal } from '../../../../shared/domain/decimal'
import { AppError } from '../../../application/context'
import {
  byCompanyAndCode,
  ErpNotConfiguredError,
  type ErpContractPayload,
  type ERPProvider,
  type ErpCompany,
  type ErpMaterial,
  type ErpOperation,
  type ErpSupplier,
  type ErpWorkMaterial,
  type ErpWorkOption,
} from '../erp-provider'
import { extractRows, uauError, UauClient, type UauConfig } from './uau-client'
import { selectUauSuppliers } from './uau-suppliers'

export interface UauProviderOptions {
  /**
   * Códigos de pessoa por chamada (cod_pes). 500 ≈ 0,7 s na UAU; faixas de 1.000–2.000
   * (respostas de 2–4 MB) às vezes levam 15–45 s, então faixas menores saem bem mais rápidas.
   */
  rangeSize?: number
  /** Para depois de tantos códigos seguidos sem ninguém (fim do cadastro; tolera buracos menores). */
  stopAfterEmptyCodes?: number
  /** Teto de segurança de cod_pes lidos, caso a parada por faixas vazias falhe. */
  maxCode?: number
  /** Tempo total da leitura; acima disso falha com mensagem clara antes do limite da Vercel (60 s). */
  deadlineMs?: number
}

const PEOPLE_ROUTE = 'Pessoas/ConsultarPessoasPorCondicao'
const COMPANIES_ROUTE = 'Empresa/ObterEmpresasAtivas'
const WORKS_ROUTE = 'Obras/ObterObrasAtivas'
const WORK_MATERIALS_ROUTE = 'Orcamento/ConsultarInsumosPorChave'
const MATERIALS_ROUTE = 'InsumosGeral/ConsultarInsumosGeralPorDescricao'
const PLANNING_SERVICES_ROUTE = 'Planejamento/ConsultarServicoPlanejamentoPorObra'
/** Com só Empresa/Obra/Produto/Contrato devolve todos os IPs do planejamento, com Item e Serviço */
const PLANNING_INPUTS_ROUTE = 'Planejamento/ConsultarSaldoSIPlanejada'
const CREATE_CONTRACT_ROUTE = 'ContratoMaterialServico/CriarContrato'
/** As listas mudam pouco: guardadas por alguns minutos na instância */
const LIST_TTL_MS = 5 * 60 * 1000

export class UauERPProvider implements ERPProvider {
  readonly name = 'uau' as const
  readonly supports: ReadonlySet<ErpOperation> = new Set<ErpOperation>(['suppliers', 'materials', 'pushContract'])
  private readonly client: UauClient
  private readonly rangeSize: number
  private readonly maxCode: number
  private readonly stopAfterEmptyCodes: number
  private readonly deadlineMs: number
  private readonly lists = new Map<string, { at: number; value: Promise<unknown> }>()

  constructor(config: UauConfig, opts: UauProviderOptions = {}) {
    this.client = new UauClient(config)
    this.rangeSize = opts.rangeSize ?? 500
    this.maxCode = opts.maxCode ?? 200_000
    this.stopAfterEmptyCodes = opts.stopAfterEmptyCodes ?? 4000
    this.deadlineMs = opts.deadlineMs ?? 45_000
  }

  /**
   * Lê o cadastro de pessoas em faixas de cod_pes, uma chamada por vez (para não
   * sobrecarregar a UAU), até `stopAfterEmptyCodes` códigos seguidos sem ninguém ou passar do teto.
   * Qualquer falha interrompe tudo: lista parcial não pode chegar à gravação (inativaria fornecedores).
   */
  async getSuppliers(): Promise<ErpSupplier[]> {
    const rows: Record<string, unknown>[] = []
    const deadline = Date.now() + this.deadlineMs
    let emptyCodes = 0
    for (let from = 0; from < this.maxCode && emptyCodes < this.stopAfterEmptyCodes; from += this.rangeSize) {
      const left = deadline - Date.now()
      if (left <= 0) throw uauError(`A leitura de pessoas da UAU passou de ${Math.round(this.deadlineMs / 1000)} s (parou no código ${from}). A UAU pode estar lenta; tente de novo.`)
      const res = await this.client.call(
        PEOPLE_ROUTE,
        { condicaoConsultarPessoa: `cod_pes > ${from} and cod_pes <= ${from + this.rangeSize}` },
        { timeoutMs: Math.min(left, 25_000) },
      )
      if (!res.ok) throw uauError(`A UAU respondeu HTTP ${res.status} ao consultar pessoas (faixa ${from + 1}–${from + this.rangeSize}).${describe(res.data)}`)
      const page = extractRows(res.data)
      emptyCodes = page.length ? 0 : emptyCodes + this.rangeSize
      rows.push(...page)
    }
    const { suppliers, stats } = selectUauSuppliers(rows)
    if (!process.env.VITEST) {
      console.info(`[uau] pessoas lidas ${stats.read}; fornecedores ${suppliers.length} (físicas ${stats.individual}, inativas ${stats.inactive}, inválidas ${stats.invalid}, CNPJ repetido ${stats.duplicates})`)
    }
    return suppliers
  }

  /**
   * Cadastro inteiro de insumos (Cod_ins · Descr_ins · Unid_ins · AtInat_ins), numa chamada:
   * descrição "%" casa com todos (~13 mil insumos; ~10 s, até 1 min com a UAU carregada).
   */
  async getMaterials(): Promise<ErpMaterial[]> {
    const res = await this.client.call(MATERIALS_ROUTE, { Descricao: '%' }, { timeoutMs: this.deadlineMs })
    if (!res.ok) throw uauError(`A UAU respondeu HTTP ${res.status} ao consultar o cadastro de insumos.${describe(res.data)}`)
    const seen = new Set<string>()
    return extractRows(res.data)
      .map((r) => ({
        code: str(r.Cod_ins).toUpperCase(),
        description: str(r.Descr_ins),
        unit: str(r.Unid_ins) || 'un',
        // AtInat_ins: 0 = ativo, 1 = inativo
        active: str(r.AtInat_ins) !== '1',
      }))
      .filter((m) => m.code && m.description && !seen.has(m.code) && seen.add(m.code))
  }

  /** Empresas ativas (Codigo_emp · Desc_emp), por código */
  listCompanies(): Promise<ErpCompany[]> {
    return this.cachedList('companies', async () => {
      const rows = await this.readList(COMPANIES_ROUTE, 'empresas')
      return rows
        .map((r) => ({ code: str(r.Codigo_emp), name: str(r.Desc_emp) }))
        .filter((c) => c.code)
        .sort((a, b) => Number(a.code) - Number(b.code) || a.code.localeCompare(b.code))
    })
  }

  /** Obras ativas (Cod_obr · Empresa_obr · Descr_obr), todos os tipos de obra, por empresa e código */
  listWorkOptions(): Promise<ErpWorkOption[]> {
    return this.cachedList('works', async () => {
      const rows = await this.readList(WORKS_ROUTE, 'obras')
      const seen = new Set<string>()
      return rows
        .map((r) => ({ company: str(r.Empresa_obr), code: str(r.Cod_obr).toUpperCase(), name: str(r.Descr_obr) || str(r.Cod_obr) }))
        .filter((w) => w.company && w.code && !seen.has(`${w.company}|${w.code}`) && seen.add(`${w.company}|${w.code}`))
        .sort(byCompanyAndCode)
    })
  }

  /**
   * Insumos do orçamento da obra (Cod_ins · Descr_ins · CodUn_InsO), sem
   * quantidade nem preço. ~2 s para ~640 insumos; os IPs são os de código "IP…".
   */
  listWorkMaterials(key: { company: string; work: string; budget: string }): Promise<ErpWorkMaterial[]> {
    return this.cachedList(`materials|${key.company}|${key.work}|${key.budget}`, async () => {
      const body = { empresa: Number(key.company), obra: key.work, orcamento: Number(key.budget), composicao: '' }
      const res = await this.client.call(WORK_MATERIALS_ROUTE, body, { timeoutMs: 30_000 })
      if (!res.ok) throw uauError(`A UAU respondeu HTTP ${res.status} ao listar os insumos da obra ${key.work}.${describe(res.data)}`)
      const seen = new Set<string>()
      return extractRows(res.data)
        .map((r) => ({
          code: str(r.Cod_ins).toUpperCase(),
          description: str(r.Descr_ins),
          unit: str(r.CodUn_InsO) || str(r.CodUn_UnIns),
        }))
        .filter((m) => m.code && !seen.has(m.code) && seen.add(m.code))
        .sort((a, b) => a.code.localeCompare(b.code))
    })
  }

  private async readList(route: string, what: string): Promise<Record<string, unknown>[]> {
    const res = await this.client.call(route, {}, { timeoutMs: 20_000 })
    if (!res.ok) throw uauError(`A UAU respondeu HTTP ${res.status} ao listar ${what}.${describe(res.data)}`)
    return extractRows(res.data)
  }

  private cachedList<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.lists.get(key)
    if (hit && Date.now() - hit.at < LIST_TTL_MS) return hit.value as Promise<T>
    const value = load()
    this.lists.set(key, { at: Date.now(), value })
    // Falha não fica em cache
    value.catch(() => this.lists.delete(key))
    return value
  }

  getWorks(): Promise<never> { return this.pending('Obras') }
  getWork(): Promise<never> { return this.pending('Obras') }
  getBudget(): Promise<never> { return this.pending('Orçamentos') }

  /**
   * Cria o contrato no UAU. Cada IP dos vínculos vai para o serviço do planejamento da obra em que
   * ele está; IP fora do planejamento ou em mais de um serviço barra o envio antes de gravar.
   */
  async pushContract(p: ErpContractPayload): Promise<{ erpContractId: string }> {
    const ips = [...new Set(p.items.flatMap((i) => i.links.map((l) => l.planningCode)))]
    const planning = ips.length ? await this.planningByInput(p.company, p.work) : new Map<string, PlanningKey[]>()
    const missing = ips.filter((ip) => !planning.get(ip)?.length)
    const ambiguous = ips.filter((ip) => (planning.get(ip)?.length ?? 0) > 1)
    if (missing.length || ambiguous.length) {
      throw new AppError(
        'ERP_PLANNING',
        [
          missing.length && `IP fora do planejamento da obra ${p.work} no UAU (o planejamento Indireto não aceita vínculo pela API): ${missing.join(', ')}.`,
          ambiguous.length && `IP em mais de um serviço do planejamento: ${ambiguous.map((ip) => `${ip} (${planning.get(ip)!.map((k) => `${k.Item} ${k.Servico}`).join(' / ')})`).join('; ')}.`,
          'Nada foi enviado ao UAU.',
        ].filter(Boolean).join(' '),
        422,
      )
    }
    const kinds = new Set(p.items.map((i) => i.kind))
    const body = {
      Empresa: Number(p.company),
      Obra: p.work,
      Objeto: p.object,
      Tipo: p.contractTypeCode,
      DtInicio: p.startOn,
      DtFim: p.endOn,
      Contratado: Number(p.supplierCode),
      // 0 = serviço, 1 = material, 2 = misto
      Controle: kinds.size > 1 ? 2 : kinds.has('material') ? 1 : 0,
      Itens: p.items.map((i) => {
        // Mesmo IP repetido no item vira um vínculo só, com os valores somados
        const byIp = new Map<string, Decimal>()
        for (const l of i.links) byIp.set(l.planningCode, (byIp.get(l.planningCode) ?? Decimal.from(0)).plus(l.amount))
        return {
          CodigoItem: i.code,
          QtdeItem: Number(i.quantity),
          PrecoItem: Number(i.unitPrice),
          TipoItem: i.kind === 'material' ? 1 : 0,
          ...(byIp.size && {
            VinculoPL: [...byIp].map(([ip, amount]) => {
              const k = planning.get(ip)![0]!
              return { Item: k.Item, CodigoProduto: k.Produto, Contrato: k.Contrato, Servico: k.Servico, Insumo: ip, ValorVinculado: cents(amount) }
            }),
          }),
        }
      }),
    }
    const res = await this.client.call(CREATE_CONTRACT_ROUTE, body, { timeoutMs: 45_000 })
    if (!res.ok) throw uauError(`O UAU recusou o contrato (HTTP ${res.status}).${describe(res.data)}`)
    const row = (Array.isArray(res.data) ? res.data[0] : res.data) as Record<string, unknown> | undefined
    const number = str(row?.NumeroContrato)
    if (!number) {
      throw uauError('O UAU respondeu sem o número do contrato. Confira no UAU se o contrato foi criado antes de enviar de novo.')
    }
    return { erpContractId: number }
  }

  /** IP → serviços do planejamento da obra (todos os produtos/contratos do planejamento) */
  private async planningByInput(company: string, work: string): Promise<Map<string, PlanningKey[]>> {
    const empresa = Number(company)
    const services = await this.client.call(PLANNING_SERVICES_ROUTE, { Empresa: empresa, Obra: work }, { timeoutMs: 30_000 })
    if (!services.ok) throw uauError(`A UAU respondeu HTTP ${services.status} ao ler o planejamento da obra ${work}.${describe(services.data)}`)
    const pairs = new Map<string, { Produto: number; Contrato: number }>()
    for (const r of extractRows(services.data)) {
      // Produto/contrato ≤ 0 é o planejamento "Indireto" (-3): o CriarContrato recusa vínculo com ele
      if (!(Number(r.Prod_plt) > 0 && Number(r.Contrato_plt) > 0)) continue
      pairs.set(`${str(r.Prod_plt)}|${str(r.Contrato_plt)}`, { Produto: Number(r.Prod_plt), Contrato: Number(r.Contrato_plt) })
    }
    const byInput = new Map<string, PlanningKey[]>()
    for (const pair of pairs.values()) {
      const res = await this.client.call(PLANNING_INPUTS_ROUTE, { Empresa: empresa, Obra: work, ...pair }, { timeoutMs: 30_000 })
      if (!res.ok) throw uauError(`A UAU respondeu HTTP ${res.status} ao ler os IPs do planejamento da obra ${work}.${describe(res.data)}`)
      for (const r of extractRows(res.data)) {
        const ip = str(r.Insumo).toUpperCase()
        if (!ip) continue
        const key = { Item: str(r.Item), Servico: str(r.Servico), Produto: Number(r.Produto), Contrato: Number(r.Contrato) }
        const list = byInput.get(ip) ?? []
        if (!list.some((k) => k.Item === key.Item && k.Servico === key.Servico && k.Produto === key.Produto && k.Contrato === key.Contrato)) list.push(key)
        byInput.set(ip, list)
      }
    }
    return byInput
  }

  private pending(what: string): Promise<never> {
    return Promise.reject(new ErpNotConfiguredError(this.name, `${what}: ainda não implementado para a UAU.`))
  }
}

/**
 * Centavos para baixo: o app guarda os vínculos com 4 casas, e arredondar para cima faz a soma
 * passar do total do item no UAU ("valor vinculado maior que o valor total do item").
 */
const cents = (v: Decimal) => Number(v.toFixed().replace(/^(-?\d+\.\d{2})\d*$/, '$1'))

interface PlanningKey { Item: string; Servico: string; Produto: number; Contrato: number }

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim())

/** Mensagem curta que a UAU manda nos erros (sem repassar a resposta inteira). */
function describe(data: unknown): string {
  if (typeof data === 'string') return data.trim() ? ` ${data.trim().slice(0, 200)}` : ''
  // Erros de validação vêm em lista: [{ Detalhe, Mensagem, Descricao }]
  if (Array.isArray(data)) return data.slice(0, 5).map((d) => {
    const e = (d ?? {}) as Record<string, unknown>
    return ` ${String(e.Mensagem || e.Descricao || e.Detalhe || '').slice(0, 200)}`
  }).join('')
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const d = data as Record<string, unknown>
    const msg = d.Descricao ?? d.Message ?? d.message
    if (msg) return ` ${String(msg).slice(0, 200)}`
  }
  return ''
}
