// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { getConfig } from '../config'
import sampleTexts from '../i18n/locales/de/declarations.json'

/**
 * The declarations of the paper membership application, word for word.
 *
 * The texts belong to the club, not to the software. The operator supplies
 * them in a directory (`LEGAL_TEXTS_DIR`, docs/4-configuration.md):
 *
 *   <dir>/declarations.json                  current version (has its "version")
 *   <dir>/declarations-archive/<version>.json  every earlier version
 *
 * Without `LEGAL_TEXTS_DIR` the built-in SAMPLE texts for the fictional
 * "Musterverein e.V." (`i18n/locales/de/declarations.json`) are used; the
 * backend refuses to start with them in production. A real club's files serve
 * as reference in `docs/examples/legal-texts/`.
 *
 * The files are read and validated once (`initLegalTexts()` at startup, else
 * on first use). The public form renders exactly the current text next to its
 * checkboxes; the application PDF prints exactly the text of the version its
 * applicant accepted (`declarationSetFor`), so the PDF stays evidence of what
 * was agreed. A version that has been used by an application is immutable:
 * a change means a new version id and the old file moves to the archive.
 */

export type DeclarationKey = 'statutes' | 'sepa' | 'nda' | 'privacy' | 'publication'

const KEYS = ['statutes', 'sepa', 'nda', 'privacy', 'publication'] as const

/** Optional and unticked by default: the club may not require it (Art. 7 Abs. 4 DSGVO) */
export const OPTIONAL_DECLARATIONS: readonly DeclarationKey[] = ['publication']

export type Declaration = {
  /** Heading as the paper form has it */
  title: string
  /** The declaration itself, word for word. `{name}` is the blank of the paper form. */
  body: string
  /** What the applicant ticks */
  confirmation: string
}

export type DeclarationSet = { order: DeclarationKey[]; items: Partial<Record<DeclarationKey, Declaration>> }

const declarationSchema = z.object({
  title: z.string().min(1),
  body: z.string().min(1),
  confirmation: z.string().min(1),
})

const setShape = {
  order: z.array(z.enum(KEYS)).min(1),
  items: z.object({
    statutes: declarationSchema.optional(),
    sepa: declarationSchema.optional(),
    nda: declarationSchema.optional(),
    privacy: declarationSchema.optional(),
    publication: declarationSchema.optional(),
  }),
}

const withConsistentOrder = (set: { order: DeclarationKey[]; items: Partial<Record<DeclarationKey, unknown>> }, ctx: z.RefinementCtx): void => {
  if (new Set(set.order).size !== set.order.length) ctx.addIssue({ code: 'custom', message: 'order lists a declaration twice' })
  for (const key of set.order) {
    if (!set.items[key]) ctx.addIssue({ code: 'custom', message: `order names "${key}" but items has no such declaration` })
  }
}

const versionId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/, 'must be 1-20 characters of letters, digits, ".", "_" or "-" (it is stored in a varchar(20))')

const currentSchema = z
  .object({
    version: versionId,
    privacyNote: z.string().min(1),
    // Versions whose stored publication consent was given bundled with the mandatory declarations: to be re-confirmed (Art. 7 Abs. 4 DSGVO)
    reconfirmPublication: z.array(versionId).default([]),
    ...setShape,
  }).superRefine(withConsistentOrder)
const archiveSchema = z
  .object({ version: versionId.optional(), privacyNote: z.string().optional(), ...setShape })
  .superRefine(withConsistentOrder)

export type LegalTexts = {
  version: string
  privacyNote: string
  reconfirmPublication: string[]
  order: DeclarationKey[]
  items: Record<DeclarationKey, Declaration>
  /** Earlier versions by id */
  archive: Record<string, DeclarationSet>
  /** Directory the texts came from, null for the built-in samples */
  source: string | null
}

export class LegalTextsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LegalTextsError'
  }
}

/** An application carries a declarations version that this installation has no texts for */
export class UnknownDeclarationsVersionError extends Error {
  constructor(readonly version: string) {
    super(`No legal texts for declarations version "${version}"; add declarations-archive/${version}.json to LEGAL_TEXTS_DIR`)
    this.name = 'UnknownDeclarationsVersionError'
  }
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (err) {
    throw new LegalTextsError(`${path}: ${err instanceof SyntaxError ? `invalid JSON (${err.message})` : 'cannot be read'}`)
  }
}

