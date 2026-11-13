import { describe, expect, test } from 'bun:test'
import { deflateSync, inflateSync } from 'node:zlib'
import { blackenPngInk, isAcceptablePng } from '../pngInk'

/**
 * Builds a small RGBA PNG by hand: one row of `colour`, one transparent row,
 * written with filter 0. Enough to check the recolouring without a decoder.
 */
function makePng(colour: [number, number, number, number], width = 4, height = 2): Buffer {
  const magic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length, 0)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body), 0)
    return Buffer.concat([len, body, crc])
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr.writeUInt8(8, 8) // bit depth
  ihdr.writeUInt8(6, 9) // colour type RGBA
  ihdr.writeUInt8(0, 12) // not interlaced

  const rowBytes = width * 4
  const raw = Buffer.alloc((rowBytes + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (rowBytes + 1)] = 0 // filter: none
    for (let x = 0; x < width; x++) {
      const at = y * (rowBytes + 1) + 1 + x * 4
      const [r, g, b, a] = y === 0 ? colour : [0, 0, 0, 0]
      raw[at] = r!
      raw[at + 1] = g!
      raw[at + 2] = b!
      raw[at + 3] = a!
    }
  }

  return Buffer.concat([magic, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

/** Reads back the first pixel and the alpha of the second row */
function firstPixel(png: Buffer): { rgb: [number, number, number]; alpha: number } {
  let offset = 8
  const idat: Buffer[] = []
  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset)
    const type = png.toString('ascii', offset + 4, offset + 8)
    if (type === 'IDAT') idat.push(png.subarray(offset + 8, offset + 8 + length))
    offset = offset + 8 + length + 4
  }
  const raw = inflateSync(Buffer.concat(idat))
  return {
    rgb: [raw[1]!, raw[2]!, raw[3]!],
    alpha: raw[4]!,
  }
}

describe('blackenPngInk', () => {
  // The bug from #85: a signature drawn in dark mode was stored white on
  // transparent, which is invisible on the white page of the PDF
  test('white ink becomes black', () => {
    const before = makePng([255, 255, 255, 255])
    expect(firstPixel(before).rgb).toEqual([255, 255, 255])

    expect(firstPixel(blackenPngInk(before)).rgb).toEqual([0, 0, 0])
  })

  test('black ink stays black, so running it twice is safe', () => {
    const once = blackenPngInk(makePng([0, 0, 0, 255]))
    expect(firstPixel(blackenPngInk(once)).rgb).toEqual([0, 0, 0])
  })

  test('opacity is untouched, so the shape of the line does not change', () => {
    const half = blackenPngInk(makePng([200, 30, 30, 128]))
    expect(firstPixel(half).alpha).toBe(128)
  })

  test('something that is not a PNG comes back unchanged', () => {
    const notAPng = Buffer.from('this is not a png at all')
    expect(blackenPngInk(notAPng)).toEqual(notAPng)
  })

  test('a truncated PNG comes back unchanged instead of throwing', () => {
    const broken = makePng([255, 255, 255, 255]).subarray(0, 30)
    expect(() => blackenPngInk(broken)).not.toThrow()
    expect(blackenPngInk(broken)).toEqual(broken)
  })
})

describe('size caps', () => {
  /** A PNG whose header claims `width` x `height`; the pixel data is tiny */
  function bombPng(width: number, height: number): Buffer {
    const png = makePng([0, 0, 0, 255], 4, 2)
    // IHDR data starts after magic (8) + length (4) + type (4)
    png.writeUInt32BE(width, 16)
    png.writeUInt32BE(height, 20)
    return png
  }

  test('a header claiming a huge image is returned unchanged, nothing allocated', () => {
    const bomb = bombPng(60_000, 60_000)
    expect(blackenPngInk(bomb).equals(bomb)).toBe(true)
  })

  test('isAcceptablePng takes a normal signature and refuses oversized or malformed ones', () => {
    expect(isAcceptablePng(makePng([0, 0, 0, 255], 600, 200))).toBe(true)
    expect(isAcceptablePng(bombPng(60_000, 60_000))).toBe(false)
    expect(isAcceptablePng(bombPng(0, 10))).toBe(false)
    expect(isAcceptablePng(Buffer.from('not a png at all, just text'))).toBe(false)
    expect(isAcceptablePng(Buffer.alloc(0))).toBe(false)
  })
})
