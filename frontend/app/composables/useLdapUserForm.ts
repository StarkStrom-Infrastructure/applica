// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { computed, reactive, ref, watch, type ComputedRef, type Ref } from 'vue'
import type { LdapUser } from '~/types/ldapUser'
import type { LdapUserUpdate } from '~/stores/useLdapUsersStore'
import type { Member } from '~/types/member'

type LinkedMember = Pick<Member, 'emailPrivate' | 'emailUniversity'> | null

type Options = {
  user: () => LdapUser | null
  visible: () => boolean
  mailDomain: () => string | null | undefined
  fetchMember: (uid: string) => Promise<LinkedMember>
}

type LdapUserForm = {
  form: Partial<LdapUserUpdate>
  starkMail: ComputedRef<string>
  linkedMemberPrivateEmail: Ref<string | null>
  linkedMemberUniversityEmail: Ref<string | null>
}

/** The values of the LDAP user edit dialog and how the mail field follows them */
export function useLdapUserForm(options: Options): LdapUserForm {
  const linkedMemberPrivateEmail = ref<string | null>(null)
  const linkedMemberUniversityEmail = ref<string | null>(null)
  const form = reactive<Partial<LdapUserUpdate>>({
    givenName: '',
    sn: '',
    mail: '',
    mobile: null,
    mailEnabled: false,
  })
  // While an account is loaded into the form, the stored mail must stay as it is
  let loading = false

  const starkMail = computed(() => {
    const first = (form.givenName || '').trim().toLowerCase()
    const last = (form.sn || '').trim().toLowerCase()
    const domain = options.mailDomain()
    if (!first || !last || !domain) return ''
    return `${first}.${last}@${domain}`
  })

  // Private email first, then university email
  const linkedEmail = (): string | null => linkedMemberPrivateEmail.value || linkedMemberUniversityEmail.value

  const fetchLinkedMemberEmail = async (uid: string): Promise<void> => {
    const member = await options.fetchMember(uid).catch(() => null)
    // A late answer for another account must not reach this form
    if (options.user()?.uid !== uid) return
    linkedMemberPrivateEmail.value = member?.emailPrivate || null
    linkedMemberUniversityEmail.value = member?.emailUniversity || null

    const email = linkedEmail()
    if (!form.mailEnabled && email) form.mail = email
  }

  watch(
    () => form.mailEnabled,
    (enabled) => {
      if (loading) return
      const next = enabled ? starkMail.value : linkedEmail()
      if (next) form.mail = next
    },
    { flush: 'sync' }
  )

  watch(
    () => [form.givenName, form.sn] as const,
    () => {
      if (!loading && form.mailEnabled && starkMail.value) form.mail = starkMail.value
    },
    { flush: 'sync' }
  )

  // Also on reopening: edits of a cancelled dialog are not kept
  watch(
    [options.user, options.visible],
    ([user, visible], before) => {
      if (!user || (!visible && before[0] === user)) return
      loading = true
      form.givenName = user.givenName
      form.sn = user.sn
      form.mail = user.mail
      form.mobile = user.mobile || null
      form.mailEnabled = !!user.mailEnabled
      loading = false
      linkedMemberPrivateEmail.value = null
      linkedMemberUniversityEmail.value = null
      void fetchLinkedMemberEmail(user.uid)
    },
    { immediate: true }
  )

  return { form, starkMail, linkedMemberPrivateEmail, linkedMemberUniversityEmail }
}
