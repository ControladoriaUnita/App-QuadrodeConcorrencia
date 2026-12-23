/**
 * Estrutura de contrato (torres, pavimentos e apartamentos) nos códigos já usados no UAU da Unità:
 * BL001 Bloco 1 · TÉRREO · PVT-01 Pavimento 1 · APT0101 Apartamento 101 · COB-01 Cobertura.
 * O item de estrutura é único no UAU e compartilhado entre obras: por isso o código segue sempre o padrão.
 */
export interface StructureEntry {
  sequence: string
  kind: 'level' | 'item'
  itemCode: string
  itemDescription: string
}

export interface TowerPlan {
  blocks: number
  floors: number
  /** 0 = mede por pavimento */
  apartments: number
  groundFloor: boolean
  roof: boolean
}

const n = (v: number, size = 2) => String(v).padStart(size, '0')

/** Linhas dos blocos novos, numerados depois dos que a estrutura já tem */
export function towerEntries(p: TowerPlan, existing: Pick<StructureEntry, 'sequence'>[] = []): StructureEntry[] {
  const first = Math.max(0, ...existing.map((e) => Number(e.sequence.split('.')[0]) || 0)) + 1
  const out: StructureEntry[] = []
  for (let b = first; b < first + p.blocks; b++) {
    out.push({ sequence: n(b), kind: 'level', itemCode: `BL${n(b, 3)}`, itemDescription: `Bloco ${b}` })
    let row = 0
    const floor = (kind: StructureEntry['kind'], itemCode: string, itemDescription: string) => {
      const sequence = `${n(b)}.${n(++row)}`
      out.push({ sequence, kind, itemCode, itemDescription })
      return sequence
    }
    if (p.groundFloor) floor('item', 'TÉRREO', 'Térreo')
    for (let f = 1; f <= p.floors; f++) {
      const at = floor(p.apartments ? 'level' : 'item', `PVT-${n(f)}`, `Pavimento ${f}`)
      for (let a = 1; a <= p.apartments; a++) out.push({ sequence: `${at}.${n(a)}`, kind: 'item', itemCode: `APT${n(f)}${n(a)}`, itemDescription: `Apartamento ${f}${n(a)}` })
    }
    if (p.roof) floor('item', 'COB-01', 'Cobertura 1')
  }
  return out
}

/** Problemas de montagem que o UAU só acusaria no meio da gravação */
export function structureIssues(entries: StructureEntry[]): string[] {
  const kindOf = new Map(entries.map((e) => [e.sequence, e.kind]))
  const names = new Map<string, string>()
  const out: string[] = []
  if (kindOf.size !== entries.length) out.push('Há sequência repetida.')
  if (!entries.some((e) => e.kind === 'item')) out.push('Inclua ao menos um item (pavimento ou apartamento): é nele que se mede.')
  for (const e of entries) {
    const parent = e.sequence.split('.').slice(0, -1).join('.')
    if (parent && kindOf.get(parent) !== 'level') out.push(`A linha ${e.sequence} precisa de um nível ${parent} acima dela.`)
    const code = e.itemCode.toUpperCase()
    if (names.has(code) && names.get(code) !== e.itemDescription) out.push(`O código ${e.itemCode} está com duas descrições.`)
    names.set(code, e.itemDescription)
  }
  return [...new Set(out)]
}
