<template>
  <div>
    <EditUserDialog
      v-model:visible="editDialogVisible"
      :user="editingUser"
      @save="saveUser"
    />
    <SetPasswordDialog
      v-model:visible="passwordDialogVisible"
      :user="passwordUser"
      :loading="passwordLoading"
      @save="savePassword"
    />
    <BatchDeleteConfirmDialog
      v-model:visible="batchDeleteDialogVisible"
      :users-to-delete="usersToDeleteBatch"
      :loading="batchDeleteLoading"
      @confirm="confirmBatchDelete"
    />

    <el-card class="m-4">
      <el-alert
        v-if="membershipFilter && store.memberGroupSize === 0"
        type="warning"
        :closable="false"
        show-icon
        class="mb-4"
        :title="t('ldapUsers.filter.memberGroupEmpty')"
      />
      <div class="flex flex-wrap items-center justify-between gap-2 pb-4">
        <div class="flex items-center gap-2">
          <el-button :icon="IconRefresh" :loading="store.loading" @click="refreshUsers">
            {{ t('ldapUsers.actions.refresh') }}
          </el-button>
          <el-button type="danger" plain :icon="IconTrash" :disabled="!selectedUsers.length" @click="confirmBatchDeleteDialog">
            {{ t('ldapUsers.actions.delete') }}
          </el-button>
          <el-button
            v-if="membershipFilter && userStore.isBoard"
            type="warning"
            plain
            :icon="IconTrash"
            :disabled="!selectedUsers.length"
            :loading="removeGroupLoading"
            @click="confirmRemoveMemberGroup"
          >
            {{ t('ldapUsers.actions.removeMemberGroup') }}
          </el-button>
        </div>
        <div class="hidden md:block">
          <el-button :icon="IconUpload" @click="exportCsv">
            {{ t('ldapUsers.actions.export') }}
          </el-button>
        </div>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2 pb-4">
        <h1 class="flex items-center gap-2 text-xl font-bold m-0">
          <span class="flex items-center justify-center w-8 h-8 rounded-lg bg-brand text-brand-text">
            <i class="i-mdi-server-network text-lg" />
          </span>
          {{ t('ldapUsers.title') }}
        </h1>
        <div class="flex items-center gap-2">
          <el-select
            v-model="clubMailFilter"
            :placeholder="t('ldapUsers.filter.clubMailPlaceholder')"
            class="w-44"
            clearable
          >
            <el-option
              v-for="option in clubMailFilterOptions"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
          <el-select
            v-model="membershipFilter"
            :placeholder="t('ldapUsers.filter.membershipPlaceholder')"
            class="w-72"
            clearable
          >
            <el-option
              v-for="option in membershipFilterOptions"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
          <el-input
            v-model="globalSearch"
            :prefix-icon="IconSearch"
            :placeholder="t('ldapUsers.filter.searchPlaceholder')"
            class="w-56"
          />
        </div>
      </div>

      <el-table
        v-loading="store.loading"
        :data="pagedUsers"
        row-key="uid"
        @selection-change="(rows: LdapUser[]) => (selectedUsers = rows)"
        @sort-change="onSortChange"
      >
        <template #empty>{{ t('ldapUsers.table.empty') }}</template>

        <el-table-column type="selection" reserve-selection width="48" />
        <el-table-column prop="uid" :label="t('ldapUsers.table.columns.uid')" sortable="custom" min-width="140">
          <template #default="{ row }">
            <span class="font-mono text-sm">{{ row.uid }}</span>
          </template>
        </el-table-column>
        <el-table-column v-if="membershipFilter === 'orphan'" width="56" align="center">
          <template #default>
            <el-tooltip :content="t('ldapUsers.table.orphanHint')">
              <i class="i-mdi-information-outline" />
            </el-tooltip>
          </template>
        </el-table-column>
        <el-table-column prop="givenName" :label="t('ldapUsers.table.columns.firstName')" sortable="custom" min-width="120" />
        <el-table-column prop="sn" :label="t('ldapUsers.table.columns.lastName')" sortable="custom" min-width="120" />
        <el-table-column prop="mail" :label="t('ldapUsers.table.columns.email')" sortable="custom" min-width="220" />
        <el-table-column prop="mobile" :label="t('ldapUsers.table.columns.phone')" sortable="custom" min-width="120">
          <template #default="{ row }">
            {{ row.mobile || '-' }}
          </template>
        </el-table-column>
        <el-table-column
          v-if="membershipFilter === 'exited'"
          prop="membershipEndDate"
          :label="t('ldapUsers.table.columns.membershipEndDate')"
          min-width="140"
        />
        <el-table-column width="72" fixed="right" align="center">
          <template #default="{ row }">
            <el-dropdown trigger="click" @command="(cmd: 'edit' | 'password' | 'delete') => rowCommand(cmd, row as LdapUser)">
              <el-button :icon="IconMenu" :aria-label="t('ldapUsers.table.columns.actions')" text />
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item command="edit" :icon="IconPenToSquare">
                    {{ t('ldapUsers.rowActions.edit') }}
                  </el-dropdown-item>
                  <el-dropdown-item command="password" :icon="IconKey">
                    {{ t('ldapUsers.rowActions.setPassword') }}
                  </el-dropdown-item>
                  <el-dropdown-item command="delete" :icon="IconTrash" class="danger-item" divided>
                    {{ t('ldapUsers.rowActions.delete') }}
                  </el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </template>
        </el-table-column>
      </el-table>
      <el-pagination
        v-model:current-page="currentPage"
        v-model:page-size="pageSize"
        class="mt-3 justify-center"
        layout="prev, pager, next, sizes, total"
        :page-sizes="[5, 15, 25]"
        :total="sortedUsers.length"
      />
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { useLdapUsersStore } from '~/stores/useLdapUsersStore'
import EditUserDialog from '~/components/ldap/EditUserDialog.vue'
import SetPasswordDialog from '~/components/ldap/SetPasswordDialog.vue'
import BatchDeleteConfirmDialog from '~/components/ldap/BatchDeleteConfirmDialog.vue'
import type { LdapUser } from '~/types/ldapUser'
import type { LdapUserUpdate } from '~/stores/useLdapUsersStore'

