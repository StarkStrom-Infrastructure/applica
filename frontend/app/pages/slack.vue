<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<template>
  <div>
    <el-card class="m-4">
      <el-alert v-if="!userStore.isBoard" type="warning" :title="t('slack.noAccess')" :closable="false" show-icon />
      <el-alert v-else-if="disabled" type="info" :title="t('slack.disabled')" :closable="false" show-icon />
      <template v-else>
        <div class="flex flex-wrap items-center justify-between gap-2 pb-4">
          <h1 class="text-xl font-bold m-0">{{ t('slack.title') }}</h1>
          <div class="flex items-center gap-3">
            <span v-if="report?.fetchedAt" class="text-sm text-text-secondary">
              {{ t('slack.fetchedAt', { time: d(new Date(report.fetchedAt), 'long') }) }}
            </span>
            <el-button :icon="IconRefresh" :loading="loading || status?.running" @click="refresh">{{ t('slack.refresh') }}</el-button>
          </div>
        </div>
        <p class="text-sm text-text-secondary mt-0">{{ t('slack.hint') }}</p>

        <el-alert v-if="status?.running" type="info" :title="t('slack.running')" :closable="false" show-icon class="mb-4" />
        <el-alert
          v-if="status?.lastError"
          type="error"
          :title="t('slack.lastError', { time: status.lastAttemptAt ? d(new Date(status.lastAttemptAt), 'long') : '' })"
          :closable="false"
          show-icon
          class="mb-4"
        />
        <el-empty v-if="!report && !loading && !status?.running" :description="t('slack.notFetched')" />
        <el-alert v-if="report?.emailsMissing" type="warning" :title="t('slack.emailsMissing')" :closable="false" show-icon />
        <template v-else-if="report">
          <el-alert v-if="report.ldapDegraded" type="warning" :title="t('slack.ldapDegraded')" :closable="false" show-icon class="mb-4" />
          <div class="flex flex-wrap gap-2 pb-4">
            <el-tag type="info">{{ t('slack.counts.slackAccounts', { n: report.counts.slackAccounts }) }}</el-tag>
            <el-tag type="info">{{ t('slack.counts.activeMembers', { n: report.counts.activeMembers }) }}</el-tag>
            <el-tag :type="report.counts.slackWithoutMembership ? 'warning' : 'success'">
              {{ t('slack.counts.slackWithoutMembership', { n: report.counts.slackWithoutMembership }) }}
            </el-tag>
            <el-tag :type="report.counts.membersWithoutSlack ? 'warning' : 'success'">
              {{ t('slack.counts.membersWithoutSlack', { n: report.counts.membersWithoutSlack }) }}
            </el-tag>
          </div>

          <h2 class="text-lg font-semibold">{{ t('slack.withoutMembership.title') }}</h2>
          <p class="text-sm text-text-secondary mt-0">{{ t('slack.withoutMembership.hint') }}</p>
          <el-table :data="report.slackWithoutMembership" stripe>
            <template #empty>{{ t('slack.empty') }}</template>
            <el-table-column prop="name" :label="t('slack.columns.name')" min-width="160" />
            <el-table-column prop="email" :label="t('slack.columns.email')" min-width="220" />
            <el-table-column :label="t('slack.columns.endDate')" width="150">
              <template #default="{ row }">{{ row.endDate ? formatDate(row.endDate) : t('slack.noMember') }}</template>
            </el-table-column>
          </el-table>

          <h2 class="text-lg font-semibold mt-6">{{ t('slack.withoutSlack.title') }}</h2>
          <p class="text-sm text-text-secondary mt-0">{{ t('slack.withoutSlack.hint') }}</p>
          <el-table :data="report.membersWithoutSlack" stripe>
            <template #empty>{{ t('slack.empty') }}</template>
            <el-table-column prop="name" :label="t('slack.columns.name')" min-width="160" />
            <el-table-column prop="email" :label="t('slack.columns.email')" min-width="220" />
          </el-table>

          <template v-if="report.likelyMatches.length">
            <h2 class="text-lg font-semibold mt-6">{{ t('slack.likely.title') }}</h2>
            <p class="text-sm text-text-secondary mt-0">{{ t('slack.likely.hint') }}</p>
            <el-table :data="report.likelyMatches" stripe>
              <el-table-column prop="slack.name" :label="t('slack.likely.slack')" min-width="160" />
              <el-table-column prop="slack.email" :label="t('slack.columns.email')" min-width="220" />
              <el-table-column prop="member.name" :label="t('slack.likely.member')" min-width="160" />
              <el-table-column prop="member.email" :label="t('slack.likely.memberEmail')" min-width="220" />
            </el-table>
          </template>

          <template v-if="report.unmatchedGuests.length">
            <h2 class="text-lg font-semibold mt-6">{{ t('slack.guests.title') }}</h2>
            <p class="text-sm text-text-secondary mt-0">{{ t('slack.guests.hint') }}</p>
            <el-table :data="report.unmatchedGuests" stripe>
              <el-table-column prop="name" :label="t('slack.columns.name')" min-width="160" />
              <el-table-column prop="email" :label="t('slack.columns.email')" min-width="220" />
            </el-table>
          </template>
        </template>
      </template>
    </el-card>
  </div>
</template>

<script setup lang="ts">
/** The board's comparison of the Slack workspace with the memberships (GET /slack/report, POST /slack/refresh). */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { SlackReport, SlackResponse, SlackStatus } from '~/types/slack'

definePageMeta({ middleware: 'authorized' })

const { t, d } = useI18n()
const userStore = useUserStore()
const notify = useNotification()
const { settings } = usePublicSettings()

const report = ref<SlackReport | null>(null)
const status = ref<SlackStatus | null>(null)
const loading = ref(false)
const disabled = computed(() => !settings.value.slackEnabled)
const poller = createPoller(2000)

const formatDate = (iso: string): string => d(new Date(`${iso}T00:00:00`), 'short')

async function load(path: string, method: 'GET' | 'POST'): Promise<void> {
  poller.stop()
  loading.value = true
  try {
    const res = await useNuxtApp().$api<Partial<SlackResponse>>(path, { method })
    status.value = res.status ?? null
    if (method === 'GET') report.value = res.report ?? null
    // A fetch runs in the background: look again until it is done
    if (res.status?.running || method === 'POST') poller.schedule(() => void load('/slack/report', 'GET'))
  } catch (err) {
    notify.error(t('slack.failed'), { data: err })
  } finally {
    loading.value = false
  }
}

const refresh = (): Promise<void> => load('/slack/refresh', 'POST')

onMounted(() => {
  if (userStore.isBoard && !disabled.value) void load('/slack/report', 'GET')
})
onBeforeUnmount(poller.dispose)
</script>
