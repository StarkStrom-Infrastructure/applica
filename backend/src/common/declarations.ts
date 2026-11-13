import declarationsDe from '../i18n/locales/de/declarations.json'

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
 * Raise it whenever a text changes (2026-11: new privacy notice, separate
 * optional publication consent).
 */

export const DECLARATIONS_VERSION = '2026-11'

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

/** Fills the blank of the non-disclosure declaration with the applicant's name */
export function declarationBody(key: DeclarationKey, name: string): string {
  return DECLARATIONS[key].body.replace('{name}', name || '__________')
}
