// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { z } from 'zod'

/**
 * LDAP User attributes that can be read from LDAP
 */
export const LdapUserSchema = z.object({
  dn: z.string().describe('Distinguished Name'),
  uid: z.string().describe('Username - NOT editable'),
  mail: z.string().min(3).refine((val) => val.includes('@'), 'Invalid email'),
  givenName: z.string(),
  sn: z.string().describe('Surname'),
  cn: z.string().describe('Common Name'),
  objectClass: z.array(z.string()).optional(),
  mailEnabled: z.boolean().optional(),
  mobile: z.string().optional(),
  gecos: z.string().optional(),
  homeDirectory: z.string().optional(),
  loginShell: z.string().optional(),
  uidNumber: z.string().optional(),
  gidNumber: z.string().optional(),
  membership: z.enum(['exited', 'orphan']).optional().describe('Candidate for removal from the member group'),
  membershipEndDate: z.string().nullable().optional().describe('Linked member end date (YYYY-MM-DD), only with membership=exited'),
})

export type LdapUser = z.infer<typeof LdapUserSchema>

/**
 * LDAP User update payload - only certain fields are editable
 */
export const LdapUserUpdateSchema = z.object({
  mail: z.string().min(3).refine((val) => val.includes('@'), 'Invalid email address'),
  givenName: z.string().min(1, 'First name required'),
  sn: z.string().min(1, 'Last name required'),
  mobile: z.string().optional().nullable(),
  mailEnabled: z.boolean().optional(),
  /** Needed to change the mail of a mailbox account (its mail server login) */
  confirmMailboxMail: z.boolean().optional(),
})

export type LdapUserUpdate = z.infer<typeof LdapUserUpdateSchema>

/** Operator-set password: no control characters (also keeps newlines out of LDAP and JSON logs) */
export const LdapUserPasswordSchema = z.object({
  password: z
    .string()
    .min(12, 'At least 12 characters')
    .max(128, 'At most 128 characters')
    // eslint-disable-next-line no-control-regex
    .refine((v) => !/[\u0000-\u001f\u007f-\u009f]/.test(v), 'No control characters'),
})

/**
 * Search filters for querying LDAP users
 */
export const LdapUserFilterSchema = z.object({
  search: z.string().optional().describe('Search in uid, mail, givenName, sn'),
  mail: z.string().email().optional(),
  uid: z.string().optional(),
  limit: z.coerce.number().int().positive().max(10000).default(1000),
  membership: z.enum(['exited', 'orphan']).optional().describe('Only users still in the member group that are exited or orphaned'),
})

export type LdapUserFilter = z.infer<typeof LdapUserFilterSchema>

/**
 * Batch operation payload
 */
export const LdapUserBatchDeleteSchema = z.object({
  uids: z.array(z.string()).min(1, 'At least one user must be selected').max(50, 'Maximum 50 users at once'),
})

/**
 * Remove users from the member group (LDAP_MEMBER_GROUP_DN)
 */
export const LdapUserBatchRemoveMemberGroupSchema = z.object({
  uids: z.array(z.string().min(1)).min(1, 'At least one user must be selected').max(50, 'Maximum 50 users at once'),
})
