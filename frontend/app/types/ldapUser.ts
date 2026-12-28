// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
export type LdapUser = {
  dn: string
  uid: string
  mail: string
  givenName: string
  sn: string
  cn: string
  objectClass?: string[]
  mailEnabled?: boolean
  mobile?: string
  gecos?: string
  homeDirectory?: string
  loginShell?: string
  uidNumber?: string
  gidNumber?: string
  membership?: 'exited' | 'orphan'
  membershipEndDate?: string | null
}
