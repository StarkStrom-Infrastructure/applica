// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Unified notification composable that combines Toast notifications with console logging
 * Use this for user-facing feedback and error handling
 *
 * Usage:
 * const notify = useNotification()
 * notify.success('Member created successfully')
 * notify.error('Failed to save member', error)
 * notify.warn('Data may be outdated')
 * notify.info('Loading data...')
 */

import { ElNotification } from 'element-plus'

export type NotificationOptions = {
  /** Notification title */
  title?: string
  /** Additional data to log to console */
  data?: unknown
  /** Notification duration in ms (default: 3000 for success/info, 5000 for warn/error) */
  life?: number
}

type Notify = (message: string, options?: NotificationOptions) => void

export const useNotification = (): { success: Notify; error: Notify; warn: Notify; info: Notify } => {
  const logger = useLogger('Notification')
  // Not useI18n(): it throws outside a component's setup, e.g. in the API plugin's error hook
  const { t } = useNuxtApp().$i18n

  const success: Notify = (message, options) => {
    logger.info(`SUCCESS: ${message}`, options?.data)

    ElNotification({
      type: 'success',
      title: options?.title || t('common.notify.success'),
      message,
      duration: options?.life || 3000,
    })
  }

  const error: Notify = (message, options) => {
    logger.error(`ERROR: ${message}`, options?.data)

    ElNotification({
      type: 'error',
      title: options?.title || t('common.notify.error'),
      message,
      duration: options?.life || 5000,
    })
  }

  const warn: Notify = (message, options) => {
    logger.warn(`WARN: ${message}`, options?.data)

    ElNotification({
      type: 'warning',
      title: options?.title || t('common.notify.warning'),
      message,
      duration: options?.life || 4000,
    })
  }

  const info: Notify = (message, options) => {
    logger.info(`INFO: ${message}`, options?.data)

    ElNotification({
      type: 'info',
      title: options?.title || t('common.notify.info'),
      message,
      duration: options?.life || 3000,
    })
  }

  return {
    success,
    error,
    warn,
    info,
  }
}
