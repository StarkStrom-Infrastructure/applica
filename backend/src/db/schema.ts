// SPDX-FileCopyrightText: 2025-2026 GoliathLabs and contributors <https://github.com/GoliathLabs>
// SPDX-FileCopyrightText: 2024 k3dom <https://github.com/k3dom>
// SPDX-License-Identifier: GPL-3.0-only
import { relations, sql } from 'drizzle-orm'
import {
  boolean,
  char,
  jsonb,
  integer,
  pgEnum,
  pgTable,
  serial,
  varchar,
  text,
  timestamp,
  primaryKey,
  date,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

// `courses` table
export const courses = pgTable('courses', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  // Group in the picker; NULL = not assigned to a university
  university: varchar('university', { length: 255 }),
  // Inactive courses stay readable on existing records but aren't offered any more
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
})

export const coursesRelations = relations(courses, ({ many }) => ({
  members: many(members),
}))

// `fields` table
export const fields = pgTable('fields', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
})

export const fieldsRelations = relations(fields, ({ many }) => ({
  members: many(memberFields),
}))


// `members` table - Mitgliederverzeichnis
export const membershipType = pgEnum('membershiptype', [
  'regular',
  'supporting',
  'honorary',
])

// How a member pays the fee: by SEPA direct debit (bank details required)
// or by transfer (no bank details stored, left out of the SEPA export)
export const paymentMethod = pgEnum('payment_method', [
  'direct_debit',
  'transfer',
])

// Where members.sepa_mandate_signed_on comes from: the signature of the online
// application, the entry date (paper members sign on entry) or a board correction
export const sepaMandateDateSource = pgEnum('sepa_mandate_date_source', [
  'application',
  'entry_date',
  'board',
])