// Require authentication
definePageMeta({
  middleware: 'authorized',
})

const { t } = useI18n()
const { settings } = usePublicSettings()
const store = useLdapUsersStore()
const userStore = useUserStore()
const notify = useNotification()
const { confirm } = useConfirm()

const selectedUsers = ref<LdapUser[]>([])
const editingUser = ref<LdapUser | null>(null)
const editDialogVisible = ref(false)
const passwordUser = ref<LdapUser | null>(null)
const passwordDialogVisible = ref(false)
const passwordLoading = ref(false)
const usersToDeleteBatch = ref<LdapUser[]>([])
const batchDeleteDialogVisible = ref(false)
const batchDeleteLoading = ref(false)

const globalSearch = ref('')
const currentPage = ref(1)
const pageSize = ref(15)
const sortState = ref<{ prop: string; order: 'ascending' | 'descending' | null }>({
  prop: '',
  order: null,
})

const clubMailFilter = ref<string>('')
const clubMailFilterOptions = computed(() => [
  { label: t('ldapUsers.filter.options.all'), value: '' },
  { label: t('ldapUsers.filter.options.clubMail'), value: 'club-mail' },
  { label: t('ldapUsers.filter.options.noClubMail'), value: 'no-club-mail' },
])

const membershipFilter = ref<'' | 'exited' | 'orphan'>('')
const membershipFilterOptions = computed(() => [
  { label: t('ldapUsers.filter.options.exited'), value: 'exited' },
  { label: t('ldapUsers.filter.options.orphan'), value: 'orphan' },
])
const removeGroupLoading = ref(false)

