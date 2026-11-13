import { initConfig } from './config'

/**
 * Imported first by index.ts, before any module that reads its settings at
 * load time (ldap, db, mail): a bad environment ends here with a readable
 * list of variable names instead of a stack trace from one of them.
 */
export const configWarnings = initConfig()
