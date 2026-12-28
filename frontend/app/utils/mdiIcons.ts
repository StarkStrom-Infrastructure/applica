// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
// Iconify `mdi` icons rendered via mdiIcon() in icons.ts. UnoCSS can't see
// class names built at runtime, so these are safelisted in uno.config.ts -
// add any new mdiIcon() name here or it will render as an empty <i>.
export const MDI_ICONS = ['file-pdf-box', 'lightbulb-on-outline', 'account-plus', 'menu'] as const

export type MdiIconName = (typeof MDI_ICONS)[number]
