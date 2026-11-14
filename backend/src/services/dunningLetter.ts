import PDFDocument from 'pdfkit'
import { interpolate } from '../i18n/interpolate'
import deDunning from '../i18n/locales/de/dunning.json'
import enDunning from '../i18n/locales/en/dunning.json'
import { bilingual, escapeHtml, type MailContent } from './emailService'

/**
 * The text of a dunning notice, as a pure function of its data: the mail, the
 * attached PDF and the preview all come from here. German is the club's
 * wording; English is a courtesy translation, not reviewed by the board.
 */

type Locale = 'de' | 'en'
const COPY: Record<Locale, typeof deDunning> = { de: deDunning, en: enDunning }

/** One returned direct debit of a return-debit case (Rücklastschrift-Info) */
export type ReturnLine = { amountCents: number; feeCents: number; mandateRef: string; collectionDate: string }

export type DunningLetter = {
  stage: 1 | 2
  /** Set for the notice of a returned direct debit: its text replaces the semester fee text */
  returnItems?: ReturnLine[]
  firstName: string
  lastName: string
  membershipNumber: string | null
  street: string | null
  houseNumber: string | null
  postalCode: string | null
  city: string | null
  membershipEndDate: string | null
  semesters: string[]
  semesterFeeCents: number
  chargebackFeeCents: number
  amountCents: number
  dueDate: string
  firstSentAt: Date | null
  previousDueDate: string | null
  signerName: string
  signerPhone: string | null
  freeText: string | null
  bankDetails: string
  footer: string
  issuedAt: Date
}

/** The letter as stored with its case: every input of the PDF, dates as ISO strings */
export const snapshotOf = (letter: DunningLetter): Record<string, unknown> =>
  JSON.parse(JSON.stringify(letter)) as Record<string, unknown>

/** Back from the stored JSON; null if it is not a letter (then the caller falls back) */
export function letterFromSnapshot(raw: unknown): DunningLetter | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const issuedAt = new Date(String(o['issuedAt']))
  const firstSentAt = o['firstSentAt'] ? new Date(String(o['firstSentAt'])) : null
  if (
    (o['stage'] !== 1 && o['stage'] !== 2) ||
    !Array.isArray(o['semesters']) ||
    typeof o['dueDate'] !== 'string' ||
    typeof o['bankDetails'] !== 'string' ||
    Number.isNaN(issuedAt.getTime()) ||
    (firstSentAt && Number.isNaN(firstSentAt.getTime()))
  ) {
    return null
  }
  return { ...(o as unknown as DunningLetter), issuedAt, firstSentAt }
}

/** A calendar day stays that day; a moment in time is shown as the club's local day */
const formatDate = (date: string | Date, locale: Locale): string =>
  new Date(date).toLocaleDateString(COPY[locale].dateLocale, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: typeof date === 'string' ? 'UTC' : 'Europe/Berlin',
  })

export const formatMoney = (cents: number, locale: Locale): string =>
  new Intl.NumberFormat(COPY[locale].dateLocale, { style: 'currency', currency: 'EUR' })
    // Plain spaces instead of the no-break space Intl puts before the currency
    .format(cents / 100)
    .replace(/\s/g, ' ')

export const semesterLabel = (semester: string, locale: Locale): string => {
  const [kind, period] = semester.split(' ') as ['WS' | 'SS', string]
  return interpolate(COPY[locale].semester[kind], { period })
}

const joinSemesters = (semesters: string[], locale: Locale): string => {
  const labels = semesters.map((s) => semesterLabel(s, locale))
  const last = labels.pop() as string
  return labels.length ? `${labels.join(', ')} ${COPY[locale].and} ${last}` : last
}

const paymentReference = (letter: DunningLetter, locale: Locale): string =>
  interpolate(COPY[locale].referenceValue, {
    name: letter.membershipNumber || `${letter.firstName} ${letter.lastName}`,
  })

