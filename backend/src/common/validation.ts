// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import type { Context } from 'hono'
import { StatusCodes } from 'http-status-codes'

/** One validation problem, with the field it is about as a dotted path */
export type ValidationIssue = { path: string; message: string; code: string }

/** zod's issues as the API reports them: `path` joined with dots */
export function validationIssues(error: unknown): ValidationIssue[] {
  const issues = (error as { issues?: unknown } | undefined)?.issues
  if (!Array.isArray(issues)) {
    return []
  }

  return issues.map((issue: { path?: unknown; message?: unknown; code?: unknown }) => ({
    path: Array.isArray(issue?.path) ? issue.path.join('.') : '',
    message: typeof issue?.message === 'string' && issue.message ? issue.message : 'Invalid value',
    code: typeof issue?.code === 'string' && issue.code ? issue.code : 'invalid',
  }))
}

/**
 * The body of a 400 for a request zod refused.
 *
 * `message`, `requestId` and `errors` (one entry per field, see
 * ValidationIssue) are what clients read. `success` and `error` are what
 * @hono/zod-validator answers without a hook - zod's error with the issues
 * as a JSON string in `error.message` - and stay so a client written
 * against that keeps working.
 */
export function validationErrorBody(
  error: unknown,
  requestId?: string
): {
  success: false
  error: { name: string; message: string }
  message: string
  requestId?: string
  errors: ValidationIssue[]
} {
  const zodError = error as { name?: unknown; message?: unknown } | undefined
  return {
    success: false,
    error: {
      name: typeof zodError?.name === 'string' ? zodError.name : 'ZodError',
      message: typeof zodError?.message === 'string' ? zodError.message : '',
    },
    message: 'Validation error',
    ...(requestId ? { requestId } : {}),
    errors: validationIssues(error),
  }
}

/** Answers a refused request with validationErrorBody */
export function validationErrorResponse(c: Context, error: unknown): Response {
  const requestId = ((c as any).get?.('requestId') as string | undefined) || 'unknown'
  return c.json(validationErrorBody(error, requestId), StatusCodes.BAD_REQUEST)
}
