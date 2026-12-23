/**
 * ERPProvider da UAU. Implementa a leitura de fornecedores e do cadastro de insumos (sincronização),
 * as listas de empresas e obras ativas (seletor de "Nova obra"), os insumos do orçamento de uma
 * obra e a criação do contrato da solicitação concluída (CriarContrato, com o vínculo de cada IP ao
 * serviço do planejamento), o adiantamento (pedido de compra), a leitura dos contratos e da estrutura para medir e a medição; o resto lança ErpNotConfiguredError e fica fora da sincronização "Tudo".
 */
import { Decimal } from '../../../../shared/domain/decimal'
import { AppError } from '../../../application/context'
import {
  byCompanyAndCode,
  ErpNotConfiguredError,
  type ErpAttachmentsPayload,
  type ErpContractPayload,
  type ErpContractStructure,
  type ErpStructurePayload,
  type ErpMeasurementPayload,
  type ErpPaymentOrder,
  type ErpPaymentPayload,
  type ErpServiceContract,
  type ERPProvider,
  type ErpAgreement,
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
  /** Código do desconto de retenção técnica no cadastro do UAU (a API não lista os descontos); padrão 012 */
  retentionDiscountCode?: string
  /** Id da Consulta Geral do UAU que devolve a estrutura de cada contrato da obra; sem ele, mede sem estrutura */
  structureQueryId?: string
  /** Id da Consulta Geral do UAU com os acordos corporativos (a API só lê a Lista de Preço Referência, vazia na Unità) */
  agreementQueryId?: string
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
const ATTACHMENT_LIST_ROUTE = 'Anexo/ListaArquivoPorChave'
const ATTACHMENT_DIRS_ROUTE = 'Anexo/ListarDiretorios'
const ATTACHMENT_ROUTE = 'Anexo/AnexarArquivosBase64Request'
/** Pasta quando a empresa não tem pasta própria nos anexos do UAU (a API só grava dentro das existentes) */
const FALLBACK_ATTACHMENT_FOLDER = '1-UNITA\\UNITA\\3-Suprimentos\\QC Unita'
/** Com contratos vazio, todos os contratos da obra com itens, quantidades e preços */
const WORK_CONTRACTS_ROUTE = 'ContratoMaterialServico/ConsultarSaldoReajustadoPorItemContrato'
const MEASURED_ITEMS_ROUTE = 'Medicao/ConsultarItensMedicaoPorContrato'
/** Consulta Geral salva no UAU (a API não lê a estrutura ligada ao contrato) */
const SAVED_QUERY_ROUTE = 'RotinasGerais/ExecutarConsultaGeral'
const STRUCTURE_ITEM_ROUTE = 'Estrutura/InserirItemDeEstrutura'
const STRUCTURE_ROUTE = 'Estrutura/InserirEstrutura'
const STRUCTURE_ENTRY_ROUTE = 'Estrutura/InserirItemNaEstrutura'
const TRACKING_ROUTE = 'AcompanhamentosServicos/AcompanharServicoContrato'
const TRACKING_READ_ROUTE = 'AcompanhamentosServicos/ConsultarAcompanhamentoContratoServicoPorContratoEServico'
const MEASUREMENT_ROUTE = 'Medicao/ManterMedicao'
const PAYMENT_ROUTE = 'ProcessoPagamento/GerarProcesso'
const PAYMENT_READ_ROUTE = 'ProcessoPagamento/ConsultarProcessos'
/** Processos da obra com entrega pendente, com os itens que faltam */
const PENDING_DELIVERY_ROUTE = 'AcompanharEntrega/ConsultarProcessos'
/** Status da parcela no UAU: 0 contas a pagar, 1 em emissão, 2 contas pagas, 3 emitido ao banco */
const INSTALLMENT_STATUS = ['open', 'issuing', 'paid', 'bank'] as const
/** As listas mudam pouco: guardadas por alguns minutos na instância */
const LIST_TTL_MS = 5 * 60 * 1000

export class UauERPProvider implements ERPProvider {
  readonly name = 'uau' as const
  readonly supports: ReadonlySet<ErpOperation> = new Set<ErpOperation>(['suppliers', 'materials', 'pushContract'])
  private readonly client: UauClient
  private readonly login: string
  private readonly retentionDiscountCode: string
  private readonly structureQueryId: string | undefined
  private readonly agreementQueryId: string | undefined
  private readonly rangeSize: number
  private readonly maxCode: number
  private readonly stopAfterEmptyCodes: number
  private readonly deadlineMs: number
  private readonly lists = new Map<string, { at: number; value: Promise<unknown> }>()

  constructor(config: UauConfig, opts: UauProviderOptions = {}) {
    this.client = new UauClient(config)
    this.login = config.login
    this.retentionDiscountCode = opts.retentionDiscountCode ?? '012'
    this.structureQueryId = opts.structureQueryId
    this.agreementQueryId = opts.agreementQueryId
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
      // A API só recebe o contratado principal; os demais aparecem nas medições (CodigoFornecedor)
      Contratado: Number(p.supplierCode),
      ...(p.multipleSuppliers && { MultiplosContratados: true }),
      // 0 = serviço, 1 = material, 2 = misto. Insumo de serviço (IS) entra como item de insumo, então
      // contrato com IS é misto, como os lançados à mão no UAU (ex.: P077C nº 2)
      Controle: kinds.has('service') ? 2 : 1,
      ...(p.advanceAmount && { AdiantamentoParcial: true, LimiteAdiantamentoValor: Number(p.advanceAmount) }),
      Itens: p.items.map((i) => {
        // Mesmo IP repetido no item vira um vínculo só, com os valores somados
        const byIp = new Map<string, Decimal>()
        for (const l of i.links) { const ip = l.planningCode.toUpperCase(); byIp.set(ip, (byIp.get(ip) ?? Decimal.from(0)).plus(l.amount)) }
        return {
          CodigoItem: i.code,
          QtdeItem: Number(i.quantity),
          PrecoItem: Number(i.unitPrice),
          // 0 = "serviço" no UAU é composição do cadastro de serviços; IS e IM são insumos (1). Com 0 o
          // UAU responde "O serviço com código ISxxxxx não existe ou encontra-se inativo".
          TipoItem: 1,
          ...(Number(i.pctRetention ?? 0) > 0 && { Descontos: [{ CodigoDesconto: this.retentionDiscountCode, Taxa: Number(i.pctRetention) }] }),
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
    if (!res.ok) throw uauError(`O UAU recusou o contrato (HTTP ${res.status}).${describe(res.data)}${explainRejectedItems(describe(res.data), p.items)}`)
    const row = (Array.isArray(res.data) ? res.data[0] : res.data) as Record<string, unknown> | undefined
    const number = str(row?.NumeroContrato)
    if (!number) {
      throw uauError('O UAU respondeu sem o número do contrato. Confira no UAU se o contrato foi criado antes de enviar de novo.')
    }
    return { erpContractId: number }
  }

  /**
   * Anexos do contrato, na pasta da obra como nos contratos lançados à mão:
   * "<empresa>-<obra>\\2-CONSTRUCAO\\2-SUPRIMENTOS\\8-CONTRATOS\\<nº> - <título>" (o UAU cria as subpastas).
   * Chave "Contrato <nº>" com a empresa no corpo. Arquivo que já está no contrato (mesmo nome) não vai de novo.
   */
  async pushAttachments(p: ErpAttachmentsPayload): Promise<void> {
    const empresa = Number(p.company)
    const listed = await this.client.call(ATTACHMENT_LIST_ROUTE, { Chave: 'Contrato', Valores: [p.company, p.erpContractId] }, { timeoutMs: 30_000 })
    // 404 = contrato ainda sem anexos
    if (!listed.ok && listed.status !== 404) throw uauError(`A UAU respondeu HTTP ${listed.status} ao listar os anexos do contrato ${p.erpContractId}.${describe(listed.data)}`)
    const files = ((listed.data as { Arquivos?: { CaminhoCompleto?: string }[] } | null)?.Arquivos ?? [])
    const existing = new Set(files.map((f) => str(f.CaminhoCompleto).split('\\').pop()!.toLowerCase()))
    const used = new Set<string>()
    const pending = p.files.map((f) => ({ ...f, name: uniqueName(fileParts(f.fileName), used) })).filter((f) => !existing.has(f.name.full.toLowerCase()))
    if (!pending.length) return

    const dirs = await this.client.call(ATTACHMENT_DIRS_ROUTE, { Caminho: '', Origem: 1 }, { timeoutMs: 30_000 })
    if (!dirs.ok) throw uauError(`A UAU respondeu HTTP ${dirs.status} ao listar as pastas de anexos.${describe(dirs.data)}`)
    const root = (Array.isArray(dirs.data) ? (dirs.data as Record<string, unknown>[]) : [])
      .map((d) => str(d.Nome))
      .filter((n) => new RegExp(`^${empresa}\\s*-`).test(n))
      .sort((a, b) => a.length - b.length)[0]
    const leaf = safeFolder(`${p.erpContractId} - ${p.title}`)
    const folder = root
      ? `${root}\\2-CONSTRUCAO\\2-SUPRIMENTOS\\8-CONTRATOS\\${leaf}`
      : `${FALLBACK_ATTACHMENT_FOLDER}\\${safeFolder(`${p.company}-${p.work}`)}\\${leaf}`

    for (const f of pending) {
      const content = Buffer.from(await f.read()).toString('base64')
      const res = await this.client.call(
        ATTACHMENT_ROUTE,
        {
          empresa,
          usuario: this.login,
          lista_arquivos: [{ ConteudoArquivo: content, NomeArquivo: f.name.base, Extension: f.name.ext, CaminhoArquivo: folder, Identificador: `Contrato ${p.erpContractId}`, Origem: 1 }],
        },
        { timeoutMs: 60_000 },
      )
      if (!res.ok) throw uauError(`O UAU recusou o anexo ${f.fileName} (HTTP ${res.status}).${describe(res.data)} Os anexos já gravados não são enviados de novo.`)
    }
  }

  /** Contratos da obra com itens de serviço (IS); os sem serviço ficam de fora */
  async listServiceContracts(key: { company: string; work: string }): Promise<ErpServiceContract[]> {
    const res = await this.client.call(WORK_CONTRACTS_ROUTE, { empresa: Number(key.company), obra: key.work, contratos: [], situacoes: [] }, { timeoutMs: 60_000 })
    if (!res.ok) throw uauError(`A UAU respondeu HTTP ${res.status} ao ler os contratos da obra ${key.work}.${describe(res.data)}`)
    return extractRows(res.data)
      .map((c) => ({
        number: Number(c.Contrato),
        object: str(c.Objeto),
        supplierCode: str(c.CodContratado),
        supplierName: str(c.Contratado),
        items: (Array.isArray(c.Itens) ? (c.Itens as Record<string, unknown>[]) : [])
          .filter((i) => /^IS/i.test(str(i.Codigo)))
          .map((i) => ({
            item: Number(i.Item),
            code: str(i.Codigo).toUpperCase(),
            description: str(i.Descricao),
            unit: str(i.Unid),
            quantity: Decimal.from(String(i.Qtde ?? 0)).toDb(),
            unitPrice: Decimal.from(String(i.Preco_Unit ?? 0)).toDb(),
          })),
      }))
      .filter((c) => c.number > 0 && c.items.length)
      .sort((a, b) => b.number - a.number)
  }

  /** Quantidade já medida no UAU por item do contrato (todas as medições, abertas ou aprovadas) */
  async measuredQuantities(key: { company: string; contract: number }): Promise<Map<number, string>> {
    const res = await this.client.call(MEASURED_ITEMS_ROUTE, { empresa: Number(key.company), contrato: key.contract }, { timeoutMs: 30_000 })
    if (!res.ok) throw uauError(`A UAU respondeu HTTP ${res.status} ao ler as medições do contrato ${key.contract}.${describe(res.data)}`)
    const out = new Map<number, Decimal>()
    for (const r of extractRows(res.data)) {
      const item = Number(r.ItensCont_Item)
      out.set(item, (out.get(item) ?? Decimal.from(0)).plus(String(r.Qtde_Item ?? 0)))
    }
    return new Map([...out].map(([k, v]) => [k, v.toDb()]))
  }

  /**
   * Estrutura de cada contrato da obra pela Consulta Geral do UAU (UAU_CONSULTA_ESTRUTURA_ID), com os
   * parâmetros Empresa e Obra. Colunas esperadas: Contrato, Estrutura (código), Sequencia, Tipo
   * (0 = nível, 1 = item), CodItem e Descricao (sem diferenciar maiúsculas).
   */
  async listContractStructures(key: { company: string; work: string }): Promise<Map<number, ErpContractStructure>> {
    const out = new Map<number, ErpContractStructure>()
    if (!this.structureQueryId) return out
    // Filtra só pela empresa (EstruturaContrato não tem obra): o app pega os contratos da obra pelo número
    const body = { Id: Number(this.structureQueryId), Personalizado: 1, Parameters: ['Empresa', key.company] }
    const res = await this.client.call(SAVED_QUERY_ROUTE, body, { timeoutMs: 30_000 })
    if (!res.ok) throw uauError(`A UAU respondeu HTTP ${res.status} na Consulta Geral das estruturas (Id ${this.structureQueryId}).${describe(res.data)}`)
    for (const raw of extractRows(res.data)) {
      const r = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k.toLowerCase(), v]))
      // O UAU copia a estrutura para dentro do contrato sem guardar o número dela: basta o contrato
      const contract = Number(r.contrato)
      if (!(contract > 0) || !str(r.sequencia)) continue
      const s = out.get(contract) ?? { entries: [] }
      s.entries.push({ sequence: str(r.sequencia), kind: Number(r.tipo) === 0 ? 'level' : 'item', itemCode: str(r.coditem), itemDescription: str(r.descricao) || str(r.coditem) })
      out.set(contract, s)
    }
    for (const s of out.values()) s.entries.sort((a, b) => a.sequence.localeCompare(b.sequence, 'pt-BR', { numeric: true }))
    return out
  }

  /**
   * Acordos corporativos pela Consulta Geral (uma linha por insumo, parâmetro Empresa): todos, inclusive
   * vencidos, com as obras da empresa em que não valem. Guardados por 5 minutos: a leitura leva ~5 s.
   */
  listAgreements(company: string): Promise<ErpAgreement[]> {
    if (!this.agreementQueryId || !/^\d+$/.test(company)) return Promise.reject(uauError('A obra não tem o código da empresa no UAU ou a consulta de acordos não está configurada.'))
    return this.cachedList(`acordos:${company}`, async () => {
      const res = await this.client.call(SAVED_QUERY_ROUTE, { Id: Number(this.agreementQueryId), Personalizado: 1, Parameters: ['Empresa', company] }, { timeoutMs: 30_000 })
      if (!res.ok) throw uauError(`A UAU respondeu HTTP ${res.status} na Consulta Geral dos acordos corporativos (Id ${this.agreementQueryId}).${describe(res.data)}`)
      const out = new Map<number, ErpAgreement>()
      for (const r of extractRows(res.data)) {
        const number = Number(r.Acordo)
        const price = Decimal.from(Number(r.Preco) || 0)
        if (!(number > 0) || !str(r.Insumo) || !price.isPositive()) continue
        const a = out.get(number) ?? {
          number, object: str(r.Objeto), supplierCode: str(r.Fornecedor),
          startsOn: str(r.Inicio).slice(0, 10) || null, endsOn: str(r.Termino).slice(0, 10) || null,
          active: Number(r.AtInat) === 0 && Number(r.Confirmado) === 1,
          controlStock: Number(r.ControlaEstoque) === 1, trackDelivery: Number(r.AcompanhaEntrega) === 1,
          paymentDays: Number(r.DiasPagamento) || null,
          excludedWorks: str(r.ObrasExcluidas).split(',').map((w) => w.trim()).filter(Boolean), items: [],
        }
        a.items.push({ code: str(r.Insumo), unit: str(r.Unidade), unitPrice: price.toString() })
        out.set(number, a)
      }
      return [...out.values()]
    })
  }

  /**
   * Estrutura: cadastra o item (único no UAU; o que já existe segue como está), cria a estrutura e grava
   * as linhas (nível = 0, item = 1) na ordem da sequência.
   */
  async pushStructure(p: ErpStructurePayload, progress: { onCreated(code: number): Promise<void>; onEntry(sequence: string): Promise<boolean> }): Promise<void> {
    let code = p.erpCode
    const registered = new Set<string>()
    for (const e of p.entries.filter((x) => !x.sent).sort((a, b) => a.sequence.localeCompare(b.sequence, 'pt-BR', { numeric: true }))) {
      if (!registered.has(e.itemCode)) {
        const res = await this.client.call(STRUCTURE_ITEM_ROUTE, { codigoItem: e.itemCode, descricaoItem: e.itemDescription }, { timeoutMs: 15_000 })
        if (!res.ok && !/existe|cadastrad/i.test(describe(res.data))) throw uauError(`O UAU recusou o item de estrutura ${e.itemCode} (HTTP ${res.status}).${describe(res.data)}`)
        registered.add(e.itemCode)
      }
      if (code === null) {
        const res = await this.client.call(STRUCTURE_ROUTE, { descricao: p.description }, { timeoutMs: 15_000 })
        const row = (Array.isArray(res.data) ? res.data[0] : res.data) as Record<string, unknown> | undefined
        const created = Number(row?.codigoEstrutura)
        if (!res.ok || !(created > 0)) throw uauError(`O UAU recusou a estrutura "${p.description}" (HTTP ${res.status}).${describe(res.data)}`)
        code = created
        await progress.onCreated(code)
      }
      const body = { codigoEstrutura: code, tipoEstrutura: e.kind === 'level' ? 0 : 1, sequencia: e.sequence, codigoItem: e.itemCode }
      const res = await this.client.call(STRUCTURE_ENTRY_ROUTE, body, { timeoutMs: 15_000 })
      // Linha que entrou numa chamada anterior sem resposta
      if (!res.ok && !/já .*(existe|cadastrad)/i.test(describe(res.data))) throw uauError(`O UAU recusou a linha ${e.sequence} da estrutura (HTTP ${res.status}).${describe(res.data)}`)
      if (!(await progress.onEntry(e.sequence))) return
    }
  }

  /**
   * Medição: grava o acompanhamento de cada item medido (quantidade do período) e cria a medição
   * em aberto com esses acompanhamentos. O financeiro (aprovação e pagamento) segue no UAU.
   */
  async pushMeasurement(p: ErpMeasurementPayload, onTracking: (lineIndex: number, code: number) => Promise<void>): Promise<{ erpNumber: number }> {
    const [ys, ms, ds] = p.periodStart.split('-')
    const [ye, me, de] = p.periodEnd.split('-')
    const [yp, mp] = p.planningMonth.split('-')
    const codes: number[] = []
    for (const [i, l] of p.lines.entries()) {
      if (l.trackingCode !== null) {
        codes.push(l.trackingCode)
        continue
      }
      const item = l.item
      const body = {
        empresa: Number(p.company),
        obra: p.work,
        contrato_servico: Number(p.erpContractId),
        item_contrato: item,
        servico: l.code,
        // O UAU lê a data como dd/MM/aaaa (MM/dd volta HTTP 500 "conversão ... no tipo 'Date' não é válida")
        data_inicio: `${ds}/${ms}/${ys}`,
        data_fim: `${de}/${me}/${ye}`,
        mes_pl: `${mp}/${yp}`,
        quantidade: Number(l.quantity),
        porcentagem_acomp: 100,
        observacoes: p.notes ?? '',
        etapa: '',
        // "Código da estrutura do serviço": o item da estrutura (CodItem) do pavimento medido
        cod_estrutura: l.sequence && l.structureItem ? l.structureItem : '',
        sequencia: l.sequence && l.structureItem ? l.sequence : '',
      }
      const res = await this.client.call(TRACKING_ROUTE, body, { timeoutMs: 30_000 })
      if (!res.ok) {
        const why = describe(res.data)
        const hint = /aprovado/i.test(why)
          ? ` O contrato nº ${p.erpContractId} está no UAU, mas a medição só é gravada depois que ele for aprovado lá. Aprove o contrato no UAU e envie a medição de novo.`
          : ''
        throw uauError(`O UAU recusou o acompanhamento do item ${l.code} (HTTP ${res.status}).${why}${hint}`)
      }
      const code = /^\d+$/.test(str(res.data)) ? Number(str(res.data)) : await this.lastOpenTracking(p.company, p.erpContractId, l.code, item, codes)
      codes.push(code)
      await onTracking(i, code)
    }
    const body = {
      Empresa: Number(p.company),
      NumeroContrato: Number(p.erpContractId),
      CodigoFornecedor: Number(p.supplierCode),
      Observacao: p.notes ?? '',
      UltimaMedicao: 0,
      Status: 0,
      // Item = número do item do contrato no UAU (não a ordem da linha): o mesmo item pode vir em vários pavimentos
      Itens: codes.map((CodigoAcompanhamento, i) => ({ Item: p.lines[i]!.item, CodigoAcompanhamento })),
    }
    const res = await this.client.call(MEASUREMENT_ROUTE, body, { timeoutMs: 45_000 })
    if (!res.ok) throw uauError(`O UAU recusou a medição (HTTP ${res.status}).${describe(res.data)} Os acompanhamentos ficaram gravados; envie de novo depois de corrigir.`)
    const row = (Array.isArray(res.data) ? res.data[0] : res.data) as Record<string, unknown> | undefined
    const number = Number(row?.NumeroMedicao)
    if (!(number > 0)) throw uauError('O UAU respondeu sem o número da medição. Confira no UAU antes de enviar de novo.')
    return { erpNumber: number }
  }

  /** Acompanhamento recém-gravado: o maior código do item ainda sem medição e não usado nesta medição */
  private async lastOpenTracking(company: string, contract: string, service: string, item: number, used: number[]): Promise<number> {
    const res = await this.client.call(TRACKING_READ_ROUTE, { Empresa: Number(company), Contrato: Number(contract), Servico: service }, { timeoutMs: 30_000 })
    const open = extractRows(res.data)
      .filter((r) => Number(r.Item_aec) === item && !(Number(r.CodMed_aec) > 0) && !used.includes(Number(r.Cod_aec)))
      .map((r) => Number(r.Cod_aec))
    if (!res.ok || !open.length) throw uauError(`O acompanhamento do item ${service} foi enviado, mas o UAU não devolveu o código. Confira no UAU antes de enviar de novo.`)
    return Math.max(...open)
  }

  /**
   * Gera o processo de pagamento aprovado no app. Cada item vai com o CAP do cadastro do insumo no
   * UAU e o vínculo ao serviço do planejamento em que o IP da linha está (como no contrato). IP fora
   * do planejamento, em mais de um serviço, ou insumo sem CAP barram o envio antes de gravar. Os
   * anexos vão na mesma chamada: se o UAU não conseguir anexá-los, ele desfaz o processo.
   */
  async pushPayment(p: ErpPaymentPayload): Promise<{ erpNumber: number }> {
    const ips = [...new Set(p.items.map((i) => i.planningCode.toUpperCase()))]
    const planning = await this.planningByInput(p.company, p.work)
    const caps = await this.materialCaps(p.items)
    const problems = [
      ...ips.filter((ip) => !planning.get(ip)?.length).map((ip) => `O IP ${ip} não está no planejamento da obra ${p.work} no UAU.`),
      ...ips.filter((ip) => (planning.get(ip)?.length ?? 0) > 1).map((ip) => `O IP ${ip} está em mais de um serviço do planejamento.`),
      ...p.items.filter((i) => !caps.get(i.code.toUpperCase())).map((i) => `Não achei o CAP do insumo ${i.code} no cadastro do UAU.`),
    ]
    if (problems.length) throw new AppError('ERP_PAYMENT', `${problems.join(' ')} Nada foi enviado ao UAU.`, 422)
    const date = (d: string) => `${d}T00:00:00`
    const now = new Date()
    const current = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
    /**
     * Mês do planejamento financeiro do vínculo: o UAU recusa mês sem planejamento ("Não existe planejamento
     * disponível"). Usa o primeiro mês planejado com saldo que cubra o item, senão o primeiro com saldo,
     * senão o primeiro planejado; sem meses na consulta, o mês corrente.
     */
    const monthOf = (k: PlanningKey, amount: number) => {
      const ms = [...k.months].sort((a, b) => a.month.localeCompare(b.month))
      const m = ms.find((x) => x.available >= amount) ?? ms.find((x) => x.available > 0) ?? ms[0]
      return `${m?.month ?? current}-01T00:00:00`
    }
    const files = await Promise.all(p.files.map(async (f) => ({ name: fileParts(f.fileName), bytes: await f.read() })))
    const used = new Set<string>()
    const body = {
      Empresa: Number(p.company),
      Obra: p.work,
      CodigoFornecedor: Number(p.supplierCode),
      TipoProcesso: p.processType,
      ControlarEstoque: p.controlStock ? 1 : 0,
      AcompanhaEntrega: p.trackDelivery ? 1 : 0,
      // O UAU recusa sem a previsão de entrega, mesmo sem acompanhar entrega (o Swagger diz não obrigatório)
      DataPrevisaoEntrega: date(p.deliveryOn),
      TipoItem: p.itemType,
      Parametro: {},
      Parcelas: p.installments.map((i) => ({
        Datavencimento: date(i.dueOn),
        Valor: Number(i.amount),
        ...(p.notes && { ObservacaoPagamento: p.notes.slice(0, 250) }),
        ...(i.barcode && { CodigoDeBarras: i.barcode.replace(/\D/g, '') }),
        ...(i.invoice && {
          DocumentoFiscal: {
            ...(i.invoice.number && { NumeroNota: Number(i.invoice.number) }),
            ...(i.invoice.series && { SerieNota: i.invoice.series }),
            EspecieNota: i.invoice.kind,
            TipoNota: i.invoice.scope,
            NFEletronica: i.invoice.electronic ? 1 : 0,
            ...(i.invoice.key && { ChaveNFe: i.invoice.key }),
          },
        }),
      })),
      Itens: p.items.map((i) => {
        const k = planning.get(i.planningCode.toUpperCase())![0]!
        // shortcut: preço = valor ÷ quantidade com 4 casas; se o UAU recusar diferença de centavos, mandar quantidade 1
        const price = Number(Decimal.from(i.amount).div(i.quantity, 4).toFixed())
        const quantity = Number(i.quantity)
        return {
          // Insumos planejados (TipoItem 1): o item é o próprio IP
          Item: p.itemType === 1 ? i.planningCode : i.code,
          Quantidade: quantity,
          Preco: price,
          Cap: caps.get(i.code.toUpperCase()),
          Unidade: i.unit,
          VinculoPL: [{ Item: k.Item, CodigoProduto: k.Produto, Contrato: k.Contrato, Servico: k.Servico, Insumo: i.planningCode.toUpperCase(), MesPlanejamento: monthOf(k, Number(i.amount)), ...(k.budgetOnly ? { Quantidade: 1, Preco: Number(Decimal.from(i.amount).round(2).toFixed()) } : { Quantidade: quantity, Preco: price }) }],
        }
      }),
      ...(files.length && {
        Anexos: files.map((f) => {
          const name = uniqueName(f.name, used)
          return { Arquivo: Buffer.from(f.bytes).toString('base64'), Nome: name.base, Extensao: name.ext || 'pdf' }
        }),
      }),
    }
    const res = await this.client.call(PAYMENT_ROUTE, body, { timeoutMs: 50_000 })
    if (!res.ok) throw uauError(`O UAU recusou o processo de pagamento (HTTP ${res.status}).${describe(res.data)}`)
    const row = (Array.isArray(res.data) ? res.data[0] : res.data) as Record<string, unknown> | undefined
    const number = Number(row?.NumeroProcesso)
    if (!Number.isInteger(number) || number <= 0) {
      throw uauError('O UAU respondeu sem o número do processo. Confira no UAU se ele foi criado antes de enviar de novo.')
    }
    return { erpNumber: number }
  }

  /**
   * OC de cada processo e o que falta entregar. Na entrega parcial o UAU cria outro processo na mesma OC,
   * com a data de cadastro do original: por isso o saldo é por OC e os demais processos saem pela data.
   */
  async readPaymentOrders(key: { company: string; work: string }, erpNumbers: number[], withProcesses: boolean): Promise<ErpPaymentOrder[]> {
    const Empresa = Number(key.company)
    const list = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : [])
    const read = async (route: string, body: unknown) => {
      const res = await this.client.call(route, body, { timeoutMs: 50_000 })
      // 404 = nada encontrado
      if (res.status === 404) return []
      if (!res.ok) throw uauError(`O UAU respondeu HTTP ${res.status} ao consultar os processos da obra ${key.work}.${describe(res.data)}`)
      // Lista direta: extractRows desceria para as parcelas/itens quando vem um processo só
      return list(res.data)
    }
    const [own, deliveries] = await Promise.all([
      read(PAYMENT_READ_ROUTE, { Processos: erpNumbers.map((n) => ({ NumeroProcesso: n, Empresa, Obra: key.work })) }),
      read(PENDING_DELIVERY_ROUTE, { empresa: Empresa, obra: key.work }),
    ])
    const money = (v: unknown) => Decimal.from(Number(v ?? 0).toFixed(2)).toDb()
    const pendingNumbers = new Set(deliveries.map((d) => Number(d.Processo)))
    const orders: ErpPaymentOrder[] = []
    for (const p of own) {
      const erpNumber = Number(p.NumeroProcesso)
      if (!erpNumbers.includes(erpNumber)) continue
      const orderNumber = Number(p.OrdemCompra) || null
      const same = (r: Record<string, unknown>, order: string, number: string) => (orderNumber ? Number(r[order]) === orderNumber : Number(r[number]) === erpNumber)
      const day = str(p.Data).slice(0, 10)
      const siblings =
        withProcesses && orderNumber && day
          ? await read(PAYMENT_READ_ROUTE, { EmpresaObraPeriodo: { EmpresaObra: [{ Empresa, Obra: key.work }], PeriodoInicial: `${day}T00:00:00`, PeriodoFinal: `${day}T23:59:59` } })
          : []
      const processes = new Map([p, ...siblings.filter((r) => same(r, 'OrdemCompra', 'NumeroProcesso'))].map((r) => [Number(r.NumeroProcesso), r]))
      orders.push({
        erpNumber,
        orderNumber,
        pending: deliveries
          .filter((d) => same(d, 'OrdemDeCompra', 'Processo'))
          .flatMap((d) => list(d.Itens))
          .map((i) => ({ code: str(i.Insumo), quantity: Decimal.from(Number(i.Quantidade ?? 0).toFixed(4)).toDb(), amount: money(i.Total) })),
        processes: !withProcesses ? [] : [...processes].sort(([a], [b]) => a - b).map(([number, r]) => {
          const parcels = list(r.Parcelas)
          return {
            number,
            amount: Decimal.sum(parcels.map((x) => money(x.Valor))).toDb(),
            pending: pendingNumbers.has(number),
            installments: parcels.map((x) => ({
              dueOn: str(x.DataVencimento).slice(0, 10) || null,
              amount: money(x.Valor),
              invoice: str(x.NumeroDocumentofiscal) || null,
              status: INSTALLMENT_STATUS[Number(x.Status)] ?? 'open',
            })),
          }
        }),
      })
    }
    return orders
  }

  /**
   * CAP de cada insumo no cadastro geral do UAU. A consulta por código devolve lista vazia, então
   * busca pelo começo da descrição e acha o código na resposta.
   */
  private async materialCaps(items: { code: string; description: string }[]): Promise<Map<string, string>> {
    const caps = new Map<string, string>()
    for (const i of items) {
      const code = i.code.toUpperCase()
      if (caps.has(code)) continue
      const prefix = i.description.trim().slice(0, 20).replace(/[%_]/g, '')
      if (!prefix) continue
      const res = await this.client.call(MATERIALS_ROUTE, { Descricao: `${prefix}%` }, { timeoutMs: 30_000 })
      if (!res.ok) continue
      const row = extractRows(res.data).find((r) => str(r.Cod_ins).toUpperCase() === code)
      const cap = str(row?.Cap_ins)
      if (cap && cap !== 'null') caps.set(code, cap)
    }
    return caps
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
        const key = { Item: str(r.Item), Servico: str(r.Servico), Produto: Number(r.Produto), Contrato: Number(r.Contrato), budgetOnly: str(r.TipoControle) === '2', months: [] as PlanningKey['months'] }
        const list = byInput.get(ip) ?? []
        const found = list.find((k) => k.Item === key.Item && k.Servico === key.Servico && k.Produto === key.Produto && k.Contrato === key.Contrato) ?? (list.push(key), key)
        // MesPl vem como mm/aaaa
        const [mm, yyyy] = str(r.MesPl).split('/')
        if (mm && yyyy) found.months.push({ month: `${yyyy}-${mm.padStart(2, '0')}`, available: Number(r.TotalDisponivelMes ?? 0) })
        byInput.set(ip, list)
      }
    }
    return byInput
  }

  private pending(what: string): Promise<never> {
    return Promise.reject(new ErpNotConfiguredError(this.name, `${what}: ainda não implementado para a UAU.`))
  }
}