export const members = pgTable('members', {
  id: serial('id').primaryKey(),
  membershipNumber: varchar('membership_number', { length: 50 }).unique(),
  
  // Persönliche Daten
  firstName: varchar('first_name', { length: 100 }).notNull(),
  lastName: varchar('last_name', { length: 100 }).notNull(),
  birthDate: date('birth_date'),
  faculty: varchar('faculty', { length: 255 }),
  studentId: varchar('student_id', { length: 50 }),
  
  // Adresse
  street: varchar('street', { length: 255 }),
  houseNumber: varchar('house_number', { length: 20 }),
  postalCode: varchar('postal_code', { length: 20 }),
  city: varchar('city', { length: 100 }),
  // ISO 3166 alpha-2; SEPA debits outside the EEA need the debtor's country
  country: char('country', { length: 2 }),
  
  // Kontakt
  phoneLandline: varchar('phone_landline', { length: 50 }),
  phoneMobile: varchar('phone_mobile', { length: 50 }),
  emailUniversity: varchar('email_university', { length: 255 }),
  emailPrivate: varchar('email_private', { length: 255 }),
  
  // Mitgliedschaft
  membershipType: membershipType('membership_type').notNull().default('regular'),
  isHonoraryMember: boolean('is_honorary_member').default(false),
  membershipStartDate: date('membership_start_date').notNull(),
  membershipEndDate: date('membership_end_date'), // NULL = aktiv
  terminatedBy: varchar('terminated_by', { length: 200 }), // Name des Bearbeiters der Kündigung
  
  // Antragsdaten
  applicationSignaturePlace: varchar('application_signature_place', { length: 255 }),
  applicationSignatureDate: date('application_signature_date'),
  
  // Anwendung-spezifische Felder (aus Applications)
  courseId: integer('course_id').references(() => courses.id),
  courseOther: varchar('course_other', { length: 255 }),
  degree: varchar('degree', { length: 50 }),
  semester: integer('semester'),
  messaged: boolean('messaged').default(false),
  talkedTo: boolean('talked_to').default(false),
  briefedAboutClub: boolean('briefed_about_club').default(false),
  briefedAboutSecurity: boolean('briefed_about_security').default(false),
  
  // Banking (SEPA) - verschlüsselt (siehe common/crypto.ts).
  accountHolder: varchar('account_holder', { length: 255 }),
  ibanEncrypted: varchar('iban_encrypted', { length: 500 }),
  bicEncrypted: varchar('bic_encrypted', { length: 500 }),
  
  // Notfallkontakt (aus dem Mitgliedsantrag, freiwillig)
  emergencyContactName: varchar('emergency_contact_name', { length: 200 }),
  emergencyContactPhone: varchar('emergency_contact_phone', { length: 50 }),

  // Consent to publish photos/name; NULL = not given or withdrawn
  publicationConsentAt: timestamp('publication_consent_at'),
  // Legal-text version (common/declarations.ts) shown when the consent was given
  publicationConsentVersion: varchar('publication_consent_version', { length: 20 }),
  // Withdrawal: when and under which version; both NULL together with the
  // consent = no answer stored yet
  publicationConsentWithdrawnAt: timestamp('publication_consent_withdrawn_at'),
  publicationConsentWithdrawnVersion: varchar('publication_consent_withdrawn_version', { length: 20 }),

  // Verknüpfungen
  ldapUid: varchar('ldap_uid', { length: 255 }), // Optional: LDAP User
  // entryUUID of that LDAP entry at link time: a reused uid must not inherit the link
  ldapEntryUuid: varchar('ldap_entry_uuid', { length: 64 }),
  
  // Zahlung
  payment: boolean('payment').default(true), // Optional payment flag (e.g., honorary member opt-out for SEPA)
  paymentMethod: paymentMethod('payment_method').notNull().default('direct_debit'),
  // SEPA mandate signature date; NULL for members paying by transfer
  sepaMandateSignedOn: date('sepa_mandate_signed_on'),
  sepaMandateDateSource: sepaMandateDateSource('sepa_mandate_date_source'),
  
  // Metadaten
  notes: varchar('notes', { length: 2000 }),
  // Set by the retention job once the personal data of a former member was cleared
  minimisedAt: timestamp('minimised_at'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
}, (t) => ({
  // One member per LDAP user: a second link would hand out access to the same account
  ldapUidUnique: uniqueIndex('members_ldap_uid_unique').on(t.ldapUid).where(sql`${t.ldapUid} IS NOT NULL`),
}))

// Dunning (Mahnung): one row per claim. The first and the second notice live on
// the same row, so the table shows what was claimed, when and by whom.
export const dunningStatus = pgEnum('dunning_status', ['open', 'paid', 'cancelled'])

export const dunningCases = pgTable('dunning_cases', {
  id: serial('id').primaryKey(),
  memberId: integer('member_id')
    .notNull()
    // restrict: a member with an open claim is never deleted by accident (see deleteMember)
    .references(() => members.id, { onDelete: 'restrict' }),
  semesters: text('semesters').array().notNull(),
  semesterFeeCents: integer('semester_fee_cents').notNull(),
  chargebackFeeCents: integer('chargeback_fee_cents').notNull().default(0),
  amountCents: integer('amount_cents').notNull(),
  stage: integer('stage').notNull().default(1),
  dueDate: date('due_date').notNull(),
  status: dunningStatus('status').notNull().default('open'),
  // 'notice': claimed by the board's first notice; 'sepa_return': opened by a returned direct debit (no notice sent yet);
  // 'manual': recorded afterwards for notices sent outside Applica
  origin: varchar('origin', { length: 16 }).notNull().default('notice'),
  recipientEmail: varchar('recipient_email', { length: 255 }).notNull(),
  // The signer and free text of the notice sent last, so its PDF can be downloaded again
  signerName: varchar('signer_name', { length: 200 }).notNull(),
  signerPhone: varchar('signer_phone', { length: 50 }),
  freeText: varchar('free_text', { length: 2000 }),
  // Null on a return case until its Rücklastschrift-Info is sent
  firstSentAt: timestamp('first_sent_at'),
  firstSentBy: varchar('first_sent_by', { length: 255 }),
  firstDueDate: date('first_due_date').notNull(),
  // Every input of the notice sent last (address, bank details, amounts), so its PDF stays as sent; null on cases from before
  letterSnapshot: jsonb('letter_snapshot'),
  secondSentAt: timestamp('second_sent_at'),
  secondSentBy: varchar('second_sent_by', { length: 255 }),
  closedAt: timestamp('closed_at'),
  closedBy: varchar('closed_by', { length: 255 }),
  // Manual cases only: 'email' or 'letter' for the notice sent outside Applica, and the board's note
  manualChannel: varchar('manual_channel', { length: 16 }),
  manualNote: varchar('manual_note', { length: 2000 }),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
})

// `members_fields` table - junction table for members and fields
export const memberFields = pgTable(
  'members_fields',
  {
    memberId: integer('member_id')
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    fieldId: integer('field_id')
      .notNull()
      .references(() => fields.id, { onDelete: 'cascade' }),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.memberId, t.fieldId] }),
  })
)

export const memberFieldsRelations = relations(memberFields, ({ one }) => ({
  member: one(members, {
    fields: [memberFields.memberId],
    references: [members.id],
  }),
  field: one(fields, {
    fields: [memberFields.fieldId],
    references: [fields.id],
  }),
}))

