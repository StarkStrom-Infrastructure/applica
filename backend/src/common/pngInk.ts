// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { inflateSync, deflateSync } from 'node:zlib'

/**
 * Checks and repaints drawn signatures.
 *
 * Signatures drawn before the pen colour was fixed followed the page theme:
 * in dark mode they were stored white on a transparent background, which is
 * invisible on the white page of the application PDF. Recolouring happens
 * when the PDF is rendered, not in the database - the stored signature is
 * the evidence and stays untouched. Only the ink colour changes; the shape
 * of the line is not altered.
 *
 * Only what a browser canvas produces is accepted: 8 bits per channel, RGB
 * or RGBA, not interlaced. The PDF renderer only ever sees an image that was
 * decoded here and written anew.
 */

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/**
 * Largest signature accepted. A browser canvas of the form is far smaller;
 * the cap keeps a forged IHDR from making the PDF renderer allocate gigabytes.
 */
export const MAX_PNG_WIDTH = 3000
export const MAX_PNG_HEIGHT = 1500

type Chunk = { type: string; data: Buffer }

/** Every chunk up to IEND, which has to end the buffer */
function readChunks(png: Buffer): Chunk[] {
  if (!png.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    throw new Error('not a PNG')
  }

  const chunks: Chunk[] = []
  let offset = PNG_MAGIC.length

  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset)
    const type = png.toString('latin1', offset + 4, offset + 8)
    const start = offset + 8
    const end = start + length

    if (!/^[A-Za-z]{4}$/.test(type) || end + 4 > png.length) {
      throw new Error('broken PNG chunk')
    }

    chunks.push({ type, data: png.subarray(start, end) })
    offset = end + 4 // skip the CRC

    if (type === 'IEND') {
      if (offset !== png.length) throw new Error('data after IEND')
      return chunks
    }
  }

  throw new Error('PNG ends without IEND')
}

type Decoded = { ihdr: Buffer; width: number; height: number; bpp: number; raw: Buffer }

/**
 * Walks all chunks and inflates the image data, never beyond the size the
 * header announces. Throws on anything a canvas would not write: the PDF
 * library reads every header chunk it finds, so one look at the first is
 * not enough.
 */
function decode(png: Buffer): Decoded {
  const chunks = readChunks(png)

  const header = chunks[0]!
  if (header.type !== 'IHDR' || header.data.length !== 13) {
    throw new Error('IHDR is not first')
  }
  // Upper case first letter = critical chunk: it changes what the image is
  if (chunks.slice(1).some((c) => c.type[0] === c.type[0]!.toUpperCase() && !['IDAT', 'IEND', 'PLTE'].includes(c.type))) {
    throw new Error('unexpected critical chunk')
  }

  const width = header.data.readUInt32BE(0)
  const height = header.data.readUInt32BE(4)
  if (width === 0 || height === 0 || width > MAX_PNG_WIDTH || height > MAX_PNG_HEIGHT) {
    throw new Error('dimensions out of range')
  }
  const bitDepth = header.data.readUInt8(8)
  const colorType = header.data.readUInt8(9)
  // compression, filter method, interlace: 0 is the only supported value
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2) || header.data.subarray(10).some((b) => b !== 0)) {
    throw new Error('unsupported pixel format')
  }

  const bpp = colorType === 6 ? 4 : 3
  const stride = width * bpp + 1
  const expected = stride * height
  const raw = inflateSync(Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data)), {
    maxOutputLength: expected,
  })
  if (raw.length !== expected) {
    throw new Error('image data does not match the header')
  }
  for (let y = 0; y < height; y++) {
    if (raw[y * stride]! > 4) throw new Error('unknown PNG row filter')
  }

  return { ihdr: header.data, width, height, bpp, raw }
}

/** A complete, well-formed signature image within the size caps? */
export function isAcceptablePng(png: Buffer): boolean {
  try {
    decode(png)
    return true
  } catch {
    return false
  }
}

const CRC_TABLE = ((): Uint32Array => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (const byte of buf) {
    c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function writeChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(typeAndData), 0)
  return Buffer.concat([length, typeAndData, crc])
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

/** Undoes the per-row filters, giving raw pixel rows */
function unfilter(raw: Buffer, width: number, height: number, bpp: number): Buffer {
  const rowBytes = width * bpp
  const out = Buffer.alloc(rowBytes * height)

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (rowBytes + 1)]
    const inStart = y * (rowBytes + 1) + 1
    const outStart = y * rowBytes
    const prevStart = outStart - rowBytes

    for (let x = 0; x < rowBytes; x++) {
      const value = raw[inStart + x]!
      const left = x >= bpp ? out[outStart + x - bpp]! : 0
      const up = y > 0 ? out[prevStart + x]! : 0
      const upLeft = y > 0 && x >= bpp ? out[prevStart + x - bpp]! : 0

      let restored: number
      switch (filter) {
        case 0:
          restored = value
          break
        case 1:
          restored = value + left
          break
        case 2:
          restored = value + up
          break
        case 3:
          restored = value + ((left + up) >> 1)
          break
        default: // 4, decode() refuses anything higher
          restored = value + paeth(left, up, upLeft)
          break
      }

      out[outStart + x] = restored & 0xff
    }
  }

  return out
}

/** The signature with black ink, or null if the image is not acceptable */
export function blackenPngInk(png: Buffer): Buffer | null {
  try {
    const { ihdr, width, height, bpp, raw } = decode(png)
    const pixels = unfilter(raw, width, height, bpp)

    // Red, green and blue to zero; alpha, and so the shape, untouched
    for (let i = 0; i < pixels.length; i += bpp) {
      pixels[i] = 0
      pixels[i + 1] = 0
      pixels[i + 2] = 0
    }

    // Write back with no filtering - simplest, and these images are small
    const rowBytes = width * bpp
    const filtered = Buffer.alloc((rowBytes + 1) * height)
    for (let y = 0; y < height; y++) {
      filtered[y * (rowBytes + 1)] = 0
      pixels.copy(filtered, y * (rowBytes + 1) + 1, y * rowBytes, (y + 1) * rowBytes)
    }

    return Buffer.concat([
      PNG_MAGIC,
      writeChunk('IHDR', ihdr),
      writeChunk('IDAT', deflateSync(filtered)),
      writeChunk('IEND', Buffer.alloc(0)),
    ])
  } catch {
    return null
  }
}
