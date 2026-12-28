// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/** Display values of the club, from GET /api/public/settings (the backend is the one source) */
export type PublicSettings = {
  appName: string
  orgName: string
  orgShortName: string
  orgAddress: string | null
  orgMailDomain: string | null
  creditorId: string | null
  creditorName: string
  mandatePrefix: string
  statutesUrl: string | null
  /** SLACK_BOT_TOKEN is set: the board's Slack comparison exists */
  slackEnabled: boolean
  /** Only when the backend has ORG_LOGO_PATH set */
  logoUrl?: string
}

/** Shown when the backend cannot be reached; no club-specific values */
export const DEFAULT_PUBLIC_SETTINGS: PublicSettings = {
  appName: 'Applica',
  orgName: '',
  orgShortName: '',
  orgAddress: null,
  orgMailDomain: null,
  creditorId: null,
  creditorName: '',
  mandatePrefix: 'MANDATE',
  statutesUrl: null,
  slackEnabled: false,
}

/** Loaded once by plugins/publicSettings.ts (on the server, then handed to the browser) */
export function usePublicSettings(): { settings: Ref<PublicSettings>; statutesUrl: ComputedRef<string | null> } {
  const settings = useState<PublicSettings>('publicSettings', () => ({ ...DEFAULT_PUBLIC_SETTINGS }))
  // NUXT_PUBLIC_STATUTES_URL is deprecated; the backend's STATUTES_URL wins
  const statutesUrl = computed(() => settings.value.statutesUrl || useRuntimeConfig().public.statutesUrl || null)
  return { settings, statutesUrl }
}