/** Nome do arquivo como o UAU pede: sem extensão (ele acrescenta) e sem caracteres proibidos no Windows */
function fileParts(fileName: string) {
  const dot = fileName.lastIndexOf('.')
  const base = safeFolder(dot > 0 ? fileName.slice(0, dot) : fileName) || 'arquivo'
  const ext = dot > 0 ? fileName.slice(dot + 1).replace(/[^A-Za-z0-9]/g, '').toLowerCase() : ''
  return { base, ext, full: ext ? `${base}.${ext}` : base }
}

/** Nome repetido no mesmo envio (dois fornecedores com "Proposta.pdf") ganha "(2)": o UAU reconhece o arquivo pelo nome */
function uniqueName(name: ReturnType<typeof fileParts>, used: Set<string>) {
  let out = name
  for (let n = 2; used.has(out.full.toLowerCase()); n++) {
    const base = `${name.base} (${n})`
    out = { base, ext: name.ext, full: name.ext ? `${base}.${name.ext}` : base }
  }
  used.add(out.full.toLowerCase())
  return out
}

/** Nome de pasta/arquivo válido no Windows, com até 80 caracteres */
const safeFolder = (s: string) => s.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).trim().replace(/[. ]+$/, '')

/**
 * Centavos para baixo: o app guarda os vínculos com 4 casas, e arredondar para cima faz a soma
 * passar do total do item no UAU ("valor vinculado maior que o valor total do item").
 */
