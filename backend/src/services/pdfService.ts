// SPDX-FileCopyrightText: 2025-2026 GoliathLabs and contributors <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-only
import PDFDocument from 'pdfkit'
import { readFileSync } from 'node:fs'
import { HTTPException } from 'hono/http-exception'
import { StatusCodes } from 'http-status-codes'
import { getConfig } from '../config'
import { logger } from '../common/logger'
import { blackenPngInk } from '../common/pngInk'
import { pdfBytes } from './pdfBytes'
import { getMemberById } from './memberService'
import deTermination from '../i18n/locales/de/termination.json'
import enTermination from '../i18n/locales/en/termination.json'
import deApplicationPdf from '../i18n/locales/de/applicationPdf.json'
import enApplicationPdf from '../i18n/locales/en/applicationPdf.json'
import { getAcknowledgementRecord } from './instructionService'
import deInstructionPdf from '../i18n/locales/de/instructionPdf.json'
import enInstructionPdf from '../i18n/locales/en/instructionPdf.json'
import { getApplicationById } from './membershipApplicationService'
import {
  declarationSetFor,
  declarationBody,
  UnknownDeclarationsVersionError,
  type DeclarationKey,
  type DeclarationSet,
} from '../common/declarations'
import { db } from '../db/index'
import { courses, fields } from '../db/schema'
import { eq, inArray } from 'drizzle-orm'
import { interpolate } from '../i18n/interpolate'

export type SupportedLocale = 'en' | 'de'

const LOGO_MAX_WIDTH = 150
const LOGO_MAX_HEIGHT = 48

/**
 * Letterhead on the first page: the club's logo (ORG_LOGO_PATH) top left with
 * name and address beside it, or just the text block without a logo. Leaves
 * doc.y below the header; a logo that cannot be read costs the logo only.
 */
function drawLetterhead(doc: PDFKit.PDFDocument): void {
  const { org } = getConfig()
  const left = doc.page.margins.left
  const top = doc.page.margins.top
  const contentWidth = doc.page.width - left - doc.page.margins.right
  let textX = left
  let logoHeight = 0

  if (org.logo) {
    try {
      // openImage is public in pdfkit but missing from its typings
      const image = (doc as unknown as { openImage(src: Buffer): { width: number; height: number } & PDFKit.Mixins.ImageSrc }).openImage(readFileSync(org.logo.path))
      const scale = Math.min(LOGO_MAX_WIDTH / image.width, LOGO_MAX_HEIGHT / image.height, 1)
      doc.image(image, left, top, { width: image.width * scale, height: image.height * scale })
      textX = left + image.width * scale + 14
      logoHeight = image.height * scale
    } catch (err) {
      logger.warn('Logo could not be embedded in the PDF', { err: String(err) })
    }
  }

  doc.font('Helvetica-Bold').fontSize(10).fillColor('#000000').text(org.name, textX, top, { width: left + contentWidth - textX })
  if (org.address) doc.font('Helvetica').fontSize(8).fillColor('#444444').text(org.address.replace(/\s*\n\s*/g, ', '), textX, doc.y, { width: left + contentWidth - textX })
  doc.fillColor('#000000')
  doc.x = left
  doc.y = Math.max(doc.y, top + logoHeight) + 16
}

function formatDate(date: string | Date, dateLocale: string): string {
  const d = typeof date === 'string' ? new Date(date) : date
  // A calendar day stays that day; a moment in time is shown as the club's local day
  const timeZone = typeof date === 'string' ? 'UTC' : 'Europe/Berlin'
  return d.toLocaleDateString(dateLocale, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone })
}

// Letter copy per locale, loaded from src/i18n/locales/<locale>/termination.json.
// The German text is the original, legally-reviewed wording. The English text
// is a best-effort translation of the same legal meaning (Satzung/bylaws
// reference, retroactive semester billing) - it has NOT been reviewed by
// anyone with authority over the club's bylaws wording and must not be
// treated as final without that sign-off.
type TerminationCopy = {
  heading: string
  salutation: string
  paragraphs: string[]
  closing: string
  dateLocale: string
}

const PDF_COPY: Record<SupportedLocale, TerminationCopy> = {
  de: deTermination,
  en: enTermination,
}

