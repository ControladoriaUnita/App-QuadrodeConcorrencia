import { expect, it } from 'vitest'
import { structureIssues, towerEntries } from './tower'

it('gera blocos no padrão do UAU, por pavimento ou apartamento, depois dos que já existem', () => {
  const simple = towerEntries({ blocks: 1, floors: 2, apartments: 0, groundFloor: true, roof: true })
  expect(simple.map((e) => `${e.sequence} ${e.kind} ${e.itemCode}`)).toEqual(['01 level BL001', '01.01 item TÉRREO', '01.02 item PVT-01', '01.03 item PVT-02', '01.04 item COB-01'])
  const units = towerEntries({ blocks: 2, floors: 11, apartments: 2, groundFloor: false, roof: false }, simple)
  expect(units).toHaveLength(2 * (1 + 11 * 3))
  expect(units[0]).toMatchObject({ sequence: '02', itemCode: 'BL002' })
  expect(units.at(-1)).toEqual({ sequence: '03.11.02', kind: 'item', itemCode: 'APT1102', itemDescription: 'Apartamento 1102' })
  expect(structureIssues([...simple, ...units])).toEqual([])
})

it('acusa linha sem nível acima, sequência repetida, código com duas descrições e estrutura sem item', () => {
  const e = (sequence: string, kind: 'level' | 'item', itemCode: string, itemDescription = itemCode) => ({ sequence, kind, itemCode, itemDescription })
  expect(structureIssues([e('01', 'level', 'A')])).toHaveLength(1)
  expect(structureIssues([e('01', 'item', 'A'), e('01.01', 'item', 'B')])[0]).toMatch(/nível 01/)
  expect(structureIssues([e('01', 'level', 'A'), e('01.01', 'item', 'B', 'x'), e('01.01', 'item', 'b', 'y')])).toHaveLength(2)
})
