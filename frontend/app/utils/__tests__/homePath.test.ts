import { describe, expect, test } from 'bun:test'
import { homePathFor, MY_DATA_PATH } from '../homePath'

describe('homePathFor', () => {
  test('a member lands on their own data', () => {
    expect(homePathFor({ role: 'member' })).toBe(MY_DATA_PATH)
  })

  test('portal users and nobody-yet go to the members page', () => {
    expect(homePathFor({})).toBe('/members')
    expect(homePathFor(null)).toBe('/members')
  })
})