export const membersRelations = relations(members, ({ one, many }) => ({
  course: one(courses, {
    fields: [members.courseId],
    references: [courses.id],
  }),
  fields: many(memberFields),
}))

// Status eines Mitgliedsantrags:
// unconfirmed -> E-Mail-Adresse noch nicht bestätigt (Double Opt-in)
// pending     -> bestätigt, wartet auf Bearbeitung
// accepted    -> Mitglied wurde angelegt (memberId gesetzt)
// rejected    -> abgelehnt (rejectionReason)
export const membershipApplicationStatus = pgEnum('membership_application_status', [
  'unconfirmed',
  'pending',
  'accepted',
  'rejected',
])

// `membership_applications` table - Anträge aus dem öffentlichen Formular.
// Die Spalten spiegeln `members`, damit das Annehmen einer Kopie entspricht.
export const membershipApplications = pgTable('membership_applications', {
  id: serial('id').primaryKey(),

  // Persönliche Daten
  firstName: varchar('first_name', { length: 100 }).notNull(),
  lastName: varchar('last_name', { length: 100 }).notNull(),
  birthDate: date('birth_date'),
  faculty: varchar('faculty', { length: 255 }),
  studentId: varchar('student_id', { length: 50 }),

  // Adresse
  street: varchar('street', { length: 255 }),
  houseNumber: varchar('house_number', { length: 20 }),
  postalCode: varchar('postal_code', { length: 20 }),
  city: varchar('city', { length: 100 }),

  // Kontakt
  phoneLandline: varchar('phone_landline', { length: 50 }),
  phoneMobile: varchar('phone_mobile', { length: 50 }),
  emailUniversity: varchar('email_university', { length: 255 }),
  emailPrivate: varchar('email_private', { length: 255 }).notNull(),

  // Studium
  courseId: integer('course_id').references(() => courses.id),
  courseOther: varchar('course_other', { length: 255 }),
  degree: varchar('degree', { length: 50 }),
  semester: integer('semester'),

  // Notfallkontakt
  emergencyContactName: varchar('emergency_contact_name', { length: 200 }),
  emergencyContactPhone: varchar('emergency_contact_phone', { length: 50 }),

  // SEPA - verschlüsselt (siehe common/crypto.ts)
  accountHolder: varchar('account_holder', { length: 255 }),
  ibanEncrypted: varchar('iban_encrypted', { length: 500 }),
  bicEncrypted: varchar('bic_encrypted', { length: 500 }),

  // Unterschrift (PNG, Data-URL) und Ort/Datum der Unterzeichnung
  signaturePng: text('signature_png'),
  signedPlace: varchar('signed_place', { length: 255 }),
  signedAt: date('signed_at'),

  // Einwilligungen - NULL = nicht erteilt
  consentStatutesAt: timestamp('consent_statutes_at'),
  consentSepaAt: timestamp('consent_sepa_at'),
  consentNdaAt: timestamp('consent_nda_at'),
  consentPrivacyAt: timestamp('consent_privacy_at'),
  // Freiwillig: Veröffentlichung von Fotos/Namen; NULL = nicht erteilt
  consentPublicationAt: timestamp('consent_publication_at'),
  // Fassung der Erklärungen, der zugestimmt wurde (common/declarations.ts)
  declarationsVersion: varchar('declarations_version', { length: 20 }),

  // Ablauf
  status: membershipApplicationStatus('status').notNull().default('unconfirmed'),
  confirmationTokenHash: varchar('confirmation_token_hash', { length: 64 }),
  confirmationExpiresAt: timestamp('confirmation_expires_at'),
  confirmedAt: timestamp('confirmed_at'),
  rejectionReason: varchar('rejection_reason', { length: 2000 }),
  reviewedBy: varchar('reviewed_by', { length: 200 }),
  reviewedAt: timestamp('reviewed_at'),
  memberId: integer('member_id').references(() => members.id, { onDelete: 'set null' }),

  // Gekürzte IP des Absenders (Missbrauchsabwehr, siehe services/membershipApplicationService.ts)
  submittedIp: varchar('submitted_ip', { length: 45 }),

  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
})

// Interessensgebiete eines Antrags (wie `members_fields`)
export const membershipApplicationFields = pgTable(
  'membership_application_fields',
  {
    applicationId: integer('application_id')
      .notNull()
      .references(() => membershipApplications.id, { onDelete: 'cascade' }),
    fieldId: integer('field_id')
      .notNull()
      .references(() => fields.id, { onDelete: 'cascade' }),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.applicationId, t.fieldId] }),
  })
)

