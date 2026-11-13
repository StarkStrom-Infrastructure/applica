import declarationsDe from '../i18n/locales/de/declarations.json'
import declarations202601 from '../i18n/locales/de/declarations-archive/2026-01.json'
import declarations202611 from '../i18n/locales/de/declarations-archive/2026-11.json'
import declarations202611b from '../i18n/locales/de/declarations-archive/2026-11b.json'

/**
 * The declarations of the paper membership application, word for word.
 *
 * The texts themselves live in `i18n/locales/de/declarations.json` - German
 * content belongs with the other German content, and the spell checker skips
 * that directory, since it only knows English.
 *
 * This is the one place they exist: the public form renders exactly this
 * text next to its checkboxes, and the application PDF prints exactly this
 * text next to the timestamp at which it was accepted. If the two could
 * drift apart, the PDF would no longer be evidence of what the applicant
 * actually agreed to.
 *
 * `DECLARATIONS_VERSION` is stored with every application, so a later change
 * to the wording does not silently rewrite what older applicants accepted.
 * Raise it whenever a text changes and copy the previous file to
 * `declarations-archive/<old version>.json`: the PDF of an application prints
 * the texts of its own version (`declarationSetFor`). 2026-11: new privacy
 * notice, separate optional publication consent. 2026-11b: statutes edition,
 * probation per § 4, §§ 6/7 notes, recurring SEPA debits, competitions. 2026-11c: audit log in the privacy notice.
 */

export const DECLARATIONS_VERSION = '2026-11c'

export type DeclarationKey = 'statutes' | 'sepa' | 'nda' | 'privacy' | 'publication'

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

export const DECLARATIONS: Record<DeclarationKey, Declaration> = declarationsDe.items

/** The order in which the paper form has them */
export const DECLARATION_ORDER = declarationsDe.order as DeclarationKey[]

/** General note from the head of the paper form */
export const PRIVACY_NOTE = declarationsDe.privacyNote

export type DeclarationSet = { order: DeclarationKey[]; items: Partial<Record<DeclarationKey, Declaration>> }

const ARCHIVE: Record<string, DeclarationSet> = {
  '2026-01': { order: declarations202601.order as DeclarationKey[], items: declarations202601.items },
  '2026-11': { order: declarations202611.order as DeclarationKey[], items: declarations202611.items },
  '2026-11b': { order: declarations202611b.order as DeclarationKey[], items: declarations202611b.items },
}

/**
 * The texts an application with this version accepted. Unknown or missing
 * versions get the current texts, as before versions were archived.
 */
export function declarationSetFor(version: string | null | undefined): DeclarationSet {
  return (version && ARCHIVE[version]) || { order: DECLARATION_ORDER, items: DECLARATIONS }
}

/** Fills the blank of the non-disclosure declaration with the applicant's name */
export function declarationBody(key: DeclarationKey, name: string, set: DeclarationSet = declarationSetFor(DECLARATIONS_VERSION)): string {
  return (set.items[key]?.body ?? '').replace('{name}', name || '__________')
}
