<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<script setup lang="ts">
definePageMeta({
  middleware: 'authorized',
})

/** licenses.json is generated from package metadata: only http(s) links are rendered */
function safeUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : undefined
  } catch {
    return undefined
  }
}

const { t, d } = useI18n()
const { appVersion, appCommit } = useRuntimeConfig().public

const sourceUrl = useSourceUrl()
const isRelease = /^v\d+\.\d+\.\d+/.test(appVersion)
const shortCommit = appCommit.slice(0, 7)
const versionUrl = isRelease
  ? `${sourceUrl}/releases/tag/${appVersion}`
  : appCommit
    ? `${sourceUrl}/commit/${appCommit}`
    : null

type LicenseEntry = {
  name: string
  version: string
  license: string
  repository: string | null
  publisher: string | null
}

type LicensesFile = {
  generatedAt: string
  frontend: LicenseEntry[]
  backend: LicenseEntry[]
}

// server: false - this is a static /public asset, which Nitro's internal SSR
// $fetch can't resolve (only the real static-asset middleware serves it), so
// fetch it client-side only.
const { data, error } = await useFetch<LicensesFile>('/licenses.json', { server: false })

const PAGE_SIZE = 25

type SortState = { prop: string; order: 'ascending' | 'descending' | null }

const frontendFilter = ref('')
const backendFilter = ref('')
const frontendPage = ref(1)
const backendPage = ref(1)
const frontendSort = ref<SortState>({ prop: 'name', order: 'ascending' })
const backendSort = ref<SortState>({ prop: 'name', order: 'ascending' })

const filteredFrontend = computed(() =>
  sortEntries(filterEntries(data.value?.frontend, frontendFilter.value), frontendSort.value)
)
const filteredBackend = computed(() =>
  sortEntries(filterEntries(data.value?.backend, backendFilter.value), backendSort.value)
)

const pagedFrontend = computed(() => paginate(filteredFrontend.value, frontendPage.value))
const pagedBackend = computed(() => paginate(filteredBackend.value, backendPage.value))

watch(frontendFilter, () => { frontendPage.value = 1 })
watch(backendFilter, () => { backendPage.value = 1 })

function filterEntries(entries: LicenseEntry[] | undefined, search: string): LicenseEntry[] {
  if (!entries) return []
  const term = search.trim().toLowerCase()
  if (!term) return entries
  return entries.filter(
    (e) => e.name.toLowerCase().includes(term) || e.license.toLowerCase().includes(term)
  )
}

function toSortState({ prop, order }: { prop: string | null; order: SortState['order'] }): SortState {
  return { prop: prop ?? '', order }
}

function sortEntries(entries: LicenseEntry[], sort: SortState): LicenseEntry[] {
  if (!sort.prop || !sort.order) return entries
  const prop = sort.prop as keyof LicenseEntry
  const dir = sort.order === 'ascending' ? 1 : -1
  return [...entries].sort((a, b) => String(a[prop] ?? '').localeCompare(String(b[prop] ?? '')) * dir)
}

function paginate(entries: LicenseEntry[], page: number): LicenseEntry[] {
  const start = (page - 1) * PAGE_SIZE
  return entries.slice(start, start + PAGE_SIZE)
}

function isCustomLicense(license: string): boolean {
  return /custom/i.test(license)
}

const hasCustomLicense = computed(() =>
  [...(data.value?.frontend ?? []), ...(data.value?.backend ?? [])].some((e) => isCustomLicense(e.license))
)
</script>

