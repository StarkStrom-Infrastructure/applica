// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Wrapper around ElMessageBox.confirm that translates the default
 * Confirm/Cancel button text.
 *
 * ElMessageBox is an imperative call outside the component tree, so it does
 * not inherit the <el-config-provider> locale set up in app.vue - its
 * default button text would otherwise stay untranslated regardless of the
 * active app locale.
 *
 * Usage:
 * const { confirm } = useConfirm()
 * await confirm('Are you sure?', 'Confirm', { confirmButtonText: 'Delete' })
 */

import { ElMessageBox } from 'element-plus'
import type { ElMessageBoxOptions, MessageBoxData } from 'element-plus'

type Confirm = (message: string, title: string, options?: Partial<ElMessageBoxOptions>) => Promise<MessageBoxData>

export const useConfirm = (): { confirm: Confirm } => {
  const { t } = useI18n()

  const confirm: Confirm = (message, title, options) =>
    ElMessageBox.confirm(message, title, {
      confirmButtonText: t('common.confirm'),
      cancelButtonText: t('common.actions.cancel'),
      ...options,
    })

  return {
    confirm,
  }
}