export async function generateTerminationPdf(
  memberId: number,
  senderName: string,
  locale: SupportedLocale = 'de'
): Promise<Uint8Array<ArrayBuffer>> {
  const member = await getMemberById(memberId)

  if (!member) {
    throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'Member not found' })
  }

  if (!member.membershipEndDate) {
    throw new HTTPException(StatusCodes.CONFLICT, { message: 'Membership is not terminated' })
  }

  try {
    const doc = new PDFDocument()
    const done = pdfBytes(doc)

    const copy = PDF_COPY[locale]
    const recipientName = member.lastName
    const terminationDate = formatDate(member.membershipEndDate, copy.dateLocale)
    const issueDate = formatDate(new Date(), copy.dateLocale)
    const paragraphs = copy.paragraphs.map(p => interpolate(p, { terminationDate }))

    drawLetterhead(doc)
    doc.font('Helvetica').fontSize(11).text(issueDate, { align: 'right' })
    doc.moveDown(2)

    doc.font('Helvetica-Bold').fontSize(13).text(copy.heading)
    doc.moveDown(1.5)

    doc.font('Helvetica').fontSize(11)
    doc.text(interpolate(copy.salutation, { name: recipientName }))
    doc.moveDown()

    for (const paragraph of paragraphs) {
      doc.text(paragraph, { align: 'justify', lineGap: 2 })
      doc.moveDown()
    }

    doc.moveDown()
    doc.text(copy.closing)
    doc.moveDown(2)
    // Prefer the operator who terminated the membership; fall back to the
    // requesting user for memberships terminated before terminatedBy existed
    doc.text(member.terminatedBy || senderName)
    doc.end()

    const pdf = await done
    logger.info('Termination PDF generated', { memberId, locale })
    return pdf
  } catch (err) {
    logger.error('Failed to generate termination PDF', { err: String(err), memberId })
    throw new Error('Failed to generate termination PDF', { cause: err })
  }
}

/**
 * How large the signature is drawn. The canvas is about 730 pixels wide, so
 * a smaller box here shrinks the stroke to a hairline - at 260pt a signature
 * was on the page but barely visible.
 */
const SIGNATURE_WIDTH = 340
const SIGNATURE_HEIGHT = 105

/**
 * The drawn signature (PNG data URL) with a line under it, as on the paper
 * form; '-' without one. Shared by the application and the instruction record.
 */
function drawSignatureImage(doc: PDFKit.PDFDocument, signaturePng: string | null, logContext: Record<string, unknown>): void {
  if (!signaturePng?.startsWith('data:image/png;base64,')) {
    doc.font('Helvetica').fontSize(9).text('-', 50)
    return
  }
  try {
    // Recoloured to black: signatures drawn before the pen colour was
    // fixed followed the page theme and are white in dark mode
    const signature = blackenPngInk(Buffer.from(signaturePng.split(',')[1] ?? '', 'base64'))
    // Never hand the original to pdfkit: it decodes whatever it is given
    if (!signature) {
      // The record id only; the image itself stays in the database
      logger.warn('Stored signature cannot be displayed, left out of the PDF', logContext)
      doc.font('Helvetica').fontSize(9).text('-', 50)
      return
    }
    const top = doc.y + 4
    doc.image(signature, 50, top, { fit: [SIGNATURE_WIDTH, SIGNATURE_HEIGHT] })
    const baseline = top + SIGNATURE_HEIGHT + 4
    doc.moveTo(50, baseline).lineTo(50 + SIGNATURE_WIDTH, baseline).strokeColor('#000000').lineWidth(0.5).stroke()
    doc.y = baseline + 6
  } catch (err) {
    // A broken signature must not cost the whole document
    logger.warn('Signature could not be embedded', { err: String(err), ...logContext })
    doc.font('Helvetica').fontSize(9).text('-', 50)
  }
}

/**
 * Record of one instruction acknowledgement for the club's files: who,
 * which instruction and version, place and date, signature (or "recorded on
 * paper"), and who confirmed it.
 */
