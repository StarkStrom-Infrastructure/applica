<template>
  <el-dialog
    v-model="visible"
    :title="t('members.linkLdapBulkDialog.title')"
    class="w-full max-w-5xl m-4"
    :close-on-click-modal="!linking && !loading"
    :close-on-press-escape="!linking && !loading"
    :show-close="!linking && !loading"
  >
    <div class="space-y-4">
      <!-- Loading State -->
      <div v-if="loading" class="flex items-center justify-center py-8">
        <el-icon :size="40" class="is-loading">
          <Loading />
        </el-icon>
        <span class="ml-4">{{ t('members.linkLdapBulkDialog.generatingProposals') }}</span>
      </div>

      <!-- Proposals Table -->
      <div v-else-if="proposals.length > 0" class="space-y-4">
        <div class="flex items-center gap-4 p-3 bg-surface-section border border-surface-border rounded">
          <el-icon class="text-blue-600 dark:text-blue-400">
            <IconInfoCircle />
          </el-icon>
          <div class="text-sm text-text-color">
            <i18n-t keypath="members.linkLdapBulkDialog.membersFound" tag="span">
              <template #count>
                <strong>{{ proposals.length }}</strong>
              </template>
            </i18n-t>
            <span v-if="unmatchedCount > 0" class="text-[--el-color-warning]">
              <i18n-t keypath="members.linkLdapBulkDialog.unmatchedCount" tag="span">
                <template #count>
                  <strong>{{ unmatchedCount }}</strong>
                </template>
              </i18n-t>
            </span>
          </div>
        </div>

        <el-table :data="pagedProposals" class="text-sm">
          <!-- Member Info -->
          <el-table-column :label="t('members.linkLdapBulkDialog.table.member')">
            <template #default="{ row }">
              <div>
                <div class="font-semibold">{{ row.firstName }} {{ row.lastName }}</div>
                <div class="text-xs text-text-secondary">
                  #{{ row.membershipNumber || 'N/A' }}
                  <span v-if="row.email">, {{ row.email }}</span>
                </div>
              </div>
            </template>
          </el-table-column>

          <!-- Proposed UID -->
          <el-table-column :label="t('members.linkLdapBulkDialog.table.proposedUid')">
            <template #default="{ row }">
              <code class="bg-surface-section text-text-color px-2 py-1 rounded text-xs">{{ row.proposedUid }}</code>
            </template>
          </el-table-column>

          <!-- Match Status & Selection -->
          <el-table-column :label="t('members.linkLdapBulkDialog.table.selection')" class-name="w-64">
            <template #default="{ row }">
              <div v-if="row.isUnmatched" class="space-y-2">
                <div class="p-2 bg-surface-section border border-surface-border rounded text-xs text-text-color">
                  <el-icon class="text-orange-600 dark:text-orange-400">
                    <IconExclamationTriangle />
                  </el-icon>
                  {{ row.reason }}
                </div>
                <el-autocomplete
                  v-model="selectedOverrideLabels[row.memberId]"
                  :fetch-suggestions="(query, cb) => fetchLdapSuggestions(query, cb)"
                  :placeholder="t('members.linkLdapBulkDialog.searchPlaceholder')"
                  class="w-full text-sm"
                  @select="(item) => handleUserSelect(item as LdapUser, row.memberId)"
                >
                  <template #default="{ item }">
                    <div class="text-xs">
                      <div class="font-semibold">{{ item.givenName }} {{ item.sn }}</div>
                      <div class="text-text-secondary">{{ item.uid }} · {{ item.mail }}</div>
                    </div>
                  </template>
                </el-autocomplete>
              </div>
              <div v-else-if="row.proposedUser" class="space-y-2">
                <div class="p-2 bg-surface-section border border-surface-border rounded">
                  <div class="text-xs font-semibold text-green-700 dark:text-green-400">
                    <el-icon class="text-green-600 dark:text-green-400">
                      <IconCheck />
                    </el-icon> {{ t('members.linkLdapBulkDialog.matchFound', { score: row.matchScore }) }}
                  </div>
                  <div class="text-xs mt-1 text-text-color">
                    <strong>{{ row.proposedUser.givenName }} {{ row.proposedUser.sn }}</strong>
                    <br >
                    <code class="text-xs bg-surface-section px-1 rounded">{{ row.proposedUser.uid }}</code>
                    <br >
                    <span class="text-text-secondary">{{ row.proposedUser.mail }}</span>
                  </div>
                </div>

                <!-- Change Button -->
                <el-button
                  size="small"
                  plain
                  text
                  :icon="IconPencil"
                  class="w-full"
                  @click="toggleAlternatives(row.memberId)"
                >
                  {{ t('members.linkLdapBulkDialog.change') }}
                </el-button>

                <!-- Alternative Matches (Collapsible) -->
                <div
                  v-if="expandedMembers.has(row.memberId) && row.alternativeMatches.length > 0"
                  class="border-t border-surface-border pt-2 mt-2"
                >
                  <div class="text-xs font-semibold mb-2 text-text-color">{{ t('members.linkLdapBulkDialog.alternatives') }}</div>
                  <div class="space-y-1">
                    <div
                      v-for="alt in row.alternativeMatches"
                      :key="alt.uid"
                      class="p-2 bg-surface-section rounded cursor-pointer hover:bg-surface-hover text-text-color"
                      @click="handleUserSelect(alt, row.memberId)"
                    >
                      <div class="text-xs font-semibold">
                        {{ alt.givenName }} {{ alt.sn }}
                      </div>
                      <code class="text-xs bg-surface-ground px-1 rounded">{{ alt.uid }}</code>
                    </div>
                  </div>
                </div>

                <!-- Override Selection with Search -->
                <el-autocomplete
                  v-if="expandedMembers.has(row.memberId)"
                  v-model="selectedOverrideLabels[row.memberId]"
                  :fetch-suggestions="(query, cb) => fetchLdapSuggestions(query, cb)"
                  :placeholder="t('members.linkLdapBulkDialog.searchDifferentPlaceholder')"
                  class="w-full text-sm"
                  @select="(item) => handleUserSelect(item as LdapUser, row.memberId)"
                >
                  <template #default="{ item }">
                    <div class="text-xs">
                      <div class="font-semibold">{{ item.givenName }} {{ item.sn }}</div>
                      <div class="text-text-secondary">{{ item.uid }} · {{ item.mail }}</div>
                    </div>
                  </template>
                </el-autocomplete>
              </div>
            </template>
          </el-table-column>

          <!-- Score -->
          <el-table-column :label="t('members.linkLdapBulkDialog.table.score')" class-name="w-20">
            <template #default="{ row }">
              <div v-if="!row.isUnmatched" class="flex items-center gap-2">
                <span class="text-xs font-semibold w-8 text-right">{{ row.matchScore }}</span>
                <el-progress
                  :percentage="row.matchScore"
                  :show-text="false"
                  class="flex-1"
                />
              </div>
              <span v-else class="text-text-muted">—</span>
            </template>
          </el-table-column>
        </el-table>
        <el-pagination
          v-model:current-page="proposalsPage"
          class="mt-3 justify-center"
          layout="prev, pager, next"
          :page-size="PROPOSALS_PAGE_SIZE"
          :total="proposals.length"
        />

        <!-- Summary -->
        <div class="p-3 bg-surface-section rounded border border-surface-border">
          <div class="text-sm text-text-color">
            <strong>{{ t('members.linkLdapBulkDialog.readyToLink', { linkable: linkableCount, total: proposals.length }) }}</strong>
            <span v-if="unmatchedWithoutOverride > 0" class="text-[--el-color-warning]">
              {{ t('members.linkLdapBulkDialog.willBeSkipped', { count: unmatchedWithoutOverride }) }}
            </span>
          </div>
        </div>
      </div>

      <!-- No Members -->
      <div v-else class="p-4 text-center text-text-secondary">
        <el-icon :size="28" class="mb-2">
          <IconCheckCircle />
        </el-icon>
        <p>{{ t('members.linkLdapBulkDialog.allLinked') }}</p>
      </div>
    </div>

    <template #footer>
      <el-button plain :icon="IconTimes" :disabled="loading || linking" @click="visible = false">
        {{ t('common.actions.cancel') }}
      </el-button>
      <el-button
        v-if="proposals.length > 0"
        type="primary"
        :icon="IconLink"
        :loading="linking"
        :disabled="linkableCount === 0 || linking"
        @click="handleLink"
      >
        {{ t('members.linkLdapBulkDialog.linkButton', { count: linkableCount }) }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { LdapUser } from '~/types/ldapUser'
import { Loading } from '@element-plus/icons-vue'
// Explicit import needed: these are used as template tags (<IconCheck />, ...)
// inside <el-icon>, which requires a local script binding to resolve as a
// component - Nuxt's utils/ auto-import only covers value-reference usages.
import { IconCheck, IconCheckCircle, IconExclamationTriangle, IconInfoCircle } from '~/utils/icons'

const { t } = useI18n()

type Props = {
  visible?: boolean
}

type Emits = {
  (e: 'update:visible', value: boolean): void
  (e: 'linked', count: number): void
}

type Proposal = {
  memberId: number
  membershipNumber: string | null
  firstName: string
  lastName: string
  email: string | null
  proposedUid: string
  proposedUser: LdapUser | null
  matchScore: number
  alternativeMatches: LdapUser[]
  isUnmatched: boolean
  reason?: string
}

const props = withDefaults(defineProps<Props>(), {
  visible: false,
})

const emit = defineEmits<Emits>()
const { $api } = useNuxtApp()
const notify = useNotification()
const logger = useLogger('BulkLinkDialog')

const visible = computed({
  get: () => props.visible,
  set: (value) => emit('update:visible', value),
})

const PROPOSALS_PAGE_SIZE = 10

const proposals = ref<Proposal[]>([])
const loading = ref(false)
const linking = ref(false)
const selectedOverrides = ref<Record<number, string>>({})
const selectedOverrideLabels = ref<Record<number, string>>({})
const expandedMembers = ref(new Set<number>())
const allLdapUsers = ref<LdapUser[]>([])
const proposalsPage = ref(1)

const pagedProposals = computed(() => {
  const start = (proposalsPage.value - 1) * PROPOSALS_PAGE_SIZE
  return proposals.value.slice(start, start + PROPOSALS_PAGE_SIZE)
})

const unmatchedCount = computed(() => proposals.value.filter((p) => p.isUnmatched).length)

// Count of members that can be linked (matched or have override)
const linkableCount = computed(() => {
  return proposals.value.filter(
    (p) => !p.isUnmatched || selectedOverrides.value[p.memberId]
  ).length
})

// Count of unmatched members without override (will be skipped)
const unmatchedWithoutOverride = computed(() => {
  return proposals.value.filter(
    (p) => p.isUnmatched && !selectedOverrides.value[p.memberId]
  ).length
})

const toggleAlternatives = (memberId: number): void => {
  if (expandedMembers.value.has(memberId)) {
    expandedMembers.value.delete(memberId)
  } else {
    expandedMembers.value.add(memberId)
  }
}

function fetchLdapSuggestions(query: string, cb: (results: (LdapUser & { value: string })[]) => void): void {
  const q = query.toLowerCase()
  const matches = !q
    ? allLdapUsers.value
    : allLdapUsers.value.filter(user =>
        user.uid.toLowerCase().includes(q) ||
        user.givenName?.toLowerCase().includes(q) ||
        user.sn?.toLowerCase().includes(q) ||
        user.mail?.toLowerCase().includes(q)
      )
  cb(matches.map(user => ({ ...user, value: `${user.givenName} ${user.sn} (${user.uid})` })))
}

const handleUserSelect = (value: LdapUser | string, memberId: number): void => {
  // Handle both string (uid) and object (LdapUser) selections
  if (typeof value === 'string') {
    selectedOverrides.value[memberId] = value
    selectedOverrideLabels.value[memberId] = value
  } else if (value && value.uid) {
    selectedOverrides.value[memberId] = value.uid
    selectedOverrideLabels.value[memberId] = `${value.givenName} ${value.sn} (${value.uid})`
  }
}

const loadProposals = async (): Promise<void> => {
  loading.value = true
  try {
    const result = await $api<{ proposals?: Proposal[] }>('/members/propose-ldap-links')
    proposals.value = result.proposals || []
    proposalsPage.value = 1

    // Collect all LDAP users from proposals for dropdown
    const userSet = new Set<string>()
    proposals.value.forEach((p) => {
      if (p.proposedUser) {
        userSet.add(JSON.stringify(p.proposedUser))
      }
      p.alternativeMatches.forEach((m) => {
        userSet.add(JSON.stringify(m))
      })
    })

    // For unmatched members, we need to fetch all LDAP users
    if (unmatchedCount.value > 0) {
      const ldapUsers = await $api<LdapUser[]>('/members/ldap/search', {
        query: { limit: '1000' },
      })
      allLdapUsers.value = ldapUsers
    } else {
      allLdapUsers.value = Array.from(userSet).map((s) => JSON.parse(s))
    }
  } catch (err) {
    logger.error('Failed to load proposals', err)
    notify.error(err instanceof Error ? err.message : t('members.linkLdapBulkDialog.notify.loadProposalsFailed'))
  } finally {
    loading.value = false
  }
}

const handleLink = async (): Promise<void> => {
  linking.value = true
  
  try {
    
    // Filter to only linkable members (matched or have override)
    const linksToMake = proposals.value
      .filter((p) => !p.isUnmatched || selectedOverrides.value[p.memberId])
      .map((p) => {
        const memberId = parseInt(String(p.memberId), 10)
        if (isNaN(memberId)) {
          throw new Error(t('members.linkLdapBulkDialog.notify.invalidMemberId', { id: p.memberId }))
        }

        // Get LDAP UID from override or proposed user
        let ldapUid = selectedOverrides.value[p.memberId]

        // If no override, use proposed user
        if (!ldapUid && p.proposedUser) {
          ldapUid = p.proposedUser.uid
        }

        if (!ldapUid) {
          throw new Error(t('members.linkLdapBulkDialog.notify.noLdapUidForMember', { name: `${p.firstName} ${p.lastName}` }))
        }
        
        return {
          memberId,
          ldapUid,
        }
      })
    
    const skippedCount = proposals.value.length - linksToMake.length
    
    const result = await $api<{ linked: number; failed?: Array<{ memberId: number; error: string }> }>('/members/bulk-link-ldap', {
      method: 'POST',
      body: { links: linksToMake },
    })

    if (result.linked > 0) {
      const successDetail = skippedCount > 0
        ? t('members.linkLdapBulkDialog.notify.linkedSuccessWithSkipped', { count: result.linked, skipped: skippedCount })
        : t('members.linkLdapBulkDialog.notify.linkedSuccess', { count: result.linked })

      notify.success(successDetail)
      emit('linked', result.linked)
      visible.value = false
    }

    if (result.failed && result.failed.length > 0) {
      const failedDetails = result.failed
        .map((f) => t('members.linkLdapBulkDialog.notify.memberErrorDetail', { id: f.memberId, error: f.error }))
        .join(', ')
      notify.warn(t('members.linkLdapBulkDialog.notify.linkedPartialFailure', { linked: result.linked, failed: result.failed.length, details: failedDetails }))
    }
  } catch (err: any) {
    logger.error('Failed to link members', err)

    // Parse structured Zod errors from response data
    let errorDetail = t('members.linkLdapBulkDialog.notify.linkFailed')

    // Check if error has data.errors (from Zod validation)
    if (err?.data?.errors && Array.isArray(err.data.errors)) {
      errorDetail = err.data.errors
        .map((e: any) => `${e.path?.[0] || 'Field'}: ${e.message}`)
        .join(', ')
    }
    // Check if error data is the message directly (some endpoints)
    else if (err?.data?.message) {
      errorDetail = err.data.message
    }
    // Fall back to error message
    else if (err?.message) {
      try {
        const parsed = JSON.parse(err.message)
        if (Array.isArray(parsed)) {
          errorDetail = parsed
            .map((e: any) => `${e.path?.[0] || 'Error'}: ${e.message}`)
            .join(', ')
        } else {
          errorDetail = err.message
        }
      } catch {
        errorDetail = err.message || t('members.linkLdapBulkDialog.notify.genericError')
      }
    }

    notify.error(errorDetail)
  } finally {
    linking.value = false
  }
}

// The page mounts the dialog already visible (v-if), so the watcher has to run immediately.
watch(
  () => visible.value,
  (isVisible) => {
    if (isVisible) {
      loadProposals()
    }
  },
  { immediate: true }
)
</script>
