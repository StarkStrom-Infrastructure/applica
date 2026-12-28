<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<template>
  <div>
    <el-card class="m-4">
      <div class="flex flex-wrap items-center justify-between gap-2 pb-4">
        <h1 class="text-xl font-bold m-0">{{ t('groups.title') }}</h1>
        <el-select v-model="selected" style="width: 16rem" :placeholder="t('groups.select')" :aria-label="t('groups.select')">
          <el-option v-for="g in groupsStore.groups" :key="g.name" :label="g.name" :value="g.name" />
        </el-select>
      </div>
      <el-alert v-if="!groupsStore.allowed" type="info" :title="t('groups.none')" :closable="false" show-icon />
      <template v-else>
        <p class="text-sm text-text-secondary mt-0">{{ t('groups.hint') }}</p>
        <div class="flex flex-wrap gap-2 pb-4">
          <el-select
            v-model="candidate"
            style="width: 20rem"
            filterable
            remote
            clearable
            :remote-method="search"
            :loading="searching"
            :placeholder="t('groups.addPlaceholder')"
            :aria-label="t('groups.addPlaceholder')"
          >
            <el-option v-for="u in candidates" :key="u.uid" :label="`${u.cn} (${u.uid})`" :value="u.uid" />
          </el-select>
          <el-button type="primary" :disabled="!candidate" :loading="saving" @click="add">{{ t('groups.add') }}</el-button>
        </div>

        <el-table v-loading="loading" :data="members" stripe>
          <template #empty>{{ t('groups.empty') }}</template>
          <el-table-column :label="t('groups.columns.name')" min-width="200">
            <template #default="{ row }">{{ row.name || t('groups.noAccount') }}</template>
          </el-table-column>
          <el-table-column prop="uid" :label="t('groups.columns.uid')" min-width="160" />
          <el-table-column width="130">
            <template #default="{ row }">
              <el-button type="danger" plain size="small" :disabled="saving" @click="remove(row as Member)">{{ t('groups.remove') }}</el-button>
            </template>
          </el-table-column>
        </el-table>
      </template>
    </el-card>
  </div>
</template>

<script setup lang="ts">
/** Members of the groups this user may manage (GET /groups, /groups/:name/members). */
import { onMounted, ref, watch } from 'vue'

type Member = { uid: string; name: string }
type Candidate = { uid: string; cn: string }

definePageMeta({ middleware: 'authorized' })

const { t } = useI18n()
const notify = useNotification()
const { confirm } = useConfirm()
const groupsStore = useGroupsStore()

const selected = ref('')
const members = ref<Member[]>([])
const candidate = ref('')
const candidates = ref<Candidate[]>([])
const loading = ref(false)
const saving = ref(false)
const searching = ref(false)

const membersPath = (): string => `/groups/${encodeURIComponent(selected.value)}/members`

async function load(): Promise<void> {
  if (!selected.value) return
  loading.value = true
  const name = selected.value
  try {
    const res = await useNuxtApp().$api<{ members: Member[] }>(membersPath())
    // A slow answer for the group chosen before must not fill the current one
    if (name === selected.value) members.value = res.members
  } catch (err) {
    members.value = []
    notify.error(t('groups.loadFailed'), { data: err })
  } finally {
    loading.value = false
  }
}

async function search(query: string): Promise<void> {
  if (query.trim().length < 2) {
    candidates.value = []
    return
  }
  searching.value = true
  try {
    const res = await useNuxtApp().$api<{ users: Candidate[] }>('/ldap/users', { query: { search: query.trim(), limit: 20 } })
    candidates.value = res.users
  } catch (err) {
    notify.error(t('groups.loadFailed'), { data: err })
  } finally {
    searching.value = false
  }
}

async function write(path: string, options: { method: 'POST' | 'DELETE'; body?: { uid: string } }, done: string): Promise<void> {
  saving.value = true
  try {
    await useNuxtApp().$api(path, options)
    notify.success(done)
    await load()
  } catch (err) {
    notify.error(t('groups.saveFailed'), { data: err })
  } finally {
    saving.value = false
  }
}

async function add(): Promise<void> {
  await write(membersPath(), { method: 'POST', body: { uid: candidate.value } }, t('groups.added'))
  candidate.value = ''
}

async function remove(member: Member): Promise<void> {
  const text = t('groups.confirmRemove', { user: member.name || member.uid, group: selected.value })
  try {
    await confirm(text, t('groups.remove'), { type: 'warning' })
  } catch {
    return
  }
  await write(`${membersPath()}/${encodeURIComponent(member.uid)}`, { method: 'DELETE' }, t('groups.removed'))
}

watch(selected, () => {
  members.value = []
  candidate.value = ''
  void load()
})

onMounted(async () => {
  await groupsStore.fetchGroups()
  selected.value = groupsStore.groups[0]?.name ?? ''
})
</script>