export const membershipApplicationsRelations = relations(membershipApplications, ({ one, many }) => ({
  course: one(courses, {
    fields: [membershipApplications.courseId],
    references: [courses.id],
  }),
  member: one(members, {
    fields: [membershipApplications.memberId],
    references: [members.id],
  }),
  fields: many(membershipApplicationFields),
}))

// Welcome mails of new members that wait until authentik knows the user
// (services/authentikRecovery.ts). Holds the member id only; the mail is
// rendered from the member when it is sent.
export const authentikRecoveryJobs = pgTable('authentik_recovery_jobs', {
  id: serial('id').primaryKey(),
  memberId: integer('member_id').notNull().references(() => members.id, { onDelete: 'cascade' }),
  status: varchar('status', { length: 16 }).notNull().default('pending'), // pending | sent | failed
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at').notNull().defaultNow(),
  lastError: varchar('last_error', { length: 200 }),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
}, (t) => ({
  // One open job per member: queueing twice is harmless
  onePending: uniqueIndex('authentik_recovery_jobs_one_pending').on(t.memberId).where(sql`${t.status} = 'pending'`),
  due: index('authentik_recovery_jobs_due').on(t.status, t.nextAttemptAt),
}))

// Solved Altcha challenges that were already accepted (common/captchaReplay.ts).
// Holds a hash only; rows are removed by the retention job once the challenge
// has expired anyway.
export const captchaUsedChallenges = pgTable('captcha_used_challenges', {
  hash: varchar('hash', { length: 64 }).primaryKey(),
  expiresAt: timestamp('expires_at').notNull(),
}, (t) => ({
  byExpiry: index('captcha_used_challenges_expires_at').on(t.expiresAt),
}))

