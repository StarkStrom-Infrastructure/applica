<script setup lang="ts">
definePageMeta({
  middleware: 'member',
})

const { t, d } = useI18n()
const store = useMyDataStore()

await useAsyncData('my-data', async () => {
  await store.fetch()
  return true
})

const m = computed(() => store.data)
const empty = computed(() => t('myData.empty'))
const show = (value: string | null | undefined): string => value || empty.value
const date = (value: string | null): string => (value ? d(new Date(value), 'short') : empty.value)

const street = computed(() => [m.value?.street, m.value?.houseNumber].filter(Boolean).join(' '))
const town = computed(() => [m.value?.postalCode, m.value?.city].filter(Boolean).join(' '))
const address = computed(() => [street.value, town.value].filter(Boolean).join(', '))
</script>

<template>
  <div class="max-w-3xl mx-auto p-4">
    <h1 class="text-2xl font-semibold mb-2">{{ t('myData.title') }}</h1>
    <p class="mb-4 text-sm opacity-80">{{ t('myData.hint') }}</p>

    <el-alert
      v-if="store.notLinked"
      type="warning"
      :title="t('myData.notLinked.title')"
      :description="t('myData.notLinked.text')"
      :closable="false"
      show-icon
    />
    <el-alert
      v-else-if="store.ambiguous"
      type="warning"
      :title="t('myData.ambiguous.title')"
      :description="t('myData.ambiguous.text')"
      :closable="false"
      show-icon
    />
    <el-alert v-else-if="store.failed" type="error" :title="t('myData.failed')" :closable="false" show-icon />

    <template v-else-if="m">
      <el-descriptions :title="t('myData.sections.personal')" :column="1" border class="mb-4">
        <el-descriptions-item :label="t('myData.fields.membershipNumber')">{{ show(m.membershipNumber) }}</el-descriptions-item>
        <el-descriptions-item :label="t('myData.fields.name')">{{ m.firstName }} {{ m.lastName }}</el-descriptions-item>
        <el-descriptions-item :label="t('myData.fields.address')">{{ show(address) }}</el-descriptions-item>
      </el-descriptions>

      <el-descriptions :title="t('myData.sections.contact')" :column="1" border class="mb-4">
        <el-descriptions-item :label="t('myData.fields.phoneMobile')">{{ show(m.phoneMobile) }}</el-descriptions-item>
        <el-descriptions-item :label="t('myData.fields.phoneLandline')">{{ show(m.phoneLandline) }}</el-descriptions-item>
        <el-descriptions-item :label="t('myData.fields.emailPrivate')">{{ show(m.emailPrivate) }}</el-descriptions-item>
        <el-descriptions-item :label="t('myData.fields.emailUniversity')">{{ show(m.emailUniversity) }}</el-descriptions-item>
      </el-descriptions>

      <el-descriptions :title="t('myData.sections.emergency')" :column="1" border class="mb-4">
        <el-descriptions-item :label="t('myData.fields.emergencyName')">{{ show(m.emergencyContactName) }}</el-descriptions-item>
        <el-descriptions-item :label="t('myData.fields.emergencyPhone')">{{ show(m.emergencyContactPhone) }}</el-descriptions-item>
      </el-descriptions>

      <el-descriptions :title="t('myData.sections.membership')" :column="1" border class="mb-4">
        <el-descriptions-item :label="t('myData.fields.membershipType')">{{ t(`members.form.membershipType.options.${m.membershipType}`) }}</el-descriptions-item>
        <el-descriptions-item :label="t('myData.fields.start')">{{ date(m.membershipStartDate) }}</el-descriptions-item>
        <el-descriptions-item :label="t('myData.fields.end')">{{ m.membershipEndDate ? date(m.membershipEndDate) : t('myData.ongoing') }}</el-descriptions-item>
      </el-descriptions>

      <el-descriptions :title="t('myData.sections.banking')" :column="1" border class="mb-4">
        <el-descriptions-item :label="t('myData.fields.paymentMethod')">{{ t(`members.form.paymentMethod.options.${m.paymentMethod}`) }}</el-descriptions-item>
        <el-descriptions-item :label="t('myData.fields.accountHolder')">{{ show(m.accountHolder) }}</el-descriptions-item>
        <el-descriptions-item :label="t('myData.fields.iban')">{{ show(m.ibanMasked) }}</el-descriptions-item>
        <el-descriptions-item :label="t('myData.fields.bic')">{{ show(m.bic) }}</el-descriptions-item>
      </el-descriptions>
    </template>
  </div>
</template>