/** The paragraphs between salutation and closing */
const buildReturnParagraphs = (letter: DunningLetter, locale: Locale): string[] => {
  const copy = COPY[locale].returned
  const lines = letter.returnItems as ReturnLine[]
  const paragraphs: string[] = []
  if (letter.stage === 2 && letter.firstSentAt && letter.previousDueDate) {
    paragraphs.push(
      interpolate(copy.secondIntro, {
        firstSent: formatDate(letter.firstSentAt, locale),
        previousDue: formatDate(letter.previousDueDate, locale),
      })
    )
  } else {
    paragraphs.push(copy.intro)
  }
  paragraphs.push(
    lines
      .map((l) =>
        interpolate(copy.line, {
          date: formatDate(l.collectionDate, locale),
          amount: formatMoney(l.amountCents, locale),
          mandate: l.mandateRef,
        })
      )
      .join('\n')
  )
  if (letter.chargebackFeeCents > 0) {
    paragraphs.push(interpolate(copy.fee, { fee: formatMoney(letter.chargebackFeeCents, locale) }))
  }
  if (letter.freeText) paragraphs.push(letter.freeText)
  paragraphs.push(
    interpolate(copy.payment, {
      amount: formatMoney(letter.amountCents, locale),
      dueDate: formatDate(letter.dueDate, locale),
    })
  )
  paragraphs.push(
    [
      COPY[locale].bank,
      letter.bankDetails,
      interpolate(COPY[locale].reference, { reference: interpolate(copy.referenceValue, { name: letter.membershipNumber || `${letter.firstName} ${letter.lastName}` }) }),
    ].join('\n')
  )
  paragraphs.push(COPY[locale].thanks)
  return paragraphs
}

export const buildParagraphs = (letter: DunningLetter, locale: Locale): string[] => {
  if (letter.returnItems) return buildReturnParagraphs(letter, locale)
  const copy = COPY[locale]
  const number = letter.semesters.length === 1 ? 'one' : 'many'
  const semesters = joinSemesters(letter.semesters, locale)
  const terminated = letter.membershipEndDate !== null
  const paragraphs: string[] = []

  if (letter.stage === 2 && letter.firstSentAt && letter.previousDueDate) {
    paragraphs.push(
      interpolate(copy.secondIntro[number], {
        firstSent: formatDate(letter.firstSentAt, locale),
        previousDue: formatDate(letter.previousDueDate, locale),
        semesters,
      })
    )
  } else if (terminated) {
    paragraphs.push(copy.terminatedIntro[number])
  } else {
    paragraphs.push(interpolate(copy.intro[number], { semesters }))
  }

  if (letter.stage === 1 && terminated) {
    paragraphs.push(
      interpolate(copy.terminated[number], {
        endDate: formatDate(letter.membershipEndDate as string, locale),
        semesters,
      })
    )
  }
  if (letter.freeText) paragraphs.push(letter.freeText)
  paragraphs.push(
    interpolate(copy.obligations, { semesterFee: formatMoney(letter.semesterFeeCents, locale) })
  )
  paragraphs.push(
    interpolate(copy.payment, {
      amount: formatMoney(letter.amountCents, locale),
      dueDate: formatDate(letter.dueDate, locale),
    })
  )
  if (letter.chargebackFeeCents > 0) {
    paragraphs.push(
      interpolate(copy.chargeback, { chargebackFee: formatMoney(letter.chargebackFeeCents, locale) })
    )
  }
  paragraphs.push(
    [
      copy.bank,
      letter.bankDetails,
      interpolate(copy.reference, { reference: paymentReference(letter, locale) }),
    ].join('\n')
  )
  if (!terminated) paragraphs.push(copy.thanks)
  return paragraphs
}

const signatureLines = (letter: DunningLetter, locale: Locale): string[] => {
  const copy = COPY[locale]
  return [
    letter.signerName,
    copy.role,
    ...(letter.signerPhone ? [interpolate(copy.phone, { phone: letter.signerPhone })] : []),
  ]
}

const htmlLines = (text: string): string => escapeHtml(text).replace(/\n/g, '<br/>')

