// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { deflateSync, inflateSync } from 'node:zlib'
import { blackenPngInk, isAcceptablePng } from '../pngInk'

const blacken = (png: Buffer): Buffer => blackenPngInk(png)!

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

const PNG_HEAD = 8
/** Splits a PNG into its chunks, CRC included */
function chunksOf(png: Buffer): Buffer[] {
  const out: Buffer[] = []
  for (let at = PNG_HEAD; at < png.length; at += 12 + png.readUInt32BE(at)) out.push(png.subarray(at, at + 12 + png.readUInt32BE(at)))
  return out
}
/** The decoder does not look at CRCs, so zeros do */
function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, 'ascii')
  data.copy(out, 8)
  return out
}
const join = (chunks: Buffer[]): Buffer => Buffer.concat([makePng([0, 0, 0, 255]).subarray(0, PNG_HEAD), ...chunks])
function header(width: number, height: number, { depth = 8, colour = 6, interlace = 0 } = {}): Buffer {
  const data = Buffer.alloc(13)
  data.writeUInt32BE(width, 0)
  data.writeUInt32BE(height, 4)
  data.writeUInt8(depth, 8)
  data.writeUInt8(colour, 9)
  data.writeUInt8(interlace, 12)
  return chunk('IHDR', data)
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
  // White ink on transparent (a signature pad in dark mode) would be
  // invisible on the white page of the PDF
  test('white ink becomes black', () => {
    const before = makePng([255, 255, 255, 255])
    expect(firstPixel(before).rgb).toEqual([255, 255, 255])

    expect(firstPixel(blacken(before)).rgb).toEqual([0, 0, 0])
  })

  test('black ink stays black, so running it twice is safe', () => {
    const once = blacken(makePng([0, 0, 0, 255]))
    expect(firstPixel(blacken(once)).rgb).toEqual([0, 0, 0])
  })

  test('opacity is untouched, so the shape of the line does not change', () => {
    const half = blacken(makePng([200, 30, 30, 128]))
    expect(firstPixel(half).alpha).toBe(128)
  })

  test('something that is not a PNG gives nothing', () => {
    expect(blackenPngInk(Buffer.from('this is not a png at all'))).toBeNull()
  })

  test('a truncated PNG gives nothing instead of throwing', () => {
    expect(blackenPngInk(makePng([255, 255, 255, 255]).subarray(0, 30))).toBeNull()
  })
})

describe('chunk checks', () => {
  const [ihdr, idat, iend] = chunksOf(makePng([0, 0, 0, 255], 4, 2)) as [Buffer, Buffer, Buffer]
  const image = (raw: Buffer): Buffer => chunk('IDAT', deflateSync(raw))

  const refused: [string, Buffer][] = [
    ['a second, larger header', join([ihdr, header(12_000, 12_000), idat, iend])],
    ['a second header after the data', join([ihdr, idat, header(12_000, 12_000), iend])],
    ['a header that is not first', join([chunk('tEXt', Buffer.from('a')), ihdr, idat, iend])],
    ['palette colour', join([header(4, 2, { colour: 3 }), idat, iend])],
    ['grey', join([header(4, 2, { colour: 0 }), idat, iend])],
    ['16 bits', join([header(4, 2, { depth: 16 }), idat, iend])],
    ['interlaced', join([header(4, 2, { interlace: 1 }), idat, iend])],
    ['too wide', join([header(3001, 1), image(Buffer.alloc(3001 * 4 + 1)), iend])],
    ['more data than announced', join([ihdr, image(Buffer.alloc(5_000_000)), iend])],
    ['less data than announced', join([ihdr, image(Buffer.alloc(17)), iend])],
    ['no image data', join([ihdr, iend])],
    ['an unknown row filter', join([ihdr, image(Buffer.alloc(34, 9)), iend])],
    ['an unknown critical chunk', join([ihdr, chunk('ABCD', Buffer.alloc(1)), idat, iend])],
    ['no IEND', join([ihdr, idat])],
    ['data after IEND', Buffer.concat([join([ihdr, idat, iend]), header(12_000, 12_000)])],
    ['a chunk running past the end', join([ihdr, idat.subarray(0, idat.length - 6)])],
  ]

  test.each(refused)('refuses %s', (_name, png) => {
    expect(isAcceptablePng(png)).toBe(false)
    expect(blackenPngInk(png)).toBeNull()
  })

  test('takes the extra chunks and split image data browsers write', () => {
    const data = idat.subarray(8, idat.length - 4)
    const png = join([ihdr, chunk('sRGB', Buffer.alloc(1)), chunk('pHYs', Buffer.alloc(9)), chunk('eXIf', Buffer.alloc(4)), chunk('IDAT', data.subarray(0, 3)), chunk('IDAT', data.subarray(3)), iend])
    expect(isAcceptablePng(png)).toBe(true)
  })

  test('takes the largest canvas the form draws, and RGB', () => {
    expect(isAcceptablePng(makePng([0, 0, 0, 255], 2800, 1400))).toBe(true)
    expect(isAcceptablePng(join([header(4, 2, { colour: 2 }), image(Buffer.alloc(26)), iend]))).toBe(true)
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

  test('a header claiming a huge image gives nothing, nothing allocated', () => {
    expect(blackenPngInk(bombPng(60_000, 60_000))).toBeNull()
  })

  test('isAcceptablePng takes a normal signature and refuses oversized or malformed ones', () => {
    expect(isAcceptablePng(makePng([0, 0, 0, 255], 600, 200))).toBe(true)
    expect(isAcceptablePng(bombPng(60_000, 60_000))).toBe(false)
    expect(isAcceptablePng(bombPng(0, 10))).toBe(false)
    expect(isAcceptablePng(Buffer.from('not a png at all, just text'))).toBe(false)
    expect(isAcceptablePng(Buffer.alloc(0))).toBe(false)
  })
})
