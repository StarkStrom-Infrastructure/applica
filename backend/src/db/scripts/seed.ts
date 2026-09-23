import { db } from '../db'
import { courses, fields, members, memberFields } from '../schema'
import { logger } from '../../common/logger'
import { inArray } from 'drizzle-orm'

const COURSE_NAMES = [
  'Informatik (B.Sc.)',
  'Wirtschaftsinformatik (B.Sc.)',
  'Interaktive Medien (B.A.)',
  'Maschinenbau (B.Eng.)',
  'Mechatronik (B.Eng.)',
  'Elektrotechnik (B.Eng.)',
  'Wirtschaftsingenieurwesen (B.Eng.)',
  'Bauingenieurwesen (B.Eng.)',
  'Architektur (B.A.)',
  'Betriebswirtschaft (B.A.)',
  'Internationale Betriebswirtschaft (B.A.)',
  'Wirtschaftsrecht (LL.B.)',
  'Umwelt- und Verfahrenstechnik (B.Eng.)',
  'Energieeffizientes Planen und Bauen (B.Eng.)',
  'Biomedizinische Technik (B.Eng.)',
  'Leichtbau und Simulation (B.Eng.)',
  'Data Science (B.Sc.)',
  'Informatik (M.Sc.)',
  'Interaktive Mediensysteme (M.A.)',
  'Maschinenbau (M.Eng.)',
  'Wirtschaftsingenieurwesen (M.Eng.)',
  'Elektrotechnik (M.Eng.)',
  'Architektur (M.A.)',
  'Bauingenieurwesen (M.Eng.)',
  'Technologie-Management (MBA)',
  'Leichtbau und Faserverbundtechnologie (M.Eng.)',
  'Umwelt- und Verfahrenstechnik (M.Eng.)',
  'Systems Engineering (M.Eng.)',
  'Startfenster',
  'Startklar',
]

const FIELD_NAMES = ['Unentschlossen', 'Software', 'Electric', 'Mechanic', 'Operations']

async function seedDatabase(): Promise<void> {
  try {
    logger.info('seeding database...')

    await db.transaction(async (tx) => {
      const existingCourses = await tx
        .select({ name: courses.name })
        .from(courses)
        .where(inArray(courses.name, COURSE_NAMES))
      const existingCourseNames = new Set(existingCourses.map((course) => course.name))
      const missingCourseNames = COURSE_NAMES.filter((name) => !existingCourseNames.has(name))

      if (missingCourseNames.length > 0) {
        await tx.insert(courses).values(missingCourseNames.map((name) => ({ name })))
        logger.info('courses inserted', { count: missingCourseNames.length })
      }

      const existingFields = await tx
        .select({ name: fields.name })
        .from(fields)
        .where(inArray(fields.name, FIELD_NAMES))
      const existingFieldNames = new Set(existingFields.map((field) => field.name))
      const missingFieldNames = FIELD_NAMES.filter((name) => !existingFieldNames.has(name))

      if (missingFieldNames.length > 0) {
        await tx.insert(fields).values(missingFieldNames.map((name) => ({ name })))
        logger.info('fields inserted', { count: missingFieldNames.length })
      }

      const seededCourses = await tx
        .select({ id: courses.id, name: courses.name })
        .from(courses)
        .where(inArray(courses.name, COURSE_NAMES))

      const seededFields = await tx
        .select({ id: fields.id, name: fields.name })
        .from(fields)
        .where(inArray(fields.name, FIELD_NAMES))

      const firstCourseId = seededCourses.find((course) => course.name === 'Informatik (B.Sc.)')?.id
      const secondCourseId =
        seededCourses.find((course) => course.name === 'Wirtschaftsinformatik (B.Sc.)')?.id ||
        seededCourses[1]?.id
      const defaultFieldId = seededFields.find((field) => field.name === 'Unentschlossen')?.id
      const softwareFieldId = seededFields.find((field) => field.name === 'Software')?.id

      if (!firstCourseId || !secondCourseId || !defaultFieldId || !softwareFieldId) {
        logger.warn('skipping demo application seed because required course/field records are missing')
        return
      }

      const existingSeedMembers = await tx
        .select({ emailPrivate: members.emailPrivate })
        .from(members)
        .where(
          inArray(members.emailPrivate, [
            'john.doe@example.com',
            'jane.smith@example.com',
          ])
        )
      const existingSeedMemberEmails = new Set(
        existingSeedMembers.map((m) => m.emailPrivate)
      )

      const seedMembers = [
        {
          firstName: 'John',
          lastName: 'Doe',
          emailPrivate: 'john.doe@example.com',
          phoneMobile: '1234567890',
          courseId: firstCourseId,
          semester: 2,
          degree: 'BSc',
          messaged: true,
          talkedTo: false,
          briefedAboutClub: true,
          briefedAboutSecurity: false,
          membershipStartDate: '2024-01-01',
          notes: 'John is interested in AI projects',
        },
        {
          firstName: 'Jane',
          lastName: 'Smith',
          emailPrivate: 'jane.smith@example.com',
          phoneMobile: '9876543210',
          courseId: secondCourseId,
          semester: 4,
          degree: 'MSc',
          messaged: true,
          talkedTo: true,
          briefedAboutClub: true,
          briefedAboutSecurity: true,
          membershipStartDate: '2023-06-15',
          notes: 'Jane is already part of the robotics team',
        },
      ].filter((m) => !existingSeedMemberEmails.has(m.emailPrivate))

      if (seedMembers.length === 0) {
        logger.info('demo members already exist, skipping member seed')
        return
      }

      const insertedMembers = await tx.insert(members).values(seedMembers).returning()

      const memberRelations = insertedMembers.flatMap((member) => {
        if (member.emailPrivate === 'john.doe@example.com') {
          return [{ memberId: member.id, fieldId: defaultFieldId }]
        }
        if (member.emailPrivate === 'jane.smith@example.com') {
          return [
            { memberId: member.id, fieldId: defaultFieldId },
            { memberId: member.id, fieldId: softwareFieldId },
          ]
        }
        return []
      })

      if (memberRelations.length > 0) {
        await tx.insert(memberFields).values(memberRelations)
      }
    })

    logger.info('seeding completed successfully')
  } catch (err) {
    logger.error('seeding failed', { err: String(err) })
    process.exit(1)
  }

  process.exit()
}

seedDatabase()
