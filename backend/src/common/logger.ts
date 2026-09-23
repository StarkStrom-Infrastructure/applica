type Meta = Record<string, unknown>

function format(level: string, message: string, meta?: Meta): string {
  const out = {
    timestamp: new Date().toISOString(),
    level,
    message,
    ...(meta && { meta }),
  }
  return JSON.stringify(out)
}

export const logger = {
  info: (message: string, meta?: Meta): void => {
    console.log(format('info', message, meta))
  },
  warn: (message: string, meta?: Meta): void => {
    console.warn(format('warn', message, meta))
  },
  error: (message: string, meta?: Meta): void => {
    console.error(format('error', message, meta))
  },
  debug: (message: string, meta?: Meta): void => {
    console.debug(format('debug', message, meta))
  },
}
