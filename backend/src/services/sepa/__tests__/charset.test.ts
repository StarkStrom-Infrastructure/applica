import { describe, expect, test } from 'bun:test'
import { escapeXml, isValidSepaIdentifier, toSepaIdentifier, toSepaText } from '../charset'

describe('toSepaText', () => {
  test('umlauts and sharp s', () => {
    expect(toSepaText('äöüÄÖÜß', 70)).toBe('aeoeueAeOeUess')
  })
  test('strips diacritics via NFD, also from decomposed input', () => {
    expect(toSepaText('Café Crème Åse Ñandú', 70)).toBe('Cafe Creme Ase Nandu')
    expect(toSepaText('Zoe\u0308 a\u0308', 70)).toBe('Zoe ae')
  })
  test('replaces disallowed characters with space and collapses', () => {
    expect(toSepaText('  a & b   €  c_d  ', 70)).toBe('a b c d')
  })
  test('keeps the allowed punctuation', () => {
    expect(toSepaText("/-?:().,'+ 09", 70)).toBe("/-?:().,'+ 09")
  })
  test('truncates and trims', () => {
    expect(toSepaText('abc def', 4)).toBe('abc')
    expect(toSepaText('x'.repeat(80), 70)).toHaveLength(70)
  })
})

describe('identifiers', () => {
  test('sanitiser', () => {
    expect(toSepaIdentifier('BV 2027_1')).toBe('BV-2027-1')
    expect(toSepaIdentifier('/a//b/')).toBe('a/b')
    expect(toSepaIdentifier('Müller1')).toBe('Mueller1')
    expect(toSepaIdentifier('x'.repeat(40))).toHaveLength(35)
    expect(toSepaIdentifier(`${'x'.repeat(34)}/y`)).toBe('x'.repeat(34))
  })
  test('validator', () => {
    expect(isValidSepaIdentifier('EXAMPLECLUB1234')).toBe(true)
    for (const bad of ['', ' a', 'a b', '/a', 'a/', 'a//b', 'ä', 'x'.repeat(36)]) {
      expect(isValidSepaIdentifier(bad)).toBe(false)
    }
  })
})

describe('escapeXml', () => {
  test('escapes the five characters', () => {
    expect(escapeXml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&apos;')
  })
})
