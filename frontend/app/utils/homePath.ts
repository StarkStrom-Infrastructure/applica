/** Where a logged-in user belongs: members only have their own data */
export const MY_DATA_PATH = '/my-data'

export function homePathFor(user: { role?: string } | null): string {
  return user?.role === 'member' ? MY_DATA_PATH : '/members'
}
