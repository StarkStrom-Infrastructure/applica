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
