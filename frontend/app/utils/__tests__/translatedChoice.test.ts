import { describe, expect, test } from 'bun:test'
import { translateChoice } from '../translatedChoice'

const de = [{ key: 'other', value: 'Sonstige' }]
const en = [{ key: 'other', value: 'Other' }]

describe('translateChoice', () => {
  test('follows a language switch', () => {
    expect(translateChoice('Sonstige', de, en)).toBe('Other')
    expect(translateChoice('', de, en)).toBe('')
  })
})
