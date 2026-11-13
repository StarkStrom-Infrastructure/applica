import { Hono } from 'hono'
import { getConfig } from '../config'

export const app = new Hono()

/**
 * Display values of the club this instance runs for. The one place the
 * frontend learns them from; public and cacheable, so it carries nothing
 * but what the application form and the PDFs show anyway.
 */
export const publicSettings = () => {
  const { org, sepa } = getConfig()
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
  }
}

app.get('/public/settings', (c) => {
  c.header('Cache-Control', 'public, max-age=300')
  return c.json(publicSettings())
})
