<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-FileCopyrightText: 2024 k3dom <https://github.com/k3dom>
  SPDX-License-Identifier: GPL-3.0-only
-->
<template>
  <div class="flex flex-col min-h-full">
    <AppHeader />
    <main class="flex-1">
      <slot />
    </main>
    <AppFooter />
  </div>
</template>