const filteredUsers = computed(() => {
  let users = store.users

  if (membershipFilter.value) {
    users = users.filter((u) => u.membership === membershipFilter.value)
  }

  const domain = settings.value.orgMailDomain?.toLowerCase()
  const hasClubMail = (user: LdapUser): boolean =>
    !!user.mailEnabled || (!!domain && (user.mail || '').toLowerCase().endsWith(`@${domain}`))

  if (clubMailFilter.value === 'club-mail') {
    users = users.filter(hasClubMail)
  } else if (clubMailFilter.value === 'no-club-mail') {
    users = users.filter((u) => !hasClubMail(u))
  }

  const term = globalSearch.value.trim().toLowerCase()
  if (term) {
    users = users.filter((u) =>
      [u.uid, u.givenName, u.sn, u.mail, u.mobile]
        .some((field) => (field || '').toLowerCase().includes(term))
    )
  }

  return users
})

const sortedUsers = computed(() => {
  const { prop, order } = sortState.value
  if (!prop || !order) return filteredUsers.value

  const key = prop as keyof LdapUser
  const dir = order === 'ascending' ? 1 : -1
  return [...filteredUsers.value].sort((a, b) =>
    String(a[key] ?? '').localeCompare(String(b[key] ?? '')) * dir
  )
})

const pagedUsers = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value
  return sortedUsers.value.slice(start, start + pageSize.value)
})

function onSortChange({ prop, order }: { prop: string | null; order: 'ascending' | 'descending' | null }): void {
  sortState.value = { prop: prop ?? '', order }
}

watch([globalSearch, clubMailFilter, membershipFilter], () => {
  currentPage.value = 1
})

// The candidates are only computed on request; a changed filter drops the selection
watch(membershipFilter, async (value) => {
  selectedUsers.value = []
  await store.fetchUsers(value ? { limit: 10000, membership: value } : { limit: 1000 })
})

