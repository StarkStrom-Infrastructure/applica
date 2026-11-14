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
