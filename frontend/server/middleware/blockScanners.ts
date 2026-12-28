// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
// Bots constantly probe for PHP/CMS endpoints we don't have (wp-login.php,
// xmlrpc.php, .env, etc). Letting those fall through to Nuxt's SSR error page
// hits a pinia hydration bug there and turns a harmless 404 into a 500.
// Short-circuit them here, before any Vue rendering happens.
const SCANNER_PATTERN = /\.(php\d?|asp|aspx|jsp|cgi)$|\/(wp-admin|wp-login|wp-content|wp-includes|xmlrpc\.php|\.env|\.git|phpmyadmin|administrator)(\/|$)/i

export default defineEventHandler((event) => {
  const path = event.path || event.node.req.url || ''

  if (SCANNER_PATTERN.test(path)) {
    setResponseStatus(event, 404)
    return 'Not Found'
  }
})
