// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
// The public application form links the club's privacy policy, which the
// privacy notice refers to. In production a missing NUXT_PUBLIC_PRIVACY_URL
// stops the server at start instead of serving a form without the link
// (it is a runtime variable, so the image build cannot check it).
export default defineNitroPlugin(() => {
  if (process.env.NODE_ENV !== 'production') return
  const { privacyUrl } = useRuntimeConfig().public
  if (!privacyUrl) {
    throw new Error('NUXT_PUBLIC_PRIVACY_URL (PRIVACY_URL in docker-compose) is required in production')
  }
})
