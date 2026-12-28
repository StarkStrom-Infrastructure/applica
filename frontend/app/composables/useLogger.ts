// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Composable for structured logging with proper log levels
 * Supports: debug, info, warn, error
 * 
 * Usage:
 * const logger = useLogger('ComponentName')
 * logger.debug('Message', data)
 * logger.info('User action', { userId: 123 })
 * logger.warn('Deprecation notice', { feature: 'old-api' })
 * logger.error('Error occurred', error)
 */

type LogLevel = 'debug' | 'info' | 'warn' | 'error'

type LogEntry = {
  timestamp: string
  level: LogLevel
  source: string
  message: string
  data?: unknown
}

const isDevelopment = process.env.NODE_ENV === 'development'

export const useLogger = (source: string): { debug: (msg: string, data?: unknown) => void; info: (msg: string, data?: unknown) => void; warn: (msg: string, data?: unknown) => void; error: (msg: string, data?: unknown) => void } => {
  const formatTimestamp = (): string => {
    const now = new Date()
    return now.toISOString()
  }

  const getLogStyle = (level: LogLevel): string => {
    const styles: Record<LogLevel, string> = {
      debug: 'color: #666; font-style: italic;',
      info: 'color: #0066cc; font-weight: bold;',
      warn: 'color: #ff9900; font-weight: bold;',
      error: 'color: #cc0000; font-weight: bold;',
    }
    return styles[level]
  }

  const log = (level: LogLevel, message: string, data?: unknown): void => {
    const entry: LogEntry = {
      timestamp: formatTimestamp(),
      level,
      source,
      message,
      data,
    }

    const prefix = `[${entry.timestamp}] [${level.toUpperCase()}] [${source}]`
    const style = getLogStyle(level)

    if (isDevelopment) {
      if (data) {
        console.log(`%c${prefix} ${message}`, style, data)
      } else {
        console.log(`%c${prefix} ${message}`, style)
      }
    } else {
      // In production, only log warnings and errors
      if (level === 'warn' || level === 'error') {
        if (data) {
          console.log(prefix, message, data)
        } else {
          console.log(prefix, message)
        }
      }
    }
  }

  return {
    debug: (message: string, data?: unknown): void => log('debug', message, data),
    info: (message: string, data?: unknown): void => log('info', message, data),
    warn: (message: string, data?: unknown): void => log('warn', message, data),
    error: (message: string, data?: unknown): void => log('error', message, data),
  }
}
