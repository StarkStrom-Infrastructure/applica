import { inflateSync, deflateSync } from 'node:zlib'
import { logger } from './logger'

/**
 * Repaints the visible pixels of a PNG black, keeping transparency as it is.
 *
 * Signatures drawn before the pen colour was fixed followed the page theme:
 * in dark mode they were stored white on a transparent background, which is
 * invisible on the white page of the application PDF. Recolouring happens
 * when the PDF is rendered, not in the database - the stored signature is
 * the evidence and stays untouched. Only the ink colour changes; the shape
 * of the line is not altered.
 *
 * Handles what a browser canvas produces: 8 bits per channel, RGB or RGBA,
 * not interlaced. Anything else is returned unchanged.
 */

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/**
 * Largest signature accepted. A browser canvas of the form is far smaller;
 * the cap keeps a forged IHDR from making the PDF renderer allocate gigabytes.
 */
export const MAX_PNG_WIDTH = 3000
export const MAX_PNG_HEIGHT = 1500

/**
 * Is this a PNG with a sane header? Checks the signature, that IHDR comes
 * first and that the dimensions are within the caps. Nothing is decoded.
 */
export function isAcceptablePng(png: Buffer): boolean {
  if (png.length < PNG_MAGIC.length + 8 + 13 || !png.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    return false
  }

  const ihdrAt = PNG_MAGIC.length
  if (png.readUInt32BE(ihdrAt) !== 13 || png.toString('ascii', ihdrAt + 4, ihdrAt + 8) !== 'IHDR') {
    return false
  }

  const width = png.readUInt32BE(ihdrAt + 8)
  const height = png.readUInt32BE(ihdrAt + 12)
  return width > 0 && height > 0 && width <= MAX_PNG_WIDTH && height <= MAX_PNG_HEIGHT
}

type Chunk = { type: string; data: Buffer }

function readChunks(png: Buffer): Chunk[] {
  const chunks: Chunk[] = []
  let offset = PNG_MAGIC.length

  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset)
    const type = png.toString('ascii', offset + 4, offset + 8)
    const start = offset + 8
    const end = start + length

    if (end + 4 > png.length) {
      throw new Error('PNG chunk runs past the end of the buffer')
    }

    chunks.push({ type, data: png.subarray(start, end) })
    offset = end + 4 // skip the CRC
  }

  return chunks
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
        case 4:
          restored = value + paeth(left, up, upLeft)
          break
        default:
          throw new Error(`Unknown PNG row filter ${filter}`)
      }

      out[outStart + x] = restored & 0xff
    }
  }

  return out
}

export function blackenPngInk(png: Buffer): Buffer {
  try {
    if (!png.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
      return png
    }

    const chunks = readChunks(png)
    const ihdr = chunks.find((c) => c.type === 'IHDR')
    if (!ihdr) {
      return png
    }

    const width = ihdr.data.readUInt32BE(0)
    const height = ihdr.data.readUInt32BE(4)
    if (width === 0 || height === 0 || width > MAX_PNG_WIDTH || height > MAX_PNG_HEIGHT) {
      return png
    }
    const bitDepth = ihdr.data.readUInt8(8)
    const colorType = ihdr.data.readUInt8(9)
    const interlace = ihdr.data.readUInt8(12)

    // Only what a canvas writes; anything else is left alone
    if (bitDepth !== 8 || interlace !== 0 || (colorType !== 6 && colorType !== 2)) {
      return png
    }

    const bpp = colorType === 6 ? 4 : 3
    const idat = Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data))
    if (idat.length === 0) {
      return png
    }

    // Never inflate to more than the header promises
    const expected = (width * bpp + 1) * height
    const pixels = unfilter(inflateSync(idat, { maxOutputLength: expected }), width, height, bpp)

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
      writeChunk('IHDR', ihdr.data),
      writeChunk('IDAT', deflateSync(filtered)),
      writeChunk('IEND', Buffer.alloc(0)),
    ])
  } catch (err) {
    // Better a signature in its original colour than no document at all
    logger.warn('Signature could not be recoloured, using it as it is', { err: String(err) })
    return png
  }
}
