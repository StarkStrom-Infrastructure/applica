// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { Hono } from 'hono'
import { createHash } from 'node:crypto'
import { getConfig } from '../config'

export const app = new Hono()

/**
 * Display values of the club this instance runs for. The one place the
 * frontend learns them from; public and cacheable, so it carries nothing
 * but what the application form and the PDFs show anyway.
 */
export const publicSettings = () => {
  const { org, sepa, http, slack } = getConfig()
  return {
    appName: org.appName,
    orgName: org.name,
    orgShortName: org.shortName,
    orgAddress: org.address ?? null,
    orgMailDomain: org.mailDomain ?? null,
    creditorId: sepa.creditorId ?? null,
    creditorName: sepa.creditorName,
    mandatePrefix: sepa.mandatePrefix,
    statutesUrl: org.statutesUrl ?? null,
    // Only whether the board's Slack page exists; nothing of the configuration
    slackEnabled: slack !== null,
    ...(org.logo ? { logoUrl: `${http.publicApiBaseUrl}/public/logo` } : {}),
  }
}

app.get('/public/settings', (c) => {
  c.header('Cache-Control', 'public, max-age=300')
  return c.json(publicSettings())
})

/** The club's logo (ORG_LOGO_PATH): public like the settings, revalidated by ETag */
app.get('/public/logo', async (c) => {
  const { logo } = getConfig().org
  if (!logo) return c.notFound()
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await Bun.file(logo.path).arrayBuffer())
  } catch {
    return c.notFound()
  }
  const etag = `"${createHash('sha1').update(bytes).digest('hex')}"`
  c.header('Cache-Control', 'public, max-age=300')
  c.header('ETag', etag)
  if (c.req.header('if-none-match') === etag) return c.body(null, 304)
  c.header('Content-Type', logo.type)
  c.header('X-Content-Type-Options', 'nosniff')
  return c.body(bytes as Uint8Array<ArrayBuffer>)
})
