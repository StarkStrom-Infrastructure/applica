<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-FileCopyrightText: 2024 k3dom <https://github.com/k3dom>
  SPDX-License-Identifier: GPL-3.0-only
-->
<script setup lang="ts">
definePageMeta({
  middleware: ['member'],
})

// Portal users to the members page, members to their own data
await navigateTo(homePathFor(useUserStore().user))
</script>

<template>
  <div/>
</template>
