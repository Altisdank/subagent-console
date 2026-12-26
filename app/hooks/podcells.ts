// The pods and Claude for a terminal: two pixels in each cell, an upper half
// block in front of the lower one's colour.
import type { Hose } from './core'
import { DIGITS, PALETTE, PIXELS } from './podpixels'
import type { Exit, PodKind } from './pods'

export const POD_COLUMNS = 20
export const POD_ROWS = 12
export const CORE_ROWS = 12

const UPPER_HALF = 0x2580
const HALL = 0x111111
const LIT = 0xff9944
const DARK = 0x445555

/** The colours of one stored picture, row by row. */
const picture = (name: string): number[] =>
  [...(PIXELS[name] ?? '')].map(digit => {
    const place = DIGITS.indexOf(digit) * 6

    return Number.parseInt(PALETTE.slice(place, place + 6), 16)
  })

/** Rows of pixels as a Raster's `cells`. */
const cellsOf = (pixels: readonly number[], columns: number): string => {
  const words: number[] = []

  for (let top = 0; top < pixels.length; top += 2 * columns) {
    for (let x = top; x < top + columns; x += 1) {
      words.push(UPPER_HALF, pixels[x] ?? HALL, pixels[x + columns] ?? HALL)
    }
  }

  return btoa(String.fromCharCode(...new Uint8Array(Uint32Array.from(words).buffer)))
}

/** Pixels stand still: the robot has hold of whoever fails, and then the pod is empty. */
export const podCells = (kind: PodKind, who: number, exit?: Exit): string =>
  cellsOf(picture(`${kind}${kind === 'off' || exit === 'gone' ? 0 : who}${exit === 'now' ? 'held' : ''}`), POD_COLUMNS)

export const coreColumns = (pods: number): number => pods * (POD_COLUMNS + 1) - 1

/** Claude in the middle, and a hose down to each pod under it. */
export const coreCells = (hoses: readonly Hose[], isBusy: boolean): string => {
  const columns = coreColumns(hoses.length)
  const height = CORE_ROWS * 2
  const pixels = Array.from({ length: columns * height }, () => HALL)
  const left = Math.floor((columns - POD_COLUMNS) / 2)
  const set = (x: number, y: number, color: number): void => {
    pixels[y * columns + x] = color
  }

  hoses.forEach((one, at) => {
    if (one === 'none') {
      return
    }
    const color = one === 'lit' ? LIT : DARK
    const end = at * (POD_COLUMNS + 1) + POD_COLUMNS / 2
    const side = Math.sign(end - left - POD_COLUMNS / 2)

    // Out from the wheel, and down to the pod.
    for (let x = left + POD_COLUMNS / 2; x !== end; x += side) {
      set(x, 14, color)
    }
    for (let y = 14; y < height; y += 1) {
      set(end, y, color)
    }
  })
  picture(isBusy ? 'coreBusy' : 'coreCalm').forEach((color, index) => {
    const x = (index % POD_COLUMNS) + 0.5 - POD_COLUMNS / 2
    const y = Math.floor(index / POD_COLUMNS)

    // The wheel is round: its corners are the hall, with the hoses in it.
    if (Math.hypot(x, y + 0.5 - POD_COLUMNS / 2) < POD_COLUMNS / 2) {
      set(left + (index % POD_COLUMNS), y + 1, color)
    }
  })

  return cellsOf(pixels, columns)
}
