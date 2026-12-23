/**
 * Estrutura de contrato: torres e, logo abaixo, pavimentos, halls e áreas comuns, nos códigos já usados
 * no UAU da Unità: TÉRREO · PVT-01 Pavimento 1 · COB-01 Cobertura 1 · HALL-01 Hall 01 · AC-01 Área Comum 1.
 * O item de estrutura é único no UAU e compartilhado entre obras: por isso o código segue sempre o padrão.
 */
export interface StructureEntry {
  sequence: string
  kind: 'level' | 'item'
  itemCode: string
  itemDescription: string
}

export interface TowerPlan {
  towers: number
  floors: number
  halls: number
  commonAreas: number
  groundFloor: boolean
  roof: boolean
}

const n = (v: number) => String(v).padStart(2, '0')

/** Linhas das torres novas, numeradas depois dos que a estrutura já tem */
export function towerEntries(p: TowerPlan, existing: Pick<StructureEntry, 'sequence'>[] = []): StructureEntry[] {
  const first = Math.max(0, ...existing.map((e) => Number(e.sequence.split('.')[0]) || 0)) + 1
  const out: StructureEntry[] = []
  for (let t = first; t < first + p.towers; t++) {
    out.push({ sequence: n(t), kind: 'level', itemCode: `TORRE-${n(t)}`, itemDescription: `Torre ${t}` })
    let row = 0
    const item = (itemCode: string, itemDescription: string) => out.push({ sequence: `${n(t)}.${n(++row)}`, kind: 'item', itemCode, itemDescription })
    if (p.groundFloor) item('TÉRREO', 'Térreo')
    for (let i = 1; i <= p.floors; i++) item(`PVT-${n(i)}`, `Pavimento ${i}`)
    if (p.roof) item('COB-01', 'Cobertura 1')
    for (let i = 1; i <= p.halls; i++) item(`HALL-${n(i)}`, `Hall ${n(i)}`)
    for (let i = 1; i <= p.commonAreas; i++) item(`AC-${n(i)}`, `Área Comum ${i}`)
  }
  return out
}

/** Problemas de montagem que o UAU só acusaria no meio da gravação */
export function structureIssues(entries: StructureEntry[]): string[] {
  const kindOf = new Map(entries.map((e) => [e.sequence, e.kind]))
  const names = new Map<string, string>()
  const out: string[] = []
  if (kindOf.size !== entries.length) out.push('Há sequência repetida.')
  if (!entries.some((e) => e.kind === 'item')) out.push('Inclua ao menos um item (ex.: pavimento): é nele que se mede.')
  for (const e of entries) {
    const parent = e.sequence.split('.').slice(0, -1).join('.')
    if (parent && kindOf.get(parent) !== 'level') out.push(`A linha ${e.sequence} precisa de um nível ${parent} acima dela.`)
    const code = e.itemCode.toUpperCase()
    if (names.has(code) && names.get(code) !== e.itemDescription) out.push(`O código ${e.itemCode} está com duas descrições.`)
    names.set(code, e.itemDescription)
  }
  return [...new Set(out)]
}