function exportCsv(): void {
  const headers = [
    { key: 'uid', label: t('ldapUsers.table.columns.uid') },
    { key: 'givenName', label: t('ldapUsers.table.columns.firstName') },
    { key: 'sn', label: t('ldapUsers.table.columns.lastName') },
    { key: 'mail', label: t('ldapUsers.table.columns.email') },
    { key: 'mobile', label: t('ldapUsers.table.columns.phone') },
  ] as const

  const escapeCsv = (value: unknown): string => {
    const str = sanitizeForSpreadsheet(value)
    return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str
  }

  const rows = sortedUsers.value.map((user) =>
    headers.map((h) => escapeCsv(user[h.key])).join(',')
  )
  const csv = [headers.map((h) => escapeCsv(h.label)).join(','), ...rows].join('\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.setAttribute('download', `ldap-users-${new Date().toISOString().slice(0, 10)}.csv`)
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

onMounted(async () => {
  await store.fetchUsers()
})

const refreshUsers = async (): Promise<void> => {
  await store.fetchUsers()
}

const editUser = (user: LdapUser): void => {
  editingUser.value = user
  editDialogVisible.value = true
}

const saveUser = async (update: LdapUserUpdate, confirmed = false): Promise<void> => {
  if (!editingUser.value) return
  const uid = editingUser.value.uid

  try {
    await store.updateUser(uid, confirmed ? { ...update, confirmMailboxMail: true } : update)
    editDialogVisible.value = false
    editingUser.value = null
    notify.success(t('ldapUsers.notify.userUpdated', { uid }))
  } catch (err) {
    const status = (err as { statusCode?: number; status?: number })?.statusCode ?? (err as { status?: number })?.status
    if (status === 409 && !confirmed) {
      // Mailbox account: the mail is its mail server login
      confirm(
        t('ldapUsers.confirm.mailboxMailMessage', { uid }),
        t('ldapUsers.confirm.mailboxMailTitle'),
        { type: 'warning', confirmButtonText: t('ldapUsers.confirm.mailboxMailButton') }
      ).then(() => saveUser(update, true)).catch(() => {})
      return
    }
    const refused = (err as { data?: { refused?: string[] } })?.data?.refused
    notify.error(refused ? t('ldapUsers.notify.ownRefused', { fields: refused.join(', ') }) : t('ldapUsers.notify.updateFailed'))
  }
}

const rowCommand = (cmd: 'edit' | 'password' | 'delete', user: LdapUser): void => {
  if (cmd === 'edit') editUser(user)
  else if (cmd === 'password') {
    passwordUser.value = user
    passwordDialogVisible.value = true
  } else confirmDelete(user)
}

// The list does not know leader and board accounts: the backend refuses them (403)
const savePassword = async (password: string): Promise<void> => {
  if (!passwordUser.value) return
  const uid = passwordUser.value.uid
  passwordLoading.value = true
  try {
    await store.setPassword(uid, password)
    passwordDialogVisible.value = false
    passwordUser.value = null
    notify.success(t('ldapUsers.notify.passwordSet', { uid }))
  } catch (err) {
    const status = (err as { statusCode?: number; status?: number })?.statusCode ?? (err as { status?: number })?.status
    notify.error(
      status === 403
        ? t('ldapUsers.notify.passwordForbidden')
        : status === 502
          ? t('ldapUsers.notify.passwordWriteback')
          : t('ldapUsers.notify.passwordFailed')
    )
  } finally {
    passwordLoading.value = false
  }
}

const confirmDelete = (user: LdapUser): void => {
  confirm(
    t('ldapUsers.confirm.deleteMessage', { uid: user.uid }),
    t('ldapUsers.confirm.deleteTitle'),
    { type: 'warning', confirmButtonText: t('common.actions.delete') }
  ).then(async () => {
    try {
      await store.deleteUser(user.uid)
      notify.success(t('ldapUsers.notify.userDeleted', { uid: user.uid }), { title: t('ldapUsers.notify.deletedTitle') })
    } catch {
      notify.error(t('ldapUsers.notify.deleteFailed'))
    }
  }).catch(() => {})
}

const confirmRemoveMemberGroup = (): void => {
  const uids = selectedUsers.value.map((u) => u.uid)
  confirm(
    t('ldapUsers.confirm.removeMemberGroupMessage', { count: uids.length }),
    t('ldapUsers.confirm.removeMemberGroupTitle'),
    { type: 'warning', confirmButtonText: t('ldapUsers.actions.removeMemberGroup') }
  ).then(async () => {
    removeGroupLoading.value = true
    try {
      const result = await store.removeMemberGroupBatch(uids)
      if (result.failed.length > 0) {
        notify.warn(
          t('ldapUsers.notify.memberGroupRemovedWithFailures', { count: result.successful.length, failedCount: result.failed.length }),
          { title: t('ldapUsers.notify.memberGroupTitle') }
        )
      } else {
        notify.success(
          t('ldapUsers.notify.memberGroupRemoved', { count: result.successful.length }),
          { title: t('ldapUsers.notify.memberGroupTitle') }
        )
      }
      selectedUsers.value = []
    } catch {
      notify.error(t('ldapUsers.notify.memberGroupRemoveFailed'))
    } finally {
      removeGroupLoading.value = false
    }
  }).catch(() => {})
}

const confirmBatchDeleteDialog = (): void => {
  usersToDeleteBatch.value = selectedUsers.value
  batchDeleteDialogVisible.value = true
}

const confirmBatchDelete = async (): Promise<void> => {
  batchDeleteLoading.value = true

  try {
    const uids = usersToDeleteBatch.value.map((u) => u.uid)
    const result = await store.deleteUsersBatch(uids)

    if (result.failed.length > 0) {
      notify.warn(
        t('ldapUsers.notify.batchDeletedWithFailures', { count: result.successful.length, failedCount: result.failed.length }),
        { title: t('ldapUsers.notify.batchDeleteTitle') }
      )
    } else {
      notify.success(
        t('ldapUsers.notify.batchDeleted', { count: result.successful.length }),
        { title: t('ldapUsers.notify.batchDeleteTitle') }
      )
    }

    selectedUsers.value = []
    usersToDeleteBatch.value = []
    batchDeleteDialogVisible.value = false
  } catch {
    notify.error(t('ldapUsers.notify.batchDeleteFailed'))
  } finally {
    batchDeleteLoading.value = false
  }
}
</script>
