import { expect, it } from 'vitest'
import { structureIssues, towerEntries } from './tower'

it('gera torres no padrão do UAU, com tudo logo abaixo da torre, depois das que já existem', () => {
  const full = towerEntries({ towers: 1, floors: 2, halls: 1, commonAreas: 1, groundFloor: true, roof: true })
  expect(full.map((e) => `${e.sequence} ${e.kind} ${e.itemCode}`)).toEqual(['01 level TORRE-01', '01.01 item TÉRREO', '01.02 item PVT-01', '01.03 item PVT-02', '01.04 item COB-01', '01.05 item HALL-01', '01.06 item AC-01'])
  const two = towerEntries({ towers: 2, floors: 16, halls: 16, commonAreas: 10, groundFloor: false, roof: false }, full)
  expect(two).toHaveLength(2 * 43)
  expect(two[0]).toMatchObject({ sequence: '02', itemCode: 'TORRE-02' })
  expect(two.at(-1)).toEqual({ sequence: '03.42', kind: 'item', itemCode: 'AC-10', itemDescription: 'Área Comum 10' })
  expect(structureIssues([...full, ...two])).toEqual([])
})

it('acusa linha sem nível acima, sequência repetida, código com duas descrições e estrutura sem item', () => {
  const e = (sequence: string, kind: 'level' | 'item', itemCode: string, itemDescription = itemCode) => ({ sequence, kind, itemCode, itemDescription })
  expect(structureIssues([e('01', 'level', 'A')])).toHaveLength(1)
  expect(structureIssues([e('01', 'item', 'A'), e('01.01', 'item', 'B')])[0]).toMatch(/nível 01/)
  expect(structureIssues([e('01', 'level', 'A'), e('01.01', 'item', 'B', 'x'), e('01.01', 'item', 'b', 'y')])).toHaveLength(2)
})
