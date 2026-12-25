// One pod for a terminal: two pixels in each cell, an upper half block in front
// of the lower one's colour.
import { DIGITS, PALETTE, PIXELS } from './podpixels'
import { personOf } from './pods'
import type { PodKind } from './pods'

export const POD_COLUMNS = 20
export const POD_ROWS = 12

const UPPER_HALF = 0x2580

/** One agent's pod as a Raster's `cells`. */
export const podCells = (kind: PodKind, agentId: string): string => {
  const pixels = PIXELS[`${kind}${kind === 'off' ? 0 : personOf(agentId)}`] ?? ''
  const color = (at: number): number => {
    const place = DIGITS.indexOf(pixels.charAt(at)) * 6

    return Number.parseInt(PALETTE.slice(place, place + 6), 16)
  }
  const words = new Uint32Array(POD_COLUMNS * POD_ROWS * 3)

  for (let cell = 0; cell < POD_COLUMNS * POD_ROWS; cell += 1) {
    const top = cell + Math.floor(cell / POD_COLUMNS) * POD_COLUMNS

    words.set([UPPER_HALF, color(top), color(top + POD_COLUMNS)], cell * 3)
  }

  return btoa(String.fromCharCode(...new Uint8Array(words.buffer)))
}
