#!/usr/bin/env node
// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
// Regenerates public/licenses.json from the installed production dependencies
// of both apps, so the in-app "About" page always reflects what's actually
// shipped. Run via `bun run licenses:generate`; CI generates it before the frontend image build (not in git).

import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const frontendDir = dirname(dirname(fileURLToPath(import.meta.url)))
const repoRoot = dirname(frontendDir)
const checkerBin = join(frontendDir, 'node_modules', '.bin', 'license-checker-rseidelsohn')

// Platform/arch-specific native-binary sub-packages (e.g. esbuild/oxc/napi
// style `foo-linux-x64-gnu` variants) are the same license as their parent
// package and aren't separately meaningful for attribution. They're also the
// main source of nondeterminism between machines/CI runners (only the
// variant matching the current platform gets installed), so excluding them
// keeps the generated snapshot stable across environments.
const PLATFORM_BINARY_PATTERN = /-(linux|darwin|win32|freebsd|android)-|-(gnu|musl)$|binding[-/]/i

function isPlatformBinaryPackage(name) {
  return PLATFORM_BINARY_PATTERN.test(name)
}

function scan(startDir, { productionOnly }) {
  const args = [
    '--json',
    '--excludePrivatePackages',
    '--limitAttributes',
    'licenses,repository,publisher,licenseFile',
    '--start',
    startDir,
  ]
  if (productionOnly) args.unshift('--production')

  const raw = execFileSync(checkerBin, args, { encoding: 'utf8', maxBuffer: 1024 * 1024 * 32 })

  const data = JSON.parse(raw)

  return Object.entries(data)
    .map(([nameAtVersion, info]) => {
      const at = nameAtVersion.lastIndexOf('@')
      return {
        name: nameAtVersion.slice(0, at),
        version: nameAtVersion.slice(at + 1),
        license: Array.isArray(info.licenses) ? info.licenses.join(', ') : (info.licenses ?? 'UNKNOWN'),
        repository: info.repository ?? null,
        publisher: info.publisher ?? null,
        licenseFile: info.licenseFile ?? null,
      }
    })
    .filter((entry) => !isPlatformBinaryPackage(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name))
}

const output = {
  generatedAt: new Date().toISOString(),
  // Nuxt's build bundles most of what it needs (vue, element-plus, unocss, ...)
  // from devDependencies into the shipped output (frontend/Dockerfile installs
  // without --production), so those genuinely ship to every visitor's browser
  // and must be included - unlike the backend, which really does run
  // `bun install --production` and only ships its production dependency tree.
  frontend: scan(join(repoRoot, 'frontend'), { productionOnly: false }),
  backend: scan(join(repoRoot, 'backend'), { productionOnly: true }),
}

// MIT, BSD, ISC and Apache-2.0 want their texts shipped with the minified bundle.
// A README is what the checker falls back to and is not a license text.
const notices = [...output.frontend, ...output.backend].map(({ name, version, license, licenseFile }) => {
  const text = licenseFile && !/readme/i.test(licenseFile) ? readFileSync(licenseFile, 'utf8').trim() : ''
  return `${name}@${version} (${license})\n\n${text}`.trim()
})
writeFileSync(join(frontendDir, 'public', 'third-party-notices.txt'), [...new Set(notices)].join('\n\n----\n\n') + '\n')
for (const entry of [...output.frontend, ...output.backend]) delete entry.licenseFile

const outFile = join(frontendDir, 'public', 'licenses.json')
writeFileSync(outFile, JSON.stringify(output, null, 2) + '\n')

console.log(
  `Wrote ${output.frontend.length} frontend + ${output.backend.length} backend license entries to ${outFile}`
)
