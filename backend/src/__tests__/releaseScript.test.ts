// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, afterAll } from 'bun:test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** scripts/release-local.sh publishes images: run it against stand-ins for docker and gh */

const root = mkdtempSync(join(tmpdir(), 'release-test-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const run = (cmd: string[], cwd: string, env: Record<string, string> = {}): { code: number; stderr: string } => {
  const proc = Bun.spawnSync(cmd, { cwd, env: { ...process.env, ...env } })
  return { code: proc.exitCode ?? 1, stderr: proc.stderr.toString() }
}
const git = (cwd: string, ...args: string[]): void => {
  const res = run(['git', '-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], cwd)
  if (res.code !== 0) throw new Error(res.stderr)
}

const bin = join(root, 'bin')
mkdirSync(bin)
const stub = (name: string, body: string): void => {
  writeFileSync(join(bin, name), `#!/usr/bin/env bash\necho "${name} $*" >> "$CALLS"\n${body}\n`)
  chmodSync(join(bin, name), 0o755)
}
stub('docker', `[[ "$1" != login ]] || cat >/dev/null
if [[ -n "$FAIL_IMAGE" && "$*" == "buildx build"*"/$FAIL_IMAGE/Dockerfile"* ]]; then exit 1; fi`)
stub('gh', 'echo someone')

const origin = join(root, 'origin.git')
const repo = join(root, 'repo')
run(['git', 'init', '-q', '--bare', '-b', 'master', origin], root)
run(['git', 'clone', '-q', origin, repo], root)
for (const dir of ['scripts', 'backend', 'frontend']) mkdirSync(join(repo, dir))
copyFileSync(join(import.meta.dir, '..', '..', '..', 'scripts', 'release-local.sh'), join(repo, 'scripts', 'release-local.sh'))
for (const dir of ['backend', 'frontend']) writeFileSync(join(repo, dir, 'Dockerfile'), 'FROM oven/bun:1@sha256:0000 AS build\n')
// the script copies both into the build contexts
for (const file of ['LICENSE', 'NOTICE']) writeFileSync(join(repo, file), `${file}\n`)
mkdirSync(join(repo, 'frontend', 'public'))
writeFileSync(join(repo, 'frontend', 'public', '.gitkeep'), '')
git(repo, 'add', '.')
git(repo, 'commit', '-qm', 'init')
git(repo, 'push', '-q', 'origin', 'HEAD:master')
git(repo, 'tag', 'v1.10.0')
git(repo, 'push', '-q', 'origin', 'v1.10.0')

function release(version: string, failImage = ''): { code: number; stderr: string; calls: string[] } {
  const calls = join(root, 'calls')
  writeFileSync(calls, '')
  const { code, stderr } = run(['bash', 'scripts/release-local.sh', 'push', version], repo, {
    PATH: `${bin}:${process.env['PATH']}`,
    CALLS: calls,
    FAIL_IMAGE: failImage,
    OWNER: 'Someone',
    REPO_NAME: 'repo',
  })
  return { code, stderr, calls: readFileSync(calls, 'utf8').split('\n') }
}
const publishes = (calls: string[]): string[] => calls.filter((c) => c.startsWith('docker push') || c.includes(' --push'))

describe('release-local.sh push', () => {
  test('publishes every tag of both images', () => {
    const { code, stderr, calls } = release('1.11.0')
    expect({ code, stderr }).toMatchObject({ code: 0 })
    for (const image of ['backend', 'frontend']) {
      for (const tag of ['1.11.0', '1.11', '1', 'latest']) {
        expect(calls).toContain(`docker push ghcr.io/someone/repo-${image}:${tag}`)
      }
    }
  })

  test('publishes nothing when the second image does not build', () => {
    const { code, calls } = release('1.11.0', 'frontend')
    expect(code).not.toBe(0)
    expect(publishes(calls)).toEqual([])
  })

  test('refuses a version older than a released one', () => {
    const { code, calls } = release('1.9.9')
    expect(code).not.toBe(0)
    expect(publishes(calls)).toEqual([])
  })
})