const cents = (v: Decimal) => Number(v.toFixed().replace(/^(-?\d+\.\d{2})\d*$/, '$1'))
/** Quantidade com 4 casas, cortada (a soma nunca passa do total) */

/** months: meses do planejamento financeiro do IP (aaaa-mm) com o disponível em R$ */
/** budgetOnly: IP controlado por verba (TipoControle 2); o UAU só aceita vínculo com quantidade 1 e preço de 2 casas */
interface PlanningKey { Item: string; Servico: string; Produto: number; Contrato: number; budgetOnly: boolean; months: { month: string; available: number }[] }

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim())

/** Mensagem curta que a UAU manda nos erros (sem repassar a resposta inteira). */
/**
 * "O material com código IM… não existe ou encontra-se inativo" não diz qual item é nem o que
 * conferir: o UAU procura o código no cadastro geral de insumos, não no orçamento da obra.
 */
function explainRejectedItems(message: string, items: ErpContractPayload['items']): string {
  const codes = [...new Set([...message.matchAll(/c[óo]digo\s+(\w+)\s+n[ãa]o existe/gi)].map((m) => m[1]!.toUpperCase()))]
  if (!codes.length) return ''
  const list = codes.map((code) => {
    const item = items.find((i) => i.code.toUpperCase() === code)
    if (!item) return code
    return `${code}${item.description ? ` (${item.description})` : ''}`
  })
  return [
    '\n',
    `Itens recusados: ${list.join('; ')}.`,
    'O UAU procura cada item no cadastro geral de insumos, e não no orçamento da obra: estar no orçamento não basta.',
    'Confira no cadastro de insumos do UAU se cada um existe, está ativo e confirmado (não pendente).',
    'Nada foi criado no UAU. Depois de corrigir o cadastro, envie de novo.',
  ].join('\n')
}

/** Mensagem do UAU legível e inteira: caracteres de controle viram espaço; corta só textos muito longos */
const clip = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1500)

function describe(data: unknown): string {
  if (typeof data === 'string') return data.trim() ? ` ${clip(data)}` : ''
  // Erros de validação vêm em lista: [{ Detalhe, Mensagem, Descricao }]
  if (Array.isArray(data)) return data.slice(0, 5).map((d) => {
    const e = (d ?? {}) as Record<string, unknown>
    return ` ${clip(String(e.Mensagem || e.Descricao || e.Detalhe || ''))}`
  }).join('')
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const d = data as Record<string, unknown>
    // Em erro interno (500) a Descricao é genérica e a causa vem na Mensagem
    const msg = [d.Mensagem, d.Descricao, d.Message, d.message].find((m) => typeof m === 'string' && m.trim())
    if (msg) return ` ${clip(String(msg))}`
  }
  return ''
}
