<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<script setup lang="ts">
/**
 * Label, hint and error message around a form control - the public
 * application form uses its own validation (not vee-validate), so it can't
 * use FormInputText.
 *
 * By default the control sits inside the <label>, which associates the two
 * without needing an id on the Element Plus component. Set `wrap` to false
 * for controls that aren't a single input: a click anywhere inside a label
 * activates the first labelable element in it, which would e.g. hit the
 * clear button of the signature pad.
 */
withDefaults(
  defineProps<{
    label?: string
    hint?: string
    error?: string
    wrap?: boolean
  }>(),
  { label: '', hint: '', error: '', wrap: true }
)
</script>

<template>
  <div class="flex flex-col gap-2">
    <component :is="label && wrap ? 'label' : 'div'" class="flex flex-col gap-2">
      <span v-if="label" class="text-sm font-semibold">{{ label }}</span>
      <slot />
    </component>
    <small v-if="hint" class="text-text-secondary">{{ hint }}</small>
    <small v-if="error" role="alert" class="text-[--el-color-danger]">{{ error }}</small>
  </div>
</template>
