// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
// Takes the screenshots of the user guide: npm run screenshots
//
// It starts the test stack (docker-compose.test.yml plus compose.yml next to
// this file) as its own compose project, fills it with the fictional club
// "Musterverein", signs in as each role and photographs the pages in light and
// dark mode. The stack is removed afterwards, and nothing but the PNG files in
// docs/assets/screenshots/ changes.
//
// Needs Docker and Node 22+, and Chromium for Playwright (bunx playwright
// install chromium). Options: --keep leaves the stack running, --reuse skips
// start and seeding of a stack left by --keep, --only=a,b takes only the
// shots whose group is named (see GROUPS at the end).

import { chromium } from '@playwright/test'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const here = import.meta.dirname
const repo = path.resolve(here, '../..')
const out = path.join(repo, 'docs/assets/screenshots')
const args = process.argv.slice(2)
const KEEP = args.includes('--keep')
const REUSE = args.includes('--reuse')
const ONLY = (args.find((a) => a.startsWith('--only=')) ?? '').slice(7).split(',').filter(Boolean)

const FRONTEND = 'http://localhost:3000'
const API = 'http://localhost:8080/api'
const MAIL = 'http://localhost:1080'
const PASSWORD = 'test123'
const SIZE = { width: 1280, height: 800 }
const PHONE = { width: 390, height: 844 }

