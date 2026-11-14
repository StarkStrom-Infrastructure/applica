import { describe, expect, test } from 'bun:test'
import { duplicateReasonKey } from '../memberImport'

describe('duplicateReasonKey', () => {
  test('names the i18n key per kind and criterion', () => {
    expect(duplicateReasonKey({ kind: 'existing', by: 'email' })).toBe('existingEmail')
    expect(duplicateReasonKey({ kind: 'existing', by: 'name_birth_date' })).toBe('existingName')
    expect(duplicateReasonKey({ kind: 'file', row: 3, by: 'email' })).toBe('fileEmail')
    expect(duplicateReasonKey({ kind: 'file', row: 3, by: 'name_birth_date' })).toBe('fileName')
  })
})
