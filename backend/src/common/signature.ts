// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { z } from 'zod'
import { isAcceptablePng } from './pngInk'

/**
 * A drawn signature as produced by FormSignaturePad: a PNG data URL, limited
 * in size so a single record can't fill the database. Shared by the
 * membership application and the instruction acknowledgements.
 */
export const signatureDataUrl = z
  .string()
  .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/, 'Signature must be a PNG data URL')
  .max(500_000, 'Signature is too large')
  .refine(
    // The length again: zod runs this check even when max() has failed
    (v) => v.length <= 500_000 && isAcceptablePng(Buffer.from(v.slice('data:image/png;base64,'.length), 'base64')),
    'Signature is not a valid PNG of acceptable size'
  )

/** Place of signing, as the application form asks for it */
export const signedPlace = z.string().trim().min(1, 'Place required').max(255)
