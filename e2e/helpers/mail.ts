// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
const MAILCATCHER = process.env['E2E_MAILCATCHER_URL'] || 'http://localhost:1080'

type Message = { id: number; subject: string; recipients: string[] }

/** Waits for a mail to the given address whose subject matches */
export async function waitForMail(recipient: string, subject: RegExp, timeoutMs = 30_000): Promise<Message> {
  const deadline = Date.now() + timeoutMs

  while (Date.now() < deadline) {
    const messages = (await (await fetch(`${MAILCATCHER}/messages`)).json()) as Message[]
    const hit = messages
      .reverse()
      .find((m) => subject.test(m.subject) && m.recipients.some((r) => r.includes(recipient)))

    if (hit) {
      return hit
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }

  throw new Error(`No mail to ${recipient} matching ${subject} within ${timeoutMs}ms`)
}

export async function mailBody(id: number): Promise<string> {
  return (await fetch(`${MAILCATCHER}/messages/${id}.plain`)).text()
}

export async function mailAttachments(id: number): Promise<Array<{ filename: string; type: string; size: number }>> {
  const message = (await (await fetch(`${MAILCATCHER}/messages/${id}.json`)).json()) as {
    attachments?: Array<{ filename: string; type: string; size: number }>
  }
  return message.attachments ?? []
}