<template>
  <div class="m-4 space-y-4">
    <el-card>
      <div class="space-y-2">
        <h1 class="flex items-center gap-2 text-2xl font-bold">
          <span class="flex items-center justify-center w-9 h-9 rounded-lg bg-brand text-brand-text">
            <i class="i-mdi-information-outline text-xl" />
          </span>
          {{ t('about.title') }}
        </h1>
        <p class="text-sm text-text-secondary">
          {{ t('about.version') }}
          <a v-if="versionUrl" class="underline font-mono" :href="versionUrl" target="_blank">
            {{ isRelease ? appVersion : `${appVersion} (${shortCommit})` }}
          </a>
          <span v-else class="font-mono">{{ appVersion }}</span>
        </p>
        <i18n-t keypath="about.license.text" tag="p" class="text-sm">
          <template #license>
            <a
              class="underline"
              :href="`${sourceUrl}/blob/master/LICENSE`"
              target="_blank"
            >{{ t('about.license.linkText') }}</a>
          </template>
        </i18n-t>
        <i18n-t keypath="about.basedOn.text" tag="p" class="text-sm">
          <template #maintainer>
            <a class="underline" href="https://github.com/GoliathLabs" target="_blank">GoliathLabs</a>
          </template>
          <template #project>
            <a class="underline" href="https://github.com/k3dom/applica" target="_blank">k3dom/applica</a>
          </template>
          <template #author>
            <a class="underline" href="https://github.com/k3dom" target="_blank">k3dom</a>
          </template>
        </i18n-t>
        <p v-if="data" class="text-xs text-text-secondary">
          {{ t('about.generatedAt', { date: d(new Date(data.generatedAt), 'long') }) }}
        </p>
      </div>
    </el-card>

    <el-alert v-if="error" type="error" :closable="false" show-icon>
      {{ t('about.loadError', { message: error.message }) }}
    </el-alert>

    <el-card>
      <h2 class="text-xl font-semibold mb-4">
        {{ t('about.thirdPartyLicenses') }}
      </h2>
      <el-alert v-if="hasCustomLicense" type="warning" :closable="false" show-icon class="mb-4">
        <i18n-t keypath="about.customLicenseWarning" tag="span">
          <template #custom>
            <strong>Custom</strong>
          </template>
        </i18n-t>
      </el-alert>

      <el-tabs>
        <el-tab-pane :label="t('about.tabs.frontend', { count: data?.frontend.length ?? 0 })">
          <el-input
            v-model="frontendFilter"
            :prefix-icon="IconSearch"
            :placeholder="t('about.filterPlaceholder')"
            class="mb-3 max-w-sm"
          />
          <el-table :data="pagedFrontend" :default-sort="frontendSort.order ? { prop: frontendSort.prop, order: frontendSort.order } : undefined" @sort-change="frontendSort = toSortState($event)">
            <el-table-column prop="name" :label="t('about.columns.package')" sortable min-width="200" />
            <el-table-column prop="version" :label="t('about.columns.version')" sortable width="120" />
            <el-table-column prop="license" :label="t('about.columns.license')" sortable width="160">
              <template #default="{ row }">
                <el-tag :type="isCustomLicense(row.license) ? 'warning' : 'info'">
                  {{ row.license }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column :label="t('about.columns.repository')" min-width="260">
              <template #default="{ row }">
                <a v-if="safeUrl(row.repository)" class="underline" :href="safeUrl(row.repository)" target="_blank" rel="noopener noreferrer">{{ row.repository }}</a>
                <span v-else>—</span>
              </template>
            </el-table-column>
          </el-table>
          <el-pagination
            v-model:current-page="frontendPage"
            class="mt-3 justify-center"
            layout="prev, pager, next"
            :page-size="PAGE_SIZE"
            :total="filteredFrontend.length"
          />
        </el-tab-pane>
        <el-tab-pane :label="t('about.tabs.backend', { count: data?.backend.length ?? 0 })">
          <el-input
            v-model="backendFilter"
            :prefix-icon="IconSearch"
            :placeholder="t('about.filterPlaceholder')"
            class="mb-3 max-w-sm"
          />
          <el-table :data="pagedBackend" :default-sort="backendSort.order ? { prop: backendSort.prop, order: backendSort.order } : undefined" @sort-change="backendSort = toSortState($event)">
            <el-table-column prop="name" :label="t('about.columns.package')" sortable min-width="200" />
            <el-table-column prop="version" :label="t('about.columns.version')" sortable width="120" />
            <el-table-column prop="license" :label="t('about.columns.license')" sortable width="160">
              <template #default="{ row }">
                <el-tag :type="isCustomLicense(row.license) ? 'warning' : 'info'">
                  {{ row.license }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column :label="t('about.columns.repository')" min-width="260">
              <template #default="{ row }">
                <a v-if="safeUrl(row.repository)" class="underline" :href="safeUrl(row.repository)" target="_blank" rel="noopener noreferrer">{{ row.repository }}</a>
                <span v-else>—</span>
              </template>
            </el-table-column>
          </el-table>
          <el-pagination
            v-model:current-page="backendPage"
            class="mt-3 justify-center"
            layout="prev, pager, next"
            :page-size="PAGE_SIZE"
            :total="filteredBackend.length"
          />
        </el-tab-pane>
      </el-tabs>
    </el-card>
  </div>
</template>
