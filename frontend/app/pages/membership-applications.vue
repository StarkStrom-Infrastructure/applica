<script setup lang="ts">
/**
 * Membership applications in the portal: review what came in through the
 * public form, then accept (creates the member) or reject it.
 */
import { ref, computed, onMounted } from 'vue'
import type { MembershipApplication, MembershipApplicationDetail, MembershipApplicationStatus } from '~/types/membershipApplication'
import type { TagSeverity } from '~/utils/membershipType'

definePageMeta({ middleware: 'authorized' })

type ApplicationAction = 'view' | 'pdf' | 'accept' | 'resend' | 'reject' | 'delete'

const { t, locale } = useI18n()
const store = useMembershipApplicationsStore()
const userStore = useUserStore()
const notify = useNotification()
const { confirm } = useConfirm()

const statusFilter = ref<MembershipApplicationStatus | ''>('')
const detail = ref<MembershipApplicationDetail | null>(null)
const detailVisible = ref(false)
const acceptVisible = ref(false)
const rejectVisible = ref(false)
const selected = ref<MembershipApplication | null>(null)
// Same default as creating a member by hand: today
const startDate = ref<Date>(new Date())
const rejectReason = ref('')
const busy = ref(false)

const statusOptions = computed(() =>
  (['unconfirmed', 'pending', 'accepted', 'rejected'] as const).map((value) => ({
    value,
    label: t(`application.portal.status.${value}`),
  }))
)

const statusTagType = (status: MembershipApplicationStatus): TagSeverity =>
  ({ unconfirmed: 'info', pending: 'warning', accepted: 'success', rejected: 'danger' } as const)[status]

function formatDateTime(value: string | null): string {
  return value ? new Date(value).toLocaleString(locale.value) : '-'
}

async function refresh(): Promise<void> {
  await store.fetchApplications(statusFilter.value || undefined)
}

onMounted(refresh)

async function openDetail(application: MembershipApplication): Promise<void> {
  try {
    detail.value = await store.fetchApplication(application.id)
    detailVisible.value = true
  } catch {
    notify.error(t('application.portal.notify.actionFailed'))
  }
}