const COMPOSE = [
  'compose', '-p', 'applica-screenshots',
  '-f', 'docker-compose.test.yml', '-f', 'e2e/screenshots/compose.yml',
  '--env-file', '.env.test',
]

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function docker(argv, input) {
  const result = spawnSync('docker', argv, { cwd: repo, input, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`docker ${argv.slice(0, 6).join(' ')} failed: ${result.stderr || result.stdout}`)
  return result.stdout
}

// ---------------------------------------------------------------- stack

async function waitFor(what, check, seconds = 300) {
  for (let i = 0; i < seconds; i++) {
    try {
      if (await check()) return
    } catch {
      // not up yet
    }
    await sleep(1000)
  }
  throw new Error(`${what} did not come up`)
}

function stackIsRunning() {
  const names = docker(['ps', '--format', '{{.Names}}']).split('\n')
  return names.some((n) => /^applica-(frontend|backend|postgres|ldap|oidc|mail)-test$/.test(n))
}

async function startStack() {
  if (stackIsRunning()) {
    throw new Error('A test stack is already running (ports 3000, 8080 ...). Stop it first: docker compose -f docker-compose.test.yml down')
  }
  console.log('> starting the test stack (the first build takes a few minutes)')
  docker([...COMPOSE, 'up', '-d', '--build', 'backend', 'frontend', 'openldap', 'oidc', 'mailcatcher'])
  await waitFor('backend', async () => (await fetch(`${API}/ready`)).ok)
  await waitFor('frontend', async () => (await fetch(`${FRONTEND}/login`)).ok)
}

function stopStack() {
  console.log('> removing the test stack')
  docker([...COMPOSE, 'down', '-v', '--remove-orphans'])
}

const ldap = (command, ldif) =>
  docker(['exec', '-i', 'applica-ldap-test', 'container', 'run', '--', command, '-x', '-H', 'ldap://localhost:3890', '-D', 'cn=admin,dc=example,dc=com', '-w', 'admin123'], ldif)

const sql = (statement) =>
  docker(['exec', 'applica-postgres-test', 'psql', '-U', 'postgres', '-d', 'applica_test', '-tA', '-c', statement])

// ---------------------------------------------------------------- API

function jwtSecret() {
  const line = fs.readFileSync(path.join(repo, '.env.test'), 'utf8').split('\n').find((l) => l.startsWith('JWT_SECRET='))
  return line?.slice('JWT_SECRET='.length).trim() || 'dev-secret-change-in-production-0123456789'
}

/** The token a member gets from the SSO login: signs in as that uid without a browser */
function memberToken(uid, name) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const body = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: uid, name, role: 'member', iss: 'applica', aud: 'applica-portal', exp: Math.floor(Date.now() / 1000) + 1800 })}`
  return `${body}.${createHmac('sha256', jwtSecret()).update(body).digest('base64url')}`
}

async function call(token, method, url, body) {
  const response = await fetch(`${API}${url}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${method} ${url} -> ${response.status} ${text.slice(0, 200)}`)
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

async function boardToken() {
  return (await call(null, 'POST', '/auth/login', { userName: 'vorstand', password: PASSWORD })).token
}

// ---------------------------------------------------------------- seed data

// Test IBANs with valid check digits, one per member
const IBANS = [
  ['DE02120300000000202051', 'BYLADEM1001'],
  ['DE02500105170137075030', 'INGDDEFFXXX'],
  ['DE02100100100006820101', 'PBNKDEFFXXX'],
  ['DE89370400440532013000', 'COBADEFFXXX'],
  ['DE75512108001245126199', 'SOGEDEFFXXX'],
]

// Fictional people. `fields` are the areas, `uid` is filled in when created.
const PEOPLE = [
  { key: 'erika', first: 'Erika', last: 'Mustermann', start: '2024-10-01', fields: ['Mechanic'] },
  { key: 'lena', first: 'Lena', last: 'Beispiel', start: '2023-10-01', fields: ['Software'] },
  { key: 'max', first: 'Max', last: 'Muster', start: '2024-04-01', fields: ['Electric'] },
  { key: 'sophie', first: 'Sophie', last: 'Probe', start: '2025-04-01', fields: ['Mechanic'] },
  { key: 'paul', first: 'Paul', last: 'Beispiel', start: '2024-10-01', fields: ['Electric'] },
  { key: 'anna', first: 'Anna', last: 'Muster', start: '2025-10-01', fields: ['Operations'] },
  { key: 'felix', first: 'Felix', last: 'Probe', start: '2022-10-01', fields: ['Mechanic', 'Electric'] },
  { key: 'marie', first: 'Marie', last: 'Testmann', start: '2025-10-01', fields: ['Software'] },
  { key: 'jonas', first: 'Jonas', last: 'Mustermann', start: '2023-04-01', fields: ['Unentschlossen'] },
  { key: 'clara', first: 'Clara', last: 'Beispiel', start: '2021-10-01', end: '2025-09-30', fields: ['Software'] },
  { key: 'tom', first: 'Tom', last: 'Probe', start: '2024-10-01', transfer: true, fields: ['Operations'] },
]

const slug = (value) => value.toLowerCase()

async function createMembers(token, state) {
  const fields = await call(token, 'GET', '/fields')
  const fieldId = (name) => fields.find((f) => f.name === name)?.id
  state.members = {}

  for (const [index, person] of PEOPLE.entries()) {
    const [iban, bic] = IBANS[index % IBANS.length]
    const email = `${slug(person.first)}.${slug(person.last)}@example.org`
    const payload = {
      membershipNumber: String(1001 + index),
      firstName: person.first,
      lastName: person.last,
      birthDate: `${2000 + (index % 5)}-0${(index % 9) + 1}-1${index % 9}`,
      faculty: 'Informatik',
      studentId: String(1234500 + index),
      ...(index === 0 ? { emergencyContactName: 'Max Beispiel', emergencyContactPhone: '+49 151 98765432' } : {}),
      street: 'Musterstraße',
      houseNumber: String(index + 1),
      postalCode: '12345',
      city: 'Musterstadt',
      country: 'DE',
      phoneMobile: `+49 151 1234567${index % 10}`,
      emailPrivate: email,
      emailUniversity: `${slug(person.first)}.${slug(person.last)}@uni.example.org`,
      membershipType: 'regular',
      isHonoraryMember: false,
      membershipStartDate: person.start,
      ...(person.end ? { membershipEndDate: person.end } : {}),
      applicationSignaturePlace: 'Musterstadt',
      applicationSignatureDate: person.start,
      payment: true,
      fields: person.fields.map(fieldId).filter(Boolean),
      ...(person.transfer
        ? { paymentMethod: 'transfer' }
        : { paymentMethod: 'direct_debit', accountHolder: `${person.first} ${person.last}`, iban, bic }),
    }
    await call(token, 'POST', '/members', payload)
    const found = await call(token, 'GET', `/members?search=${encodeURIComponent(email)}`)
    const member = found.find((m) => m.emailPrivate === email)
    state.members[person.key] = { id: member.id, uid: member.ldapUid, name: `${person.first} ${person.last}`, email }
  }
}

/** A hand-drawn looking signature, as the pad would produce it */
async function drawSignature(browser) {
  const page = await browser.newPage()
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 500
    canvas.height = 160
    const g = canvas.getContext('2d')
    g.strokeStyle = '#111'
    g.lineWidth = 4
    g.lineCap = 'round'
    g.beginPath()
    g.moveTo(30, 110)
    g.bezierCurveTo(60, 20, 90, 20, 105, 100)
    g.bezierCurveTo(120, 150, 150, 40, 190, 60)
    g.bezierCurveTo(230, 80, 220, 120, 270, 70)
    g.bezierCurveTo(320, 20, 330, 130, 380, 90)
    g.bezierCurveTo(410, 70, 430, 100, 470, 85)
    g.stroke()
    return canvas.toDataURL('image/png')
  })
  await page.close()
  return png
}

async function seedInstructions(token, state, signature) {
  const list = await call(token, 'GET', '/instructions')
  const byName = Object.fromEntries(list.map((i) => [i.name, i]))
  state.instructions = byName
  const hv = byName['Unterweisung HV']
  const texts = {
    Vereinsunterweisung: 'Verhalten im Verein: Hausordnung, Umgang mit Vereinseigentum, Meldung von Unfällen und Beinahe-Unfällen.',
    Werkstattunterweisung: 'Sicherheit in der Werkstatt: Schutzausrüstung, Umgang mit Maschinen, Verhalten im Brandfall, Erste Hilfe.',
    'Unterweisung Mechanics': 'Mechanik: Heben und Tragen, Arbeiten mit Hebezeugen, Spannmittel und Schleifgeräte.',
    'Unterweisung Electric': 'Elektrik: Arbeiten an Kleinspannung, Fünf Sicherheitsregeln, Umgang mit Akkus.',
    'Unterweisung HV': 'Hochvolt: Spannungsfreischalten, Sicherheitsabstände, Verhalten bei Unfällen mit Hochvoltsystemen.',
  }
  for (const [name, description] of Object.entries(texts)) await call(token, 'PUT', `/instructions/${byName[name].id}`, { description })
  const m = state.members

  // Manual assignment: HV for two Electric members
  for (const key of ['max', 'felix']) await call(token, 'POST', `/instructions/${hv.id}/assignments`, { memberId: m[key].id })

  const sign = async (key, name) => {
    const own = await call(memberToken(m[key].uid, m[key].name), 'GET', '/me/instructions')
    const item = own.find((i) => i.name === name)
    if (!item) return
    await call(memberToken(m[key].uid, m[key].name), 'POST', `/me/instructions/${item.id}/sign`, {
      version: item.version,
      signaturePng: signature,
      signedPlace: 'Musterstadt',
    })
  }

  // Who signed what; the instructor confirms some of it
  const signed = {
    erika: ['Vereinsunterweisung', 'Unterweisung Mechanics'],
    max: ['Vereinsunterweisung', 'Werkstattunterweisung', 'Unterweisung Electric', 'Unterweisung HV'],
    sophie: ['Vereinsunterweisung', 'Werkstattunterweisung', 'Unterweisung Mechanics'],
    paul: ['Vereinsunterweisung', 'Werkstattunterweisung'],
    felix: ['Vereinsunterweisung', 'Werkstattunterweisung', 'Unterweisung Mechanics', 'Unterweisung Electric', 'Unterweisung HV'],
    anna: ['Vereinsunterweisung'],
    marie: ['Vereinsunterweisung', 'Werkstattunterweisung'],
    lena: ['Vereinsunterweisung'],
    jonas: ['Vereinsunterweisung'],
  }
  for (const [key, names] of Object.entries(signed)) for (const name of names) await sign(key, name)

  // Add the instructor to the group, then let her confirm most of it
  ldap('ldapmodify', `dn: cn=instructors,ou=group,dc=example,dc=com\nchangetype: modify\nadd: memberUid\nmemberUid: ${m.lena.uid}\n`)
  const lena = memberToken(m.lena.uid, m.lena.name)
  const pending = await call(lena, 'GET', '/instructions/confirmations')
  const stayOpen = new Set([`${m.erika.name}|Unterweisung Mechanics`, `${m.paul.name}|Werkstattunterweisung`, `${m.marie.name}|Werkstattunterweisung`])
  for (const row of pending) {
    const who = `${row.firstName ?? ''} ${row.lastName ?? ''}`.trim()
    const key = `${who}|${row.instructionName ?? row.name}`
    if (row.memberId === m.lena.id || stayOpen.has(key)) continue
    await call(lena, 'POST', `/instructions/confirmations/${row.id}/confirm`)
  }

  // On paper: Jonas' workshop instruction is long over. A new version of HV makes Max' signature outdated.
  await call(token, 'POST', `/instructions/members/${m.jonas.id}/paper`, { instructionId: byName.Werkstattunterweisung.id, receivedOn: '2024-01-15', note: 'Papierliste vom Werkstatttag' })
  await call(token, 'POST', `/instructions/members/${m.anna.id}/paper`, { instructionId: byName.Werkstattunterweisung.id, receivedOn: '2026-02-03' })
  await call(token, 'PUT', `/instructions/${hv.id}`, { bumpVersion: true })
}

const isoDay = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)

async function seedDunning(token, state) {
  const m = state.members
  const claim = { semesters: ['WS 2025/26'], dueDate: isoDay(14), chargebackFeeCents: 300, overridePaid: false, signerPhone: '+49 151 12345678' }
  const memberIds = [m.max.id, m.sophie.id]
  const dry = await call(token, 'POST', '/dunning/send/dry-run', { ...claim, memberIds })
  await call(token, 'POST', '/dunning/send', { ...claim, memberIds, confirmHash: dry.confirmHash ?? dry.hash })
  await call(token, 'POST', '/dunning/manual', {
    memberId: m.paul.id, semesters: ['SS 2025'], amountCents: 2500, stage: 2,
    firstSentOn: '2025-11-03', firstDueDate: '2025-11-24', secondSentOn: '2025-12-01', secondDueDate: '2025-12-15',
    channel: 'letter', note: 'Brief an die Heimatadresse',
  })
  const cases = await call(token, 'GET', '/dunning')
  const sophie = cases.find((c) => c.memberId === m.sophie.id)
  await call(token, 'PATCH', `/dunning/${sophie.id}`, { status: 'paid' })
}

const BUSINESS_DAY = (from) => {
  const day = new Date(Date.now() + from * 86_400_000)
  while ([0, 6].includes(day.getUTCDay())) day.setUTCDate(day.getUTCDate() + 1)
  return day.toISOString().slice(0, 10)
}

async function seedSepa(token, state) {
  const run = await call(token, 'POST', '/sepa/runs', { collectionDate: BUSINESS_DAY(2), amountCents: 2500, remittanceInfo: 'Mitgliedsbeitrag Wintersemester 2026/27' })
  await call(token, 'POST', `/sepa/runs/${run.id ?? run.run?.id}/prenotifications`)
  const id = run.id ?? run.run?.id
  await waitFor('the prenotifications', async () => (await call(token, 'GET', `/sepa/runs/${id}`)).run.status === 'prenotified', 120)
  await call(token, 'POST', `/sepa/runs/${id}/export`)
  // The return has to lie after the collection date: move the date into the past
  sql(`UPDATE sepa_runs SET collection_date = '2026-10-01' WHERE id = ${id}`)
  const detail = await call(token, 'GET', `/sepa/runs/${id}`)
  const item = detail.items.find((i) => i.memberId === state.members.felix.id) ?? detail.items[0]
  await call(token, 'POST', `/sepa/runs/${id}/items/${item.id}/return`, { code: 'AM04', returnedOn: '2026-10-06', feeCents: 350 })
  // A second run on a later date stays a draft
  await call(token, 'POST', '/sepa/runs', { collectionDate: BUSINESS_DAY(40), amountCents: 2500, remittanceInfo: 'Mitgliedsbeitrag Sommersemester 2027' })
  state.sepaRun = id
}

// ---------------------------------------------------------------- browser helpers

async function newPage(browser, viewport = SIZE, extra = {}) {
  const context = await browser.newContext({ viewport, locale: 'de-DE', timezoneId: 'Europe/Berlin', colorScheme: 'light', acceptDownloads: true, ...extra })
  await context.addCookies([{ name: 'applica_locale', value: 'de', url: FRONTEND }])
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  return page
}

async function hydrated(page) {
  // The first paint is server-rendered: typing before hydration is wiped
  await page.waitForLoadState('networkidle')
  await page.waitForTimeout(700)
}

async function fillField(page, label, value) {
  const input = page.getByLabel(new RegExp(`^${label}`)).first()
  for (let attempt = 0; attempt < 4; attempt++) {
    await input.fill(value)
    if ((await input.inputValue()) === value) return
    await page.waitForTimeout(400)
  }
  throw new Error(`Could not fill "${label}"`)
}

async function useGerman(page) {
  const button = page.getByRole('button', { name: /sprache|language/i })
  if ((await button.count()) && (await button.innerText()).trim() === 'EN') await button.click()
}

async function passwordLogin(page, user) {
  await page.goto(`${FRONTEND}/login`)
  await hydrated(page)
  await fillField(page, 'Benutzername', user)
  await fillField(page, 'Passwort', PASSWORD)
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click()
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 })
  await useGerman(page)
}

async function ssoLogin(page, member) {
  await page.goto(`${FRONTEND}/login`)
  await hydrated(page)
  await page.getByRole('button', { name: 'Mit SSO anmelden' }).click()
  await page.waitForURL(/oidc\.local:8090/)
  await page.locator('input[name="username"]').fill(member.uid)
  await page.locator('textarea[name="claims"]').fill(JSON.stringify({ preferred_username: member.uid, name: member.name }))
  await page.locator('input[type="submit"]').click()
  await page.getByRole('heading', { name: 'Meine Daten', level: 1 }).waitFor({ timeout: 30_000 })
  await useGerman(page)
}

// Chromium compresses its PNG files for speed. Packing the image data again
// at the highest level keeps every pixel and saves a good part of the size.
function recompress(file) {
  const png = fs.readFileSync(file)
  const chunks = []
  const idat = []
  for (let pos = 8; pos < png.length; ) {
    const length = png.readUInt32BE(pos)
    const type = png.toString('latin1', pos + 4, pos + 8)
    const data = png.subarray(pos + 8, pos + 8 + length)
    if (type === 'IDAT') {
      if (idat.length === 0) chunks.push({ type })
      idat.push(data)
    } else {
      chunks.push({ type, data })
    }
    pos += 12 + length
  }
  const packed = zlib.deflateSync(zlib.inflateSync(Buffer.concat(idat)), { level: 9, memLevel: 9 })
  const parts = [png.subarray(0, 8)]
  for (const chunk of chunks) {
    const data = chunk.type === 'IDAT' ? packed : chunk.data
    const header = Buffer.alloc(8)
    header.writeUInt32BE(data.length)
    header.write(chunk.type, 4, 'latin1')
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([header.subarray(4), data])))
    parts.push(header, data, crc)
  }
  fs.writeFileSync(file, Buffer.concat(parts))
}

const taken = []

/** One picture in light and dark: name.png and name-dark.png. `target` crops to one element. */
async function shoot(page, name, { target, fullPage = false } = {}) {
  await page.mouse.move(0, 0)
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme })
    await page.waitForTimeout(700)
    const file = path.join(out, `${name}${scheme === 'dark' ? '-dark' : ''}.png`)
    if (target) await target.screenshot({ path: file })
    else await page.screenshot({ path: file, fullPage })
    recompress(file)
    taken.push(file)
  }
  await page.emulateMedia({ colorScheme: 'light' })
  console.log(`  ${name}`)
}

const row = (page, text) => page.locator('.el-table__body .el-table__row', { hasText: text }).first()
const dialog = (page) => page.locator('.el-dialog:visible').first()

async function rowMenu(page, rowLocator, entry) {
  await rowLocator.getByRole('button', { name: 'Aktionen' }).click()
  await page.locator('.el-dropdown-menu:visible .el-dropdown-menu__item', { hasText: entry }).click()
}

async function closeDialogs(page) {
  await page.keyboard.press('Escape')
  await page.waitForTimeout(500)
}

/** Waits until the page stopped loading things: tables fetch after hydration */
async function settle(page) {
  await page.waitForLoadState('networkidle')
  await page.waitForTimeout(800)
}

// ---------------------------------------------------------------- applications (public)

async function mailLink(email) {
  for (let i = 0; i < 40; i++) {
    const messages = await (await fetch(`${MAIL}/messages`)).json()
    const hit = messages.reverse().find((m) => /bestätige deinen Mitgliedsantrag/i.test(m.subject) && m.recipients.some((r) => r.includes(email)))
    if (hit) return (await (await fetch(`${MAIL}/messages/${hit.id}.plain`)).text()).match(/http:\/\/\S+bestaetigen\?token=\S+/)?.[0]?.trim()
    await sleep(500)
  }
  throw new Error(`No confirmation mail for ${email}`)
}

async function drawOnPad(page) {
  await page.waitForTimeout(800)
  // The pad must size itself when the dialog opens: fail if the canvas is still 0 px wide
  const w = await page.locator('canvas').evaluate((c) => c.width)
  if (!(w > 0)) throw new Error(`signature canvas has width ${w}`)
  const canvas = page.locator('canvas')
  await canvas.scrollIntoViewIfNeeded()
  const box = await canvas.boundingBox()
  await page.mouse.move(box.x + 40, box.y + 100)
  await page.mouse.down()
  for (let t = 0; t <= 1; t += 0.02) await page.mouse.move(box.x + 40 + t * 300, box.y + box.height / 2 + Math.sin(t * 9) * 35 * (1 - 0.4 * t))
  await page.mouse.up()
  await page.waitForTimeout(400)
}

/** Fills the public form; `shots` takes the pictures of the guide on the way */
async function applyOnline(browser, person, { shots = false, confirm = true } = {}) {
  const page = await newPage(browser)
  await page.goto(`${FRONTEND}/mitgliedsantrag`)
  await page.getByRole('heading', { name: 'Mitgliedsantrag' }).waitFor()
  await hydrated(page)
  for (const [label, value] of [
    ['Vorname', person.first], ['Nachname', person.last], ['Geburtsdatum', person.birth], ['Matrikelnummer', person.studentId],
    ['Straße', 'Musterstraße'], ['Hausnummer', '7'], ['Postleitzahl', '12345'], ['Wohnort', 'Musterstadt'],
    ['Telefon Mobil', '+4915112345678'], ['E-Mail Privat', person.email], ['E-Mail Hochschule', `${slug(person.first)}@uni.example.org`],
  ]) await fillField(page, label, value)
  await page.locator('label', { hasText: 'Fakultät' }).locator('.el-select').click()
  await page.locator('.el-select-dropdown__item', { hasText: 'Informatik' }).first().click()
  if (shots) await shoot(page, 'antrag-person', { fullPage: true })
  await page.getByRole('button', { name: 'Weiter' }).click()
  await page.getByText('Interessensgebiete').waitFor()
  await page.getByRole('button', { name: 'Weiter' }).click()
  await fillField(page, 'Name des Kontoinhabers', `${person.first} ${person.last}`)
  await fillField(page, 'IBAN', 'DE02120300000000202051')
  await fillField(page, 'BIC', 'BYLADEM1001')
  if (shots) await shoot(page, 'antrag-sepa', { fullPage: true })
  await page.getByRole('button', { name: 'Weiter' }).click()
  const boxes = page.locator('.el-checkbox')
  await boxes.first().waitFor()
  for (let i = 0; i < 4; i++) await boxes.nth(i).click()
  await fillField(page, 'Ort', 'Musterstadt')
  await drawOnPad(page)
  const widget = page.locator('altcha-widget')
  if (await widget.count()) await widget.getByRole('checkbox').waitFor()
  if (await widget.count()) await widget.getByRole('checkbox').check().catch(() => undefined)
  if (await widget.count()) await page.waitForFunction(() => document.querySelector('altcha-widget')?.shadowRoot?.querySelector('input[type=checkbox]')?.checked || document.querySelector('altcha-widget input[type=checkbox]')?.checked, null, { timeout: 60_000 })
  if (shots) await shoot(page, 'antrag-unterschrift', { fullPage: true })
  await page.getByRole('button', { name: 'Antrag absenden' }).click()
  await page.getByText('Fast geschafft').waitFor()
  if (shots) await shoot(page, 'antrag-gesendet')
  if (confirm) {
    await page.goto(await mailLink(person.email))
    await page.getByRole('button', { name: 'Antrag bestätigen' }).waitFor()
    if (shots) await shoot(page, 'antrag-bestaetigen')
    await page.getByRole('button', { name: 'Antrag bestätigen' }).click()
    await page.getByText('Antrag bestätigt').first().waitFor()
    if (shots) await shoot(page, 'antrag-bestaetigt')
  }
  await page.context().close()
}

// ---------------------------------------------------------------- the shots

const GROUPS = {
  async public(browser) {
    const page = await newPage(browser)
    await page.goto(`${FRONTEND}/login`)
    await hydrated(page)
    await shoot(page, 'login')
    await page.context().close()
  },

  async applications(browser) {
    await applyOnline(browser, { first: 'Nora', last: 'Probe', birth: '2003-05-14', studentId: '1234567', email: 'nora.probe@example.org' }, { shots: true })
    await applyOnline(browser, { first: 'Ben', last: 'Beispiel', birth: '2002-09-30', studentId: '2345678', email: 'ben.beispiel@example.org' })
    await applyOnline(browser, { first: 'Lukas', last: 'Muster', birth: '2001-01-21', studentId: '3456789', email: 'lukas.muster@example.org' }, { confirm: false })
  },

  async member(browser, state) {
    const page = await newPage(browser)
    await ssoLogin(page, state.members.erika)
    await settle(page)
    await shoot(page, 'meine-daten', { fullPage: true })
    await page.getByRole('button', { name: 'Ändern' }).click()
    await page.locator('form').waitFor()
    await shoot(page, 'meine-daten-aendern')
    await page.getByRole('button', { name: 'Abbrechen' }).click()

    const consent = page.getByRole('heading', { name: 'Fotos, Videos und Social Media' })
    await consent.scrollIntoViewIfNeeded()
    await shoot(page, 'einwilligung', { target: consent.locator('xpath=following-sibling::div[1]') })

    await page.getByRole('button', { name: 'Unterschreiben', exact: true }).first().click()
    const sign = dialog(page)
    await sign.getByLabel(/^Ort/).fill('Musterstadt')
    await drawOnPad(page)
    await shoot(page, 'unterweisung-unterschreiben')
    await closeDialogs(page)
    await page.context().close()

    // On the phone
    const phone = await newPage(browser, PHONE, { isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
    await ssoLogin(phone, state.members.erika)
    await settle(phone)
    await shoot(phone, 'mobil-meine-daten')
    const list = phone.locator('section').first()
    await list.scrollIntoViewIfNeeded()
    await shoot(phone, 'mobil-unterweisungen', { target: list })
    await phone.context().close()
  },

  async instructor(browser, state) {
    const page = await newPage(browser, { width: 1280, height: 1000 })
    await ssoLogin(page, state.members.lena)
    await settle(page)
    const heading = page.getByRole('heading', { name: 'Bestätigungen' })
    await heading.waitFor()
    await heading.scrollIntoViewIfNeeded()
    await page.locator('section').first().evaluate((e) => e.scrollIntoView())
    await shoot(page, 'unterweiser-bestaetigen')
    await page.context().close()
  },

  async leader(browser) {
    const page = await newPage(browser)
    await passwordLogin(page, 'feldleiter')
    await settle(page)
    await shoot(page, 'feldleiter-mitglieder')
    await page.goto(`${FRONTEND}/instructions`)
    await page.locator('.el-table__row').first().waitFor()
    await settle(page)
    await shoot(page, 'feldleiter-unterweisungen')
    await page.context().close()
  },

  async board(browser, state) {
    const page = await newPage(browser, { width: 1280, height: 1000 })
    await passwordLogin(page, 'vorstand')
    await page.locator('.el-table__row').first().waitFor()
    await settle(page)

    // Applications
    await page.goto(`${FRONTEND}/membership-applications`)
    await page.locator('.el-table__row').first().waitFor()
    await settle(page)
    await shoot(page, 'antraege')
    await rowMenu(page, row(page, 'Probe'), 'Antrag ansehen')
    await dialog(page).waitFor()
    await page.waitForTimeout(800)
    await shoot(page, 'antrag-ansehen')
    await closeDialogs(page)
    await rowMenu(page, row(page, 'Probe'), 'Annehmen')
    await dialog(page).waitFor()
    await shoot(page, 'antrag-annehmen')
    await closeDialogs(page)

    // Members
    await page.goto(`${FRONTEND}/members`)
    await page.locator('.el-table__row').first().waitFor()
    await settle(page)
    await shoot(page, 'mitglieder')
    await page.getByPlaceholder('Suche').fill('Muster')
    await page.waitForTimeout(1000)
    await shoot(page, 'mitglieder-suche')
    await page.getByPlaceholder('Suche').fill('')
    await page.waitForTimeout(800)
    await rowMenu(page, row(page, 'Erika'), 'Mitglied ansehen')
    await dialog(page).waitFor()
    await page.waitForTimeout(1000)
    await shoot(page, 'mitglied-ansehen')
    await closeDialogs(page)
    await page.getByRole('button', { name: 'Neues Mitglied' }).click()
    await dialog(page).waitFor()
    await page.waitForTimeout(800)
    await shoot(page, 'mitglied-neu')
    await closeDialogs(page)

    // Dunning notice from the member list
    await row(page, 'Anna').locator('.el-checkbox').first().click()
    await row(page, 'Jonas').locator('.el-checkbox').first().click()
    await page.getByRole('button', { name: 'Mahnung senden' }).click()
    await dialog(page).waitFor()
    await page.waitForTimeout(1200)
    await dialog(page).locator('.el-select').first().click()
    await page.locator('.el-select-dropdown__item:visible').first().click()
    await dialog(page).locator('.el-dialog__header').click()
    await page.waitForTimeout(500)
    await shoot(page, 'mahnung-senden')
    await dialog(page).getByRole('button', { name: 'Abbrechen' }).click()
    await page.waitForTimeout(600)
    await page.getByRole('button', { name: 'Auswahl aufheben' }).click()

    // CSV import
    await page.getByRole('button', { name: 'CSV importieren' }).click()
    await dialog(page).waitFor()
    const csv = path.join(repo, 'e2e/screenshots/import-example.csv')
    await dialog(page).locator('input[type=file]').setInputFiles(csv)
    await page.getByText(/Probelauf/).first().waitFor()
    await page.waitForTimeout(800)
    await shoot(page, 'mitglieder-import')
    await closeDialogs(page)

    // Dunning
    await page.goto(`${FRONTEND}/dunning`)
    await page.locator('.el-table__row').first().waitFor()
    await settle(page)
    await shoot(page, 'mahnungen')
    await page.getByRole('button', { name: 'Mahnung nachtragen' }).click()
    await dialog(page).waitFor()
    await page.waitForTimeout(600)
    await shoot(page, 'mahnung-nachtragen')
    await closeDialogs(page)

    // SEPA
    await page.goto(`${FRONTEND}/sepa`)
    await page.locator('.el-table__row').first().waitFor()
    await settle(page)
    await shoot(page, 'sepa')
    await page.locator('.el-table__body .el-table__row', { hasText: 'Exportiert' }).first().click()
    await page.getByText('Rücklastschrift erfassen').first().waitFor()
    await settle(page)
    await shoot(page, 'sepa-lauf', { fullPage: true })
    await page.getByRole('button', { name: 'Rücklastschrift erfassen' }).first().click()
    await dialog(page).waitFor()
    await dialog(page).locator('.el-select').first().click()
    await page.locator('.el-select-dropdown__item:visible', { hasText: 'AM04' }).first().click()
    await dialog(page).locator('.el-dialog__header').click()
    await page.waitForTimeout(500)
    await shoot(page, 'sepa-ruecklastschrift')
    await closeDialogs(page)

    // Instructions
    await page.goto(`${FRONTEND}/instructions`)
    await page.locator('.el-table__row').first().waitFor()
    await settle(page)
    await shoot(page, 'unterweisungen-uebersicht', { fullPage: true })
    await page.getByRole('tab', { name: 'Bestätigungen' }).click()
    await page.waitForTimeout(1200)
    await shoot(page, 'unterweisungen-bestaetigungen')
    await page.getByRole('tab', { name: 'Unterweisungen', exact: true }).click()
    await page.waitForTimeout(800)
    await shoot(page, 'unterweisungen-verwalten')
    await row(page, 'Unterweisung HV').getByRole('button', { name: 'Bearbeiten' }).click()
    await dialog(page).waitFor()
    await dialog(page).locator('.el-checkbox', { hasText: 'Inhalt geändert' }).click()
    await shoot(page, 'unterweisung-bearbeiten')
    await closeDialogs(page)
    await row(page, 'Unterweisung HV').getByRole('button', { name: 'Zuweisungen' }).click()
    await dialog(page).waitFor()
    await page.waitForTimeout(800)
    await shoot(page, 'unterweisung-zuweisen')
    await closeDialogs(page)
    await page.getByRole('tab', { name: 'Übersicht' }).click()
    await page.waitForTimeout(800)
    await row(page, 'Mustermann, Jonas').getByRole('button', { name: 'Papier erfassen' }).click()
    await dialog(page).waitFor()
    await page.waitForTimeout(800)
    await shoot(page, 'unterweisung-papier')
    await closeDialogs(page)

    // Audit log
    await page.goto(`${FRONTEND}/audit-log`)
    await page.locator('.el-table__row').first().waitFor()
    await settle(page)
    await shoot(page, 'protokoll')
    await page.context().close()
  },
}

// ---------------------------------------------------------------- main

async function main() {
  fs.mkdirSync(out, { recursive: true })
  const statePath = path.join(repo, 'e2e/screenshots/.state.json')
  let state = {}

  try {
    const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP oidc.local 127.0.0.1', '--lang=de-DE'] })
    try {
      if (!REUSE) {
        await startStack()
        ldap('ldapadd', fs.readFileSync(path.join(here, 'ldap.ldif'), 'utf8'))
        ldap('ldapmodify', 'dn: cn=fieldleader,ou=group,dc=example,dc=com\nchangetype: modify\nadd: memberUid\nmemberUid: feldleiter\n')
        docker([...COMPOSE, 'exec', '-T', 'backend', 'bun', 'run', 'db:seed'])
        const token = await boardToken()
        await createMembers(token, state)
        await seedInstructions(token, state, await drawSignature(browser))
        await seedDunning(token, state)
        await seedSepa(token, state)
        fs.writeFileSync(statePath, JSON.stringify(state))
      } else {
        state = JSON.parse(fs.readFileSync(statePath, 'utf8'))
      }

      for (const [name, group] of Object.entries(GROUPS)) {
        if (ONLY.length > 0 && !ONLY.includes(name)) continue
        console.log(`> ${name}`)
        await group(browser, state)
      }
    } finally {
      await browser.close()
    }
  } finally {
    if (!KEEP) {
      stopStack()
      fs.rmSync(statePath, { force: true })
    }
  }
  console.log(`${taken.length} pictures in docs/assets/screenshots/`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
