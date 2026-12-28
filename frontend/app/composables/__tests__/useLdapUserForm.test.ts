// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { nextTick, ref } from 'vue'
import { useLdapUserForm } from '../useLdapUserForm'
import type { LdapUser } from '../../types/ldapUser'

const account = (uid: string, mail: string, mailEnabled: boolean): LdapUser =>
  ({ uid, mail, mailEnabled, givenName: 'Erika', sn: 'Muster', cn: uid, dn: uid }) as LdapUser

const settle = async (): Promise<void> => {
  await Bun.sleep(0)
  await nextTick()
}

type Linked = { emailPrivate: string; emailUniversity: string } | null

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function setup(fetchMember: (uid: string) => Promise<Linked> = async () => null) {
  const user = ref<LdapUser | null>(null)
  const visible = ref(false)
  const state = useLdapUserForm({ user: () => user.value, visible: () => visible.value, mailDomain: () => 'club.example', fetchMember })
  const open = async (next: LdapUser): Promise<void> => {
    user.value = next
    visible.value = true
    await settle()
  }
  return { ...state, user, visible, open }
}

describe('useLdapUserForm', () => {
  test('opening a mailbox account keeps its stored mail', async () => {
    const { form, open } = setup()
    await open(account('emuster', 'erika.muster2@club.example', true))
    expect(form.mail).toBe('erika.muster2@club.example')
  })

  test('the mail follows the name and the mailbox switch once the user edits them', async () => {
    const { form, open } = setup()
    await open(account('emuster', 'erika.muster2@club.example', true))
    form.sn = 'Meier'
    expect(form.mail).toBe('erika.meier@club.example')
  })

  test('reopening the same account drops abandoned edits', async () => {
    const { form, visible, open } = setup()
    const user = account('emuster', 'erika@club.example', true)
    await open(user)
    form.mobile = '+4900000000'
    visible.value = false
    await settle()
    await open(user)
    expect(form.mobile).toBeNull()
  })

  test('a late answer for another account is ignored', async () => {
    let answerFirst: (v: { emailPrivate: string; emailUniversity: string }) => void = () => {}
    const { form, open } = setup((uid) =>
      uid === 'first' ? new Promise((resolve) => (answerFirst = resolve)) : Promise.resolve(null)
    )
    await open(account('first', 'first@example.org', false))
    await open(account('second', 'second@example.org', false))
    answerFirst({ emailPrivate: 'private-of-first@example.org', emailUniversity: '' })
    await settle()
    expect(form.mail).toBe('second@example.org')
  })
})