// Persistent audit trail (services/auditLog.ts). Only non-personal metadata:
// ids, counts and field names - never values. Pruned by the retention job
// (AUDIT_LOG_RETENTION_MONTHS).
export const auditLog = pgTable('audit_log', {
  id: serial('id').primaryKey(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  action: varchar('action', { length: 64 }).notNull(),
  actorUid: varchar('actor_uid', { length: 128 }).notNull(), // operator's LDAP uid, 'system' for jobs
  targetType: varchar('target_type', { length: 32 }),
  targetIds: integer('target_ids').array(),
  details: jsonb('details').$type<Record<string, unknown>>(),
  requestId: varchar('request_id', { length: 64 }),
}, (t) => ({
  byCreatedAt: index('audit_log_created_at').on(t.createdAt),
  byAction: index('audit_log_action').on(t.action),
}))

// SEPA direct-debit runs (services/sepaRuns.ts): draft -> prenotified -> exported
// (or cancelled). The exported pain.008 file is stored encrypted (it holds IBANs)
// so a re-download is byte-identical to what went to the bank.
export const sepaRunStatus = pgEnum('sepa_run_status', ['draft', 'prenotified', 'exported', 'cancelled'])

export const sepaRuns = pgTable('sepa_runs', {
  id: serial('id').primaryKey(),
  createdBy: varchar('created_by', { length: 128 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  collectionDate: date('collection_date').notNull(),
  remittanceInfo: varchar('remittance_info', { length: 140 }).notNull(),
  status: sepaRunStatus('status').notNull().default('draft'),
  msgId: varchar('msg_id', { length: 35 }).notNull().unique(),
  // Totals of the items, kept in step on every change (integer cents)
  itemCount: integer('item_count').notNull().default(0),
  totalCents: integer('total_cents').notNull().default(0),
  exportedAt: timestamp('exported_at', { withTimezone: true }),
  xmlSha256: char('xml_sha256', { length: 64 }),
  xmlEncrypted: text('xml_encrypted'),
  // Worker lock of the prenotification mails (one worker per run); stale after a crash
  prenotifyLockAt: timestamp('prenotify_lock_at', { withTimezone: true }),
})

export const sepaRunItems = pgTable('sepa_run_items', {
  id: serial('id').primaryKey(),
  runId: integer('run_id').notNull().references(() => sepaRuns.id, { onDelete: 'cascade' }),
  // SET NULL: an item of a prenotified/exported run outlives its member (frozen mandate
  // reference, amount, end-to-end id); items of drafts and cancelled runs are deleted with the member
  memberId: integer('member_id').references(() => members.id, { onDelete: 'set null' }),
  amountCents: integer('amount_cents').notNull(),
  mandateRef: varchar('mandate_ref', { length: 35 }).notNull(),
  mandateSignedOn: date('mandate_signed_on').notNull(),
  endToEndId: varchar('end_to_end_id', { length: 35 }).notNull(),
  // Claim of the mail (stale after 5 minutes); prenotified_at is set only once the mail was accepted
  prenotifyClaimedAt: timestamp('prenotify_claimed_at', { withTimezone: true }),
  prenotifiedAt: timestamp('prenotified_at', { withTimezone: true }),
  // HMAC of the IBAN the notice named; export refuses a changed one
  ibanFingerprint: char('iban_fingerprint', { length: 64 }),
  // Taken out of a run after its notice went out: not exported, kept as record of the notice
  removedAt: timestamp('removed_at', { withTimezone: true }),
  // Error class only (never a mail address or an SMTP message with personal data)
  prenotificationError: varchar('prenotification_error', { length: 64 }),
  // Return debit (Rücklastschrift): return_status is 'returned' or NULL; the rest is filled with it
  returnStatus: varchar('return_status', { length: 32 }),
  returnCode: varchar('return_code', { length: 4 }),
  returnedOn: date('returned_on'),
  returnFeeCents: integer('return_fee_cents'),
  returnedAt: timestamp('returned_at', { withTimezone: true }),
  returnedBy: varchar('returned_by', { length: 128 }),
  // The dunning case this return opened or extended; undo takes the amount back out
  dunningCaseId: integer('dunning_case_id').references(() => dunningCases.id, { onDelete: 'set null' }),
}, (t) => ({
  runMember: uniqueIndex('sepa_run_items_run_member').on(t.runId, t.memberId),
  byMember: index('sepa_run_items_member').on(t.memberId),
}))

// Direct debits that failed for a reason tied to the member's data (SEPA returns):
// the mandate (date it was signed) or the IBAN (keyed fingerprint, never the IBAN)
// stays out of runs until the board records a new mandate date or the IBAN changes.
export const sepaMemberFlags = pgTable('sepa_member_flags', {
  memberId: integer('member_id').primaryKey().references(() => members.id, { onDelete: 'cascade' }),
  invalidMandateSignedOn: date('invalid_mandate_signed_on'),
  invalidIbanFingerprint: char('invalid_iban_fingerprint', { length: 64 }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

// `instructions` table - club/safety instructions members confirm by signature
// (configurable: no code change for a new one). A new version of the content
// requires a new signature; validity_months NULL = once.
export const instructions = pgTable('instructions', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 255 }).notNull().unique(),
  description: text('description').notNull().default(''),
  version: integer('version').notNull().default(1),
  validityMonths: integer('validity_months'),
  appliesToAll: boolean('applies_to_all').notNull().default(false),
  active: boolean('active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
})

// Areas an instruction applies to automatically
export const instructionFields = pgTable(
  'instruction_fields',
  {
    instructionId: integer('instruction_id')
      .notNull()
      .references(() => instructions.id, { onDelete: 'cascade' }),
    fieldId: integer('field_id')
      .notNull()
      .references(() => fields.id, { onDelete: 'cascade' }),
  },
  (t) => ({ pk: primaryKey({ columns: [t.instructionId, t.fieldId] }) })
)

// Manual assignment of an instruction to a single member by the board
export const instructionAssignments = pgTable(
  'instruction_assignments',
  {
    instructionId: integer('instruction_id')
      .notNull()
      .references(() => instructions.id, { onDelete: 'cascade' }),
    memberId: integer('member_id')
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    assignedBy: varchar('assigned_by', { length: 255 }).notNull(),
    assignedAt: timestamp('assigned_at').notNull().defaultNow(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.instructionId, t.memberId] }) })
)

// A member's signature under one version of an instruction; counts only once
// an instructor or the board confirmed (confirmed_at). Deleted with the member.
export const instructionAcknowledgements = pgTable(
  'instruction_acknowledgements',
  {
    id: serial('id').primaryKey(),
    memberId: integer('member_id')
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    instructionId: integer('instruction_id')
      .notNull()
      .references(() => instructions.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    signaturePng: text('signature_png'),
    signedPlace: varchar('signed_place', { length: 255 }),
    signedAt: timestamp('signed_at').notNull().defaultNow(),
    confirmedBy: varchar('confirmed_by', { length: 255 }),
    confirmedAt: timestamp('confirmed_at'),
    // 'paper': recorded by the board for an instruction signed on paper (signed_at = that day,
    // no signature image); counts as confirmed at once
    method: varchar('method', { length: 16 }).notNull().default('signature'),
    recordedBy: varchar('recorded_by', { length: 255 }),
    note: varchar('note', { length: 500 }),
  },
  (t) => ({
    byMember: index('instruction_ack_member_idx').on(t.memberId, t.instructionId),
    onePending: uniqueIndex('instruction_ack_one_pending')
      .on(t.memberId, t.instructionId, t.version)
      .where(sql`confirmed_at IS NULL`),
  })
)
