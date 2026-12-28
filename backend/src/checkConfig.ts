// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { initConfig } from './config'
import { initLegalTexts, LegalTextsError } from './common/declarations'

/**
 * Imported first by index.ts, before any module that reads its settings at
 * load time (ldap, db, mail): a bad environment ends here with a readable
 * list of variable names instead of a stack trace from one of them.
 */
export const configWarnings = initConfig()

// Same for the club's legal texts: invalid files end here with the file and the problem
try {
  const texts = initLegalTexts()
  console.log(JSON.stringify({ timestamp: new Date().toISOString(), level: 'info', message: 'Legal texts loaded', version: texts.version, archived: Object.keys(texts.archive), source: texts.source ?? 'built-in samples' }))
} catch (err) {
  if (!(err instanceof LegalTextsError)) throw err
  console.error(JSON.stringify({ timestamp: new Date().toISOString(), level: 'error', message: `Legal texts invalid: ${err.message}` }))
  process.exit(1)
}
