// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { UpdateMember } from '../../models/member'
import { validationErrorBody, validationErrorResponse, validationIssues } from '../validation'

/** The member update route's validation, without the database behind it */
function updateApp(): Hono {
  const app = new Hono()
  app.put(
    '/members/:id',
    zValidator('json', UpdateMember, (result, c) => (result.success ? undefined : validationErrorResponse(c, result.error))),
    (c) => c.json({ ok: true })
  )
  return app
}

async function put(body: Record<string, unknown>): Promise<{ status: number; json: any }> {
  const response = await updateApp().request('/members/1', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: response.status, json: await response.json() }
}

describe('validationIssues', () => {
  test('joins the path with dots and keeps message and code', () => {
    const parsed = UpdateMember.safeParse({ phoneMobile: '0151 1234567' })
    expect(parsed.success).toBe(false)
    expect(validationIssues(parsed.error)).toEqual([
      { path: 'phoneMobile', message: 'Invalid phone format. Use international format like +49 or +44', code: 'custom' },
    ])
  })

  test('is empty for anything that is not a zod error', () => {
    expect(validationIssues(undefined)).toEqual([])
    expect(validationIssues(new Error('boom'))).toEqual([])
  })
})

describe('PUT /members/:id refused by validation', () => {
  // An IBAN change on an imported member whose phone number has no country code
  test('names every field it refuses', async () => {
    const { status, json } = await put({
      firstName: 'Erika',
      phoneMobile: '0151 1234567',
      emailPrivate: 'not-an-address',
      iban: 'DE89 **** 3000',
    })

    expect(status).toBe(400)
    expect(json.message).toBe('Validation error')
    expect(json.errors.map((e: { path: string }) => e.path)).toEqual(['phoneMobile', 'emailPrivate', 'iban'])
  })

  test('still carries what the validator answered before, for older clients', async () => {
    const { json } = await put({ phoneMobile: '0151 1234567' })

    expect(json.success).toBe(false)
    expect(json.error.name).toBe('ZodError')
    expect(JSON.parse(json.error.message)[0].path).toEqual(['phoneMobile'])
  })

  test('leaves the signature date optional, so imported members stay editable', async () => {
    const { status } = await put({
      firstName: 'Erika',
      membershipStartDate: '2024-10-01',
      applicationSignatureDate: null,
      applicationSignaturePlace: null,
      phoneMobile: '+49 151 1234567',
      iban: 'DE89370400440532013000',
    })

    expect(status).toBe(200)
  })
})

describe('validationErrorBody', () => {
  test('only names a request id it was given', () => {
    expect(validationErrorBody(undefined)).not.toHaveProperty('requestId')
    expect(validationErrorBody(undefined, 'abc').requestId).toBe('abc')
  })
})
