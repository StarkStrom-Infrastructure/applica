<script setup lang="ts">
definePageMeta({
  middleware: ['authorized'],
})

// Redirect to members page
await navigateTo('/members')
</script>

<template>
  <div/>
</template>