async function downloadPdf(application: MembershipApplication): Promise<void> {
  try {
    const blob = await store.downloadPdf(application.id)
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `mitgliedsantrag-${application.id}.pdf`
    link.click()
    // Revoking synchronously can cancel the download in some browsers
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch {
    notify.error(t('application.portal.notify.downloadFailed'))
  }
}

function openAccept(application: MembershipApplication): void {
  selected.value = application
  startDate.value = new Date()
  acceptVisible.value = true
}

function openReject(application: MembershipApplication): void {
  selected.value = application
  rejectReason.value = ''
  rejectVisible.value = true
}

async function acceptApplication(): Promise<void> {
  if (!selected.value || busy.value) return

  busy.value = true
  try {
    const member = await store.acceptApplication(selected.value.id, toIsoDate(new Date(startDate.value)))
    notify.success(t('application.portal.notify.accepted', { number: member.membershipNumber || member.id }))
    acceptVisible.value = false
    await refresh()
  } catch (err: unknown) {
    notify.error((err as { data?: { message?: string } })?.data?.message || t('application.portal.notify.actionFailed'))
  } finally {
    busy.value = false
  }
}

async function rejectApplication(): Promise<void> {
  if (!selected.value || busy.value || !rejectReason.value.trim()) return

  busy.value = true
  try {
    await store.rejectApplication(selected.value.id, rejectReason.value.trim())
    notify.success(t('application.portal.notify.rejected'))
    rejectVisible.value = false
    await refresh()
  } catch (err: unknown) {
    notify.error((err as { data?: { message?: string } })?.data?.message || t('application.portal.notify.actionFailed'))
  } finally {
    busy.value = false
  }
}

function confirmResend(application: MembershipApplication): void {
  confirm(
    t('application.portal.confirmResend.message', { name: `${application.firstName} ${application.lastName}` }),
    t('application.portal.confirmResend.title'),
    { type: 'info' }
  )
    .then(async () => {
      try {
        await store.resendConfirmation(application.id)
        notify.success(t('application.portal.notify.resent'))
      } catch (err) {
        notify.error((err as { data?: { message?: string } })?.data?.message || t('application.portal.notify.actionFailed'))
      }
    })
    .catch(() => {})
}

function confirmDelete(application: MembershipApplication): void {
  const name = `${application.firstName} ${application.lastName}`
  confirm(
    t('application.portal.confirmDelete.message', { name }),
    t('application.portal.confirmDelete.title'),
    { type: 'warning' }
  )
    .then(async () => {
      try {
        await store.deleteApplication(application.id)
        notify.success(t('application.portal.notify.deleted'))
        await refresh()
      } catch {
        notify.error(t('application.portal.notify.actionFailed'))
      }
    })
    .catch(() => {})
}

const actionHandlers: Record<ApplicationAction, (application: MembershipApplication) => unknown> = {
  view: openDetail,
  pdf: downloadPdf,
  accept: openAccept,
  resend: confirmResend,
  reject: openReject,
  delete: confirmDelete,
}

function onAction(action: ApplicationAction, application: MembershipApplication): void {
  actionHandlers[action](application)
}
</script>

<template>
  <div>
    <ApplicationDetailDialog v-model:visible="detailVisible" :application="detail" />

    <el-dialog v-model="acceptVisible" :title="t('application.portal.acceptDialog.title')" class="w-full max-w-md m-4">
      <div v-if="selected" class="space-y-4">
        <i18n-t keypath="application.portal.acceptDialog.message" tag="p" class="text-sm">
          <template #name>
            <strong>{{ selected.firstName }} {{ selected.lastName }}</strong>
          </template>
        </i18n-t>
        <div>
          <label class="block text-sm font-semibold mb-2">{{ t('application.portal.acceptDialog.startDateLabel') }}</label>
          <el-date-picker v-model="startDate" format="YYYY-MM-DD" :clearable="false" class="w-full" />
          <small class="text-text-secondary">{{ t('application.portal.acceptDialog.startDateHint') }}</small>
        </div>
      </div>
      <template #footer>
        <el-button plain :disabled="busy" @click="acceptVisible = false">{{ t('common.actions.cancel') }}</el-button>
        <el-button type="primary" :loading="busy" @click="acceptApplication">
          {{ t('application.portal.acceptDialog.confirm') }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="rejectVisible" :title="t('application.portal.rejectDialog.title')" class="w-full max-w-md m-4">
      <div v-if="selected" class="space-y-4">
        <i18n-t keypath="application.portal.rejectDialog.message" tag="p" class="text-sm">
          <template #name>
            <strong>{{ selected.firstName }} {{ selected.lastName }}</strong>
          </template>
        </i18n-t>
        <div>
          <label for="reject-reason" class="block text-sm font-semibold mb-2">
            {{ t('application.portal.rejectDialog.reasonLabel') }}
          </label>
          <el-input id="reject-reason" v-model="rejectReason" type="textarea" :rows="4" />
        </div>
      </div>
      <template #footer>
        <el-button plain :disabled="busy" @click="rejectVisible = false">{{ t('common.actions.cancel') }}</el-button>
        <el-button type="danger" :loading="busy" :disabled="!rejectReason.trim()" @click="rejectApplication">
          {{ t('application.portal.rejectDialog.confirm') }}
        </el-button>
      </template>
    </el-dialog>

    <el-card class="m-4">
      <div class="flex flex-wrap items-center justify-between gap-2 pb-4">
        <h1 class="flex items-center gap-2 text-xl font-bold m-0">
          <span class="flex items-center justify-center w-8 h-8 rounded-lg bg-brand text-brand-text">
            <i class="i-mdi-account-plus text-lg" />
          </span>
          {{ t('application.portal.title') }}
        </h1>
        <div class="flex gap-2">
          <el-select
            v-model="statusFilter"
            :placeholder="t('application.portal.filterStatus')"
            class="w-40"
            clearable
            @change="refresh"
          >
            <el-option v-for="o in statusOptions" :key="o.value" :label="o.label" :value="o.value" />
          </el-select>
          <el-button :icon="IconRefresh" :loading="store.loading" @click="refresh">
            {{ t('application.portal.actions.refresh') }}
          </el-button>
        </div>
      </div>

      <el-table v-loading="store.loading" :data="store.applications" row-key="id">
        <template #empty>{{ t('application.portal.empty') }}</template>

        <el-table-column :label="t('application.portal.columns.name')" min-width="180">
          <template #default="{ row }">{{ row.lastName }}, {{ row.firstName }}</template>
        </el-table-column>
        <el-table-column prop="emailPrivate" :label="t('application.portal.columns.email')" min-width="220" />
        <el-table-column :label="t('application.portal.columns.submitted')" min-width="160">
          <template #default="{ row }">{{ formatDateTime(row.createdAt) }}</template>
        </el-table-column>
        <el-table-column :label="t('application.portal.columns.status')" min-width="130">
          <template #default="{ row }">
            <el-tag :type="statusTagType(row.status)">{{ t(`application.portal.status.${row.status}`) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column width="72" fixed="right" align="center">
          <template #default="{ row }">
            <el-dropdown trigger="click" @command="(cmd: ApplicationAction) => onAction(cmd, row as MembershipApplication)">
              <el-button :icon="IconMenu" :aria-label="t('application.portal.columns.actions')" text />
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item command="view" :icon="IconEye">
                    {{ t('application.portal.actions.view') }}
                  </el-dropdown-item>
                  <el-dropdown-item v-if="userStore.isBoard" command="pdf" :icon="IconFilePdf">
                    {{ t('application.portal.actions.pdf') }}
                  </el-dropdown-item>
                  <el-dropdown-item v-if="row.status === 'pending'" command="accept" :icon="IconCheck" divided>
                    {{ t('application.portal.actions.accept') }}
                  </el-dropdown-item>
                  <el-dropdown-item v-if="row.status === 'unconfirmed'" command="resend" :icon="IconMail" divided>
                    {{ t('application.portal.actions.resend') }}
                  </el-dropdown-item>
                  <el-dropdown-item
                    v-if="row.status === 'pending' || row.status === 'unconfirmed'"
                    command="reject"
                    :icon="IconBan"
                  >
                    {{ t('application.portal.actions.reject') }}
                  </el-dropdown-item>
                  <el-dropdown-item command="delete" :icon="IconTrash" class="danger-item" divided>
                    {{ t('application.portal.actions.delete') }}
                  </el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </template>
        </el-table-column>
      </el-table>
    </el-card>
  </div>
</template>
