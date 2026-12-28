// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import type { Client } from 'ldapts'
import { HTTPException } from 'hono/http-exception'
import { StatusCodes } from 'http-status-codes'
import { ldapConfig } from '../ldap'
import { isBoardMember, isFieldLeader } from '../middleware/auth'
import { getLdapUserByUid } from './ldapUserService'
import type { LdapUser } from '../models/ldapUser'

/**
 * Who may touch which LDAP account. The service account can write every
 * person below the people OU, so the checks live here: leader and board
 * accounts are off limits for field leaders, and so is everything outside the
 * people OU. The board may act on any person.
 */

const forbidden = (message: string): HTTPException =>
  new HTTPException(StatusCodes.FORBIDDEN, { message })

/** 403 unless the operator is in the board group */
export async function assertOperatorIsBoard(operatorUid: string): Promise<void> {
  if (!(await isBoardMember(operatorUid))) throw forbidden('Only the board can perform this action')
}

/**
 * Check that `operatorUid` may write to / delete / link the LDAP account
 * `uid`; returns the account. 404 when it does not exist, 403 when it lies
 * outside the people OU, belongs to the leader or board group (operator is
 * not board), or `boardOnly` is set and the operator is not board.
 */
export async function assertLdapTargetAllowed(
  client: Client,
  uid: string,
  operatorUid: string,
  options: { boardOnly?: boolean } = {}
): Promise<LdapUser> {
  if (!uid) throw forbidden('LDAP uid required')

  const user = await getLdapUserByUid(client, uid)
  if (!user) throw new HTTPException(StatusCodes.NOT_FOUND, { message: `User with uid ${uid} not found` })

  const peopleOu = `${ldapConfig.peopleOu},${ldapConfig.baseDn}`.toLowerCase()
  if (!user.dn.toLowerCase().endsWith(`,${peopleOu}`)) {
    throw forbidden('LDAP account is outside the people tree')
  }

  const operatorIsBoard = await isBoardMember(operatorUid)
  if (options.boardOnly && !operatorIsBoard) throw forbidden('Only the board can perform this action')
  // group membership is case-exact (memberUid): check the stored uid, not the one from the URL
  if (!operatorIsBoard && ((await isFieldLeader(user.uid)) || (await isBoardMember(user.uid)))) {
    throw forbidden('Only the board can change leader and board accounts')
  }
  return user
}

/** Non-throwing form for batch jobs that skip what the operator may not link */
export async function isLdapTargetAllowed(client: Client, uid: string, operatorUid: string): Promise<boolean> {
  try {
    await assertLdapTargetAllowed(client, uid, operatorUid)
    return true
  } catch (err) {
    if (err instanceof HTTPException) return false
    throw err
  }
}