export async function generateInstructionRecordPdf(ackId: number, locale: SupportedLocale = 'de'): Promise<{ doc: Uint8Array<ArrayBuffer>; memberId: number; instructionId: number }> {
  const rec = await getAcknowledgementRecord(ackId)
  if (!rec) throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'Record not found' })
  const copy = INSTRUCTION_PDF_COPY[locale]
  const doc = new PDFDocument({ size: 'A4', margin: 50 })
  const done = pdfBytes(doc)
  const date = (v: Date | null): string => (v ? formatDate(v, copy.dateLocale) : '-')
  const row = (label: string, value: string): void => {
    const y = doc.y
    doc.font('Helvetica-Bold').fontSize(10).text(`${label}:`, 50, y, { width: 150 })
    doc.font('Helvetica').text(value, 210, y, { width: 335 })
  }
  drawLetterhead(doc)
  doc.font('Helvetica-Bold').fontSize(16).text(copy.heading, 50, doc.y)
  doc.moveDown(0.8)
  row(copy.labels.member, `${rec.firstName} ${rec.lastName}${rec.membershipNumber ? ` (${rec.membershipNumber})` : ''}`)
  row(copy.labels.instruction, `${rec.instructionName} (${copy.labels.version} ${rec.version})`)
  row(rec.method === 'paper' ? copy.labels.receivedOn : copy.labels.signedOn, rec.method === 'paper' ? date(rec.signedAt) : `${rec.signedPlace ?? '-'}, ${date(rec.signedAt)}`)
  row(copy.labels.confirmedBy, rec.confirmedAt ? `${rec.confirmedBy ?? '-'}, ${date(rec.confirmedAt)}` : copy.labels.notConfirmed)
  if (rec.note) row(copy.labels.note, rec.note)
  if (rec.description) {
    doc.moveDown(0.8)
    doc.font('Helvetica-Bold').fontSize(11).text(copy.labels.content, 50)
    doc.font('Helvetica').fontSize(9).text(rec.description, 50, doc.y, { width: 495, align: 'justify' })
  }
  doc.moveDown(1.2)
  if (doc.y + SIGNATURE_HEIGHT + 60 > doc.page.height - doc.page.margins.bottom) doc.addPage()
  doc.font('Helvetica-Bold').fontSize(10).text(`${rec.method === 'paper' ? copy.labels.paperNote : copy.labels.signature}:`, 50, doc.y, { width: 495 })
  if (rec.method === 'paper') doc.font('Helvetica').fontSize(9).text('-', 50)
  else drawSignatureImage(doc, rec.signaturePng, { ackId })
  doc.end()
  return { doc: await done, memberId: rec.memberId, instructionId: rec.instructionId }
}

const INSTRUCTION_PDF_COPY: Record<SupportedLocale, typeof deInstructionPdf> = { de: deInstructionPdf, en: enInstructionPdf }

const APPLICATION_PDF_COPY: Record<SupportedLocale, typeof deApplicationPdf> = {
  de: deApplicationPdf,
  en: enApplicationPdf,
}

/**
 * The application as a PDF, for the club's records: the data as submitted,
 * the four declarations with their timestamps, and the drawn signature.
 */
