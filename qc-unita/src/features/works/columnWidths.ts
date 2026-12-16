/**
 * Larguras de coluna ajustáveis (arrastar a borda do cabeçalho, como no Excel), salvas no navegador.
 * Coluna sem ajuste usa a largura padrão; duplo clique na borda volta ao padrão.
 */
import { useState, type PointerEvent } from 'react'

const MIN = 40

const read = (key: string): Record<number, number> => {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '{}') as unknown
    return v && typeof v === 'object' ? (v as Record<number, number>) : {}
  } catch {
    return {}
  }
}

export function useColumnWidths(storageKey: string) {
  const [widths, setWidths] = useState<Record<number, number>>(() => read(storageKey))

  const save = (next: Record<number, number>) => {
    setWidths(next)
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
    } catch {
      // navegador sem armazenamento: o ajuste vale só nesta página
    }
  }

  /** Modelo do grid: as colunas ajustadas em px, as demais com a largura padrão */
  const template = (defaults: string[]) =>
    Object.keys(widths).length ? defaults.map((d, i) => (widths[i] ? `${widths[i]}px` : d)).join(' ') : undefined

  /** Props da alça na borda direita do cabeçalho da coluna i */
  const handle = (i: number) => ({
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      e.preventDefault()
      e.stopPropagation()
      const cell = e.currentTarget.parentElement!
      const startX = e.clientX
      const startW = cell.getBoundingClientRect().width
      let current = widths
      const move = (ev: globalThis.PointerEvent) => {
        current = { ...current, [i]: Math.max(MIN, Math.round(startW + ev.clientX - startX)) }
        setWidths(current)
      }
      const up = () => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', up)
        save(current)
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
    },
    onDoubleClick: () => {
      const next = { ...widths }
      delete next[i]
      save(next)
    },
  })

  return { template, handle }
}