const mailInLocale = (letter: DunningLetter, locale: Locale): MailContent => {
  const copy = COPY[locale]
  const paragraphs = buildParagraphs(letter, locale)
  const signature = signatureLines(letter, locale).join('\n')
  const blocks = [copy.salutation, ...paragraphs, copy.closing, signature]
  return {
    subject: letter.returnItems
      ? letter.stage === 2 ? copy.returned.subject.second : copy.returned.subject.first
      : letter.stage === 2 ? copy.subject.second : copy.subject.first,
    text: blocks.join('\n\n'),
    html: blocks.map((block) => `<p>${htmlLines(block)}</p>`).join('\n'),
  }
}

/** The club's footer comes once, after both languages */
export const composeDunningEmail = (letter: DunningLetter): MailContent => {
  const mail = bilingual(mailInLocale(letter, 'de'), mailInLocale(letter, 'en'))
  return {
    subject: mail.subject,
    text: `${mail.text}\n--\n${letter.footer}\n`,
    html: `${mail.html}\n<p style="color: #666666; font-size: 0.9em;">${htmlLines(letter.footer)}</p>`,
  }
}

/** The PDF is German only: it is the club's formal notice */
export const generateDunningPdf = (letter: DunningLetter): Promise<Uint8Array<ArrayBuffer>> =>
  new Promise((resolve, reject) => {
    const copy = COPY.de
    const doc = new PDFDocument({ size: 'A4', margin: 60 })
    const chunks: Buffer[] = []
    doc.on('data', (chunk) => chunks.push(chunk))
    doc.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))))
    doc.on('error', reject)

    const address = [
      `${letter.firstName} ${letter.lastName}`,
      [letter.street, letter.houseNumber].filter(Boolean).join(' '),
      [letter.postalCode, letter.city].filter(Boolean).join(' '),
    ].filter(Boolean)

    doc.font('Helvetica').fontSize(11).text(formatDate(letter.issuedAt, 'de'), { align: 'right' })
    doc.text(address.join('\n'))
    doc.moveDown(2)
    doc.font('Helvetica-Bold').fontSize(13)
    doc.text(
      letter.returnItems
        ? letter.stage === 2 ? copy.returned.pdfHeading.second : copy.returned.pdfHeading.first
        : letter.stage === 2 ? copy.pdf.heading.second : copy.pdf.heading.first
    )
    doc.font('Helvetica').fontSize(11)
    if (letter.membershipNumber) {
      doc.text(interpolate(copy.pdf.membershipNumber, { number: letter.membershipNumber }))
    }
    doc.moveDown()

    const line = (label: string, cents: number): void => {
      doc.text(`${label}: ${formatMoney(cents, 'de')}`)
    }
    for (const item of letter.returnItems ?? []) {
      line(
        interpolate(copy.returned.pdfLine, { date: formatDate(item.collectionDate, 'de') }),
        item.amountCents
      )
    }
    for (const semester of letter.returnItems ? [] : letter.semesters) {
      line(
        interpolate(copy.pdf.feeLine, { semester: semesterLabel(semester, 'de') }),
        letter.semesterFeeCents
      )
    }
    if (letter.chargebackFeeCents > 0) line(letter.returnItems ? copy.returned.pdfFee : copy.pdf.chargebackLine, letter.chargebackFeeCents)
    doc.font('Helvetica-Bold')
    line(copy.pdf.total, letter.amountCents)
    doc.text(interpolate(copy.pdf.due, { dueDate: formatDate(letter.dueDate, 'de') }))
    doc.font('Helvetica').moveDown()

    doc.text(copy.salutation).moveDown()
    for (const paragraph of buildParagraphs(letter, 'de')) {
      doc.text(paragraph, { lineGap: 2 }).moveDown()
    }
    doc.text(copy.closing).moveDown()
    doc.text(signatureLines(letter, 'de').join('\n')).moveDown(2)
    doc.fontSize(8).fillColor('#555555').text(letter.footer)
    doc.end()
  })