export async function generateApplicationPdf(
  applicationId: number,
  locale: SupportedLocale = 'de'
): Promise<Uint8Array<ArrayBuffer>> {
  const application = await getApplicationById(applicationId)

  if (!application) {
    throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'Application not found' })
  }

  // Resolved before anything is drawn: without the accepted wording there is no PDF
  let declarationSet: DeclarationSet
  try {
    declarationSet = declarationSetFor(application.declarationsVersion)
  } catch (err) {
    if (!(err instanceof UnknownDeclarationsVersionError)) throw err
    logger.error('Legal texts of an application are not installed', { applicationId, declarationsVersion: err.version })
    throw new HTTPException(StatusCodes.INTERNAL_SERVER_ERROR, {
      message: `The legal texts of declarations version ${err.version} are not installed (LEGAL_TEXTS_DIR/declarations-archive/${err.version}.json)`,
    })
  }

  const copy = APPLICATION_PDF_COPY[locale]
  const l = copy.labels

  const [course] = application.courseId
    ? await db.select({ name: courses.name, university: courses.university }).from(courses).where(eq(courses.id, application.courseId)).limit(1)
    : [undefined]
  const interestRows = application.fieldIds.length
    ? await db.select({ name: fields.name }).from(fields).where(inArray(fields.id, application.fieldIds))
    : []

  try {
    const doc = new PDFDocument({ size: 'A4', margin: 50 })
    const done = pdfBytes(doc)

    const date = (value: string | Date | null): string =>
      value ? formatDate(value, copy.dateLocale) : '-'

    // Consents carry the time as well: for evidence the moment matters
    const dateTime = (value: Date | null): string =>
      value
        ? new Date(value).toLocaleString(copy.dateLocale, {
            dateStyle: 'short',
            timeStyle: 'short',
            timeZone: 'Europe/Berlin',
          })
        : '-'

    /** Starts a new page when `height` would not fit below the current line */
    const ensureSpace = (height: number): void => {
      if (doc.y + height > doc.page.height - doc.page.margins.bottom) {
        doc.addPage()
      }
    }

    const section = (title: string): void => {
      doc.moveDown(0.8)
      // A heading alone at the foot of a page helps nobody
      ensureSpace(60)
      doc.font('Helvetica-Bold').fontSize(12).text(title, 50)
      doc.moveDown(0.3)
      doc.font('Helvetica').fontSize(10)
    }

    // labelWidth: the declarations have long labels and need more room
    const row = (label: string, value: string | number | null | undefined, labelWidth = 150): void => {
      const y = doc.y
      doc.font('Helvetica-Bold').text(label ? `${label}:` : '', 50, y, { width: labelWidth, continued: false })
      doc.font('Helvetica').text(String(value ?? '-'), 50 + labelWidth + 10, y, { width: 495 - labelWidth - 10 })
    }

    drawLetterhead(doc)
    doc.font('Helvetica-Bold').fontSize(16).text(copy.heading, 50, doc.y)
    doc.font('Helvetica').fontSize(9)
    doc.text(`${l.submittedAt}: ${date(application.createdAt)}   ${l.confirmedAt}: ${date(application.confirmedAt)}`)

    section(copy.sections.person)
    row(l.firstName, application.firstName)
    row(l.lastName, application.lastName)
    row(l.birthDate, date(application.birthDate))
    row(l.faculty, application.faculty)
    row(l.studentId, application.studentId)

    section(copy.sections.contact)
    row(l.address, [application.street, application.houseNumber].filter(Boolean).join(' '))
    row('', [application.postalCode, application.city].filter(Boolean).join(' '))
    row(l.phoneMobile, application.phoneMobile)
    row(l.phoneLandline, application.phoneLandline)
    row(l.emailPrivate, application.emailPrivate)
    row(l.emailUniversity, application.emailUniversity)

    section(copy.sections.studies)
    row(l.course, course ? [course.name, course.university].filter(Boolean).join(', ') : application.courseOther)
    row(l.degree, application.degree)
    row(l.semester, application.semester)
    row(l.interests, interestRows.map((f) => f.name).join(', ') || '-')

    section(copy.sections.emergency)
    row(l.emergencyContact, [application.emergencyContactName, application.emergencyContactPhone].filter(Boolean).join(', ') || '-')

    section(copy.sections.sepa)
    const { sepa } = getConfig()
    row(l.recipient, sepa.creditorName)
    if (sepa.creditorId) row(l.creditorId, sepa.creditorId)
    row(l.accountHolder, application.accountHolder)
    row(l.iban, application.iban)
    row(l.bic, application.bic)

    section(copy.sections.declarations)
    doc.font('Helvetica').fontSize(9).text(copy.declarationsIntro, 50, doc.y, { width: 495 })

    const consentedAt: Record<DeclarationKey, Date | null> = {
      statutes: application.consentStatutesAt,
      sepa: application.consentSepaAt,
      nda: application.consentNdaAt,
      privacy: application.consentPrivacyAt,
      publication: application.consentPublicationAt,
    }
    const applicantName = [application.firstName, application.lastName].filter(Boolean).join(' ')

    // The wording this applicant accepted, not today's
    for (const key of declarationSet.order) {
      const declaration = declarationSet.items[key]
      if (!declaration) continue
      const body = declarationBody(key, applicantName, declarationSet)

      // Keep a declaration's heading with at least the start of its text
      doc.moveDown(0.8)
      ensureSpace(90)
      doc.font('Helvetica-Bold').fontSize(10).text(declaration.title, 50, doc.y, { width: 495 })
      doc.moveDown(0.2)
      doc.font('Helvetica').fontSize(9).text(body, 50, doc.y, { width: 495, align: 'justify' })
      doc.moveDown(0.3)
      doc.font('Helvetica-Bold').fontSize(9).text(declaration.confirmation, 50, doc.y, { width: 495 })
      doc.font('Helvetica').fontSize(9).text(
        `${copy.labels.consentedAt}: ${consentedAt[key] ? dateTime(consentedAt[key]) : '-'}`,
        50,
        doc.y,
        { width: 495 }
      )
    }

    // Place, date and signature belong together and on one page
    doc.moveDown(1.2)
    ensureSpace(SIGNATURE_HEIGHT + 70)
    doc.font('Helvetica').fontSize(10)
    row(l.signedPlaceDate, `${application.signedPlace ?? '-'}, ${date(application.signedAt)}`)

    doc.moveDown(0.5)
    doc.font('Helvetica-Bold').fontSize(10).text(`${l.signature}:`, 50, doc.y, { width: 495 })

    drawSignatureImage(doc, application.signaturePng, { applicationId })

    doc.moveDown(1)
    ensureSpace(40)
    doc.font('Helvetica').fontSize(8).text(copy.footer, 50, doc.y, { width: 495 })
    doc.text(`${copy.labels.declarationsVersion}: ${application.declarationsVersion ?? '-'}`, 50, doc.y, {
      width: 495,
    })

    doc.end()
    const buffer = await done
    logger.info('Application PDF generated', { applicationId })
    return buffer
  } catch (err) {
    logger.error('Failed to generate application PDF', { err: String(err), applicationId })
    throw new Error('Failed to generate application PDF', { cause: err })
  }
}
