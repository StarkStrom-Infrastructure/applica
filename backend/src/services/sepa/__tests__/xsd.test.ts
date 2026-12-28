// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { buildPain008 } from '../pain008'
import { baseInput, nonEeaInput } from './fixture'

// Structural check against the ISO 20022 schema (schema/README.md) with xmllint;
// CI installs it, locally the test is skipped without it
const xmllint = Bun.which('xmllint')
const schema = `${import.meta.dir}/schema/pain.008.001.08.xsd`

const validate = (xml: string): { ok: boolean; output: string } => {
  const proc = Bun.spawnSync([xmllint as string, '--noout', '--schema', schema, '-'], { stdin: new TextEncoder().encode(xml) })
  return { ok: proc.exitCode === 0, output: proc.stderr.toString() }
}

describe.skipIf(!xmllint)('pain.008.001.08 against the ISO 20022 schema', () => {
  test('golden file', async () => {
    const result = validate(await Bun.file(`${import.meta.dir}/golden/pain008-08.xml`).text())
    expect(result.output).toContain('validates')
    expect(result.ok).toBe(true)
  })

  test('builder output with one transaction, no BICs, long and special-character fields', () => {
    const input = baseInput()
    input.creditor.bic = undefined
    input.transactions = [
      {
        ...input.transactions[0]!,
        debtor: { name: `Jürgen Groß & Söhne <GbR> ${'x'.repeat(100)}`, iban: 'DE02120300000000202051' },
        remittance: `Beitrag "Sommer" 2027 ${'y'.repeat(200)}`,
      },
    ]
    const result = validate(buildPain008(input))
    expect(result.ok).toBe(true)
  })

  test('debtor outside the EEA with structured addresses', () => {
    expect(validate(buildPain008(nonEeaInput())).ok).toBe(true)
  })
})

test('xmllint is available in CI', () => {
  if (process.env['CI']) expect(xmllint).toBeTruthy()
})
