import { describe, expect, test } from 'bun:test'
import { DECLARATIONS, DECLARATIONS_VERSION, declarationBody, declarationSetFor } from '../declarations'

describe('versioned declarations', () => {
  test('an application of 2026-01 gets the texts it accepted, without the publication consent', () => {
    const set = declarationSetFor('2026-01')
    expect(set.order).toEqual(['statutes', 'sepa', 'nda', 'privacy'])
    expect(set.items.publication).toBeUndefined()
    expect(set.items.privacy?.body).not.toBe(DECLARATIONS.privacy.body)
  })

  test('2026-11 keeps its wording after the 2026-11b change', () => {
    const set = declarationSetFor('2026-11')
    expect(set.items.statutes?.body).toContain('dreimonatigen Probezeit')
    expect(set.items.statutes?.body).not.toBe(DECLARATIONS.statutes.body)
  })

  test('the current version is not in the archive and has the current texts', () => {
    expect(DECLARATIONS_VERSION).toBe('2026-11c')
    expect(DECLARATIONS.privacy.body).toContain('löschen das Protokoll nach 24 Monaten')
    expect(declarationSetFor('2026-11b').items.privacy?.body).not.toContain('Protokoll')
    expect(declarationSetFor(DECLARATIONS_VERSION).items).toBe(DECLARATIONS)
    expect(DECLARATIONS.statutes.body).toContain('Fassung vom 09.04.2021')
    expect(DECLARATIONS.sepa.body).toContain('wiederkehrende Zahlungen')
  })

  test('unknown or missing versions fall back to the current texts', () => {
    expect(declarationSetFor(null).items).toBe(DECLARATIONS)
    expect(declarationSetFor('1999-01').items).toBe(DECLARATIONS)
  })

  test('the name blank is filled from the chosen version', () => {
    expect(declarationBody('nda', 'Nora Muster', declarationSetFor('2026-01'))).toContain('Ich, Nora Muster,')
  })
})
