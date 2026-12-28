<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-FileCopyrightText: 2024 k3dom <https://github.com/k3dom>
  SPDX-License-Identifier: GPL-3.0-only
-->
<script setup lang="ts">
import { kebabCase } from 'change-case'

type Props = {
  name: string
  label: string
  type?: string
}

const { name, label, type = 'text' } = defineProps<Props>()
const { value, errorMessage, meta } = useField<string>(name)

const kebabName = computed(() => kebabCase(name))
</script>

<template>
  <div class="flex flex-col gap-2">
    <label :for="kebabName">{{ label }}</label>
    <el-input
      v-if="type === 'area'"
      :id="kebabName"
      v-model="value"
      :name="name"
      v-bind="$attrs"
      type="textarea"
      :class="{ 'is-error': !!errorMessage }"
    />
    <el-input
      v-else
      :id="kebabName"
      v-model="value"
      :name="name"
      v-bind="$attrs"
      :type="type"
      :class="{ 'is-error': !!errorMessage }"
    />
    <small v-if="errorMessage && meta.touched" :id="kebabName + '-help'" class="text-[--el-color-danger]">
      {{ errorMessage }}
    </small>
  </div>
</template>
