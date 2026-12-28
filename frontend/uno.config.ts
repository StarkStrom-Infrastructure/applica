// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-FileCopyrightText: 2024 k3dom <https://github.com/k3dom>
// SPDX-License-Identifier: GPL-3.0-only
import { defineConfig, presetUno, presetAttributify, presetIcons } from 'unocss'
import { MDI_ICONS } from './app/utils/mdiIcons'

// Maps the app's surface-*/text-*/primary/brand utility classes (bg-surface-section,
// text-text-secondary, ...) onto Element Plus's CSS custom properties, so utility
// classes and Element Plus components always share one palette (see main.css).
export default defineConfig({
  safelist: MDI_ICONS.map((name) => `i-mdi-${name}`),
  presets: [
    presetUno(),
    presetAttributify(),
    presetIcons({
      // Iconify's `mdi` (Material Design Icons) set, for the few icons
      // @element-plus/icons-vue doesn't have, e.g. i-mdi-lightbulb-on-outline
      scale: 1.2,
      // Without this an <i> icon is inline and ignores its width/height,
      // collapsing to a tiny square outside flex containers (e.g. dropdown items)
      extraProperties: {
        'display': 'inline-block',
        'vertical-align': 'middle',
      },
      // Registered explicitly: auto-discovery of @iconify-json/mdi fails in
      // this setup ("failed to load icon"), silently dropping every i-mdi-*
      // class from the production CSS
      collections: {
        mdi: () => import('@iconify-json/mdi/icons.json').then((i) => i.default),
      },
    }),
  ],
  theme: {
    colors: {
      'surface': {
        ground: 'var(--el-bg-color-page)',
        section: 'var(--el-bg-color)',
        card: 'var(--el-bg-color-overlay)',
        overlay: 'var(--el-bg-color-overlay)',
        border: 'var(--el-border-color)',
        hover: 'var(--el-fill-color-light)',
      },
      'text': {
        color: 'var(--el-text-color-primary)',
        secondary: 'var(--el-text-color-regular)',
        muted: 'var(--el-text-color-secondary)',
      },
      // Brand orange as a surface, with its AA-compliant text color
      // (see main.css) - e.g. `bg-brand text-brand-text`
      'brand': {
        DEFAULT: 'var(--app-brand)',
        text: 'var(--app-on-brand)',
      },
      'primary': {
        DEFAULT: 'var(--el-color-primary)',
        text: '#ffffff',
      },
    },
  },
})