function parse<T>(schema: z.ZodType<T>, data: unknown, path: string): T {
  const result = schema.safeParse(data)
  if (result.success) return result.data
  const problems = result.error.issues.map((i) => `${i.path.join('.') || '(file)'} ${i.message}`).join('; ')
  throw new LegalTextsError(`${path}: ${problems}`)
}

const complete = (items: Partial<Record<DeclarationKey, Declaration>>, path: string): Record<DeclarationKey, Declaration> => {
  // The form and the consent flags need all five; a club that does not use one
  // still says so explicitly by writing its own text for it
  const missing = KEYS.filter((k) => !items[k])
  if (missing.length > 0) throw new LegalTextsError(`${path}: items lacks ${missing.join(', ')}`)
  return items as Record<DeclarationKey, Declaration>
}

/** Reads and validates a directory; throws LegalTextsError naming the file and the problem */
export function loadLegalTextsFrom(dir: string): LegalTexts {
  const currentPath = join(dir, 'declarations.json')
  if (!existsSync(currentPath)) throw new LegalTextsError(`${currentPath}: not found (LEGAL_TEXTS_DIR must contain declarations.json)`)
  const current = parse(currentSchema, readJson(currentPath), currentPath)

  const archive: Record<string, DeclarationSet> = {}
  const archiveDir = join(dir, 'declarations-archive')
  if (existsSync(archiveDir)) {
    for (const file of readdirSync(archiveDir).filter((f) => f.endsWith('.json')).sort()) {
      const path = join(archiveDir, file)
      const id = basename(file, '.json')
      const set = parse(archiveSchema, readJson(path), path)
      if (set.version !== undefined && set.version !== id) throw new LegalTextsError(`${path}: version "${set.version}" does not match the file name`)
      if (id === current.version) throw new LegalTextsError(`${path}: the current version ${id} must not also be archived`)
      archive[id] = { order: set.order, items: set.items }
    }
  }

  return {
    version: current.version,
    privacyNote: current.privacyNote,
    reconfirmPublication: current.reconfirmPublication,
    order: current.order,
    items: complete(current.items, currentPath),
    archive,
    source: dir,
  }
}

function loadSamples(): LegalTexts {
  const path = 'i18n/locales/de/declarations.json'
  const sample = parse(currentSchema, sampleTexts, path)
  return { version: sample.version, privacyNote: sample.privacyNote, reconfirmPublication: sample.reconfirmPublication, order: sample.order, items: complete(sample.items, path), archive: {}, source: null }
}

let loaded: LegalTexts | null = null

/** Loads (once) and returns the texts of this process: LEGAL_TEXTS_DIR, else the samples */
export function initLegalTexts(): LegalTexts {
  if (!loaded) {
    const dir = getConfig().legalTextsDir
    loaded = dir ? loadLegalTextsFrom(dir) : loadSamples()
  }
  return loaded
}

/** Forget the loaded texts; the next use reads LEGAL_TEXTS_DIR again (tests) */
export function resetLegalTexts(): void {
  loaded = null
}

/** Current texts, as the public form shows them */
export const currentLegalTexts = (): LegalTexts => initLegalTexts()

/**
 * The texts an application with this version accepted.
 *
 * - `null`/`undefined` (applications from before versions were stored): the
 *   current texts, as always.
 * - A version this installation has no file for: throws
 *   UnknownDeclarationsVersionError. Falling back to the current texts would
 *   make the PDF claim wording the applicant never saw.
 */
export function declarationSetFor(version: string | null | undefined): DeclarationSet {
  const texts = initLegalTexts()
  if (!version || version === texts.version) return { order: texts.order, items: texts.items }
  const archived = texts.archive[version]
  if (!archived) throw new UnknownDeclarationsVersionError(version)
  return archived
}

/** Fills the blank of the non-disclosure declaration with the applicant's name */
export function declarationBody(key: DeclarationKey, name: string, set: DeclarationSet = declarationSetFor(null)): string {
  return (set.items[key]?.body ?? '').replace('{name}', name || '__________')
}

/** Versions stored with applications that the loaded texts cannot print */
export function missingVersions(used: Iterable<string>): string[] {
  const texts = initLegalTexts()
  return [...new Set(used)].filter((v) => v !== texts.version && !texts.archive[v]).sort()
}

/**
 * A stored publication consent that must be given again: it carries no text
 * version (from before versions were stored) or one listed in the current
 * file's `reconfirmPublication`. It is not treated as valid until then.
 */
export function publicationNeedsReconfirm(consentAt: Date | string | null | undefined, version: string | null | undefined): boolean {
  if (!consentAt) return false
  return !version || initLegalTexts().reconfirmPublication.includes(version)
}
