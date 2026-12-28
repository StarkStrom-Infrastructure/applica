// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { Glob } from 'bun'
import { parse } from 'vue/compiler-sfc'

/**
 * Static accessibility rules over the templates: what a keyboard or screen
 * reader user needs and a screenshot doesn't show.
 */

const APP = join(import.meta.dir, '..', 'app')

type Element = { file: string; line: number; tag: string; attrs: Map<string, string>; children: unknown[] }

function elements(file: string): Element[] {
  const { descriptor } = parse(readFileSync(file, 'utf8'))
  const found: Element[] = []
  const walk = (node: any): void => {
    if (node.type === 1) {
      const attrs = new Map<string, string>()
      for (const p of node.props) {
        // 6: plain attribute, 7: directive (:x is "x", @x is "@x")
        if (p.type === 6) attrs.set(p.name, p.value?.content ?? '')
        else if (p.name === 'bind' && p.arg) attrs.set(p.arg.content, p.exp?.content ?? '')
        else if (p.name === 'on' && p.arg) attrs.set(`@${p.arg.content}`, p.exp?.content ?? '')
      }
      found.push({ file: relative(APP, file), line: node.loc.start.line, tag: node.tag, attrs, children: node.children })
    }
    for (const child of node.children ?? []) walk(child)
  }
  if (descriptor.template?.ast) walk(descriptor.template.ast)
  return found
}

const all = [...new Glob('**/*.vue').scanSync({ cwd: APP, absolute: true })].flatMap(elements)
const at = (e: Element): string => `${e.file}:${e.line} <${e.tag}>`

test('the page declares the language it is rendered in', () => {
  expect(readFileSync(join(APP, 'app.vue'), 'utf8')).toContain('htmlAttrs: { lang: locale }')
})

describe('keyboard', () => {
  test('only controls react to clicks', () => {
    const plain = ['div', 'span', 'li', 'tr', 'td', 'p', 'i', 'img']
    expect(all.filter((e) => plain.includes(e.tag) && e.attrs.has('@click')).map(at)).toEqual([])
  })

  test('a clickable table row has a button that does the same', () => {
    for (const table of all.filter((e) => e.attrs.has('@row-click'))) {
      const handler = table.attrs.get('@row-click')
      const buttons = all.filter((e) => e.file === table.file && e.tag === 'el-button')
      expect(buttons.some((b) => b.attrs.get('@click')?.startsWith(`${handler}(`))).toBe(true)
    }
  })
})

describe('focus and names in the header', () => {
  test('no control removes its focus outline', () => {
    expect(all.filter((e) => /(^|\s)outline-none(\s|$)/.test(e.attrs.get('class') ?? '')).map(at)).toEqual([])
  })

  test('an avatar used as a menu button has a name', () => {
    expect(all.filter((e) => e.tag === 'el-avatar' && !e.attrs.has('aria-label')).map(at)).toEqual([])
  })
})

describe('accessible names', () => {
  test('a button without text has a label', () => {
    const silent = all.filter(
      (e) => (e.tag === 'el-button' || e.tag === 'button') && e.children.length === 0 && !e.attrs.has('aria-label') && !e.attrs.has('title'),
    )
    expect(silent.map(at)).toEqual([])
  })

  const inside = (node: any): any[] => (node.children ?? []).filter((c: any) => c.type === 1).flatMap((c: any) => [c, ...inside(c)])
  const named = (props: any[]): boolean =>
    props.some((p) => ['id', 'aria-label'].includes(p.type === 6 ? p.name : p.arg?.content) || (p.type === 7 && p.name === 'bind' && !p.arg))

  test('a control under a <label> without `for` has a name of its own', () => {
    const unnamed: string[] = []
    for (const box of all) {
      const children = box.children as any[]
      // a <label> that neither points to nor contains a control is only a caption
      const loose = children.some((c) => c.type === 1 && c.tag === 'label' && !c.props.some((p: any) => p.name === 'for') && !inside(c).length)
      if (!loose) continue
      for (const c of inside({ children })) {
        if (/^el-(input|input-number|select|date-picker|autocomplete)$/.test(c.tag) && !named(c.props)) unnamed.push(`${box.file}:${c.loc.start.line}`)
      }
    }
    expect(unnamed).toEqual([])
  })

  test('a select outside a form item has a name, not only a placeholder', () => {
    const inFormItem = new Set(all.filter((e) => e.tag === 'el-form-item').flatMap((e) => inside(e).map((c) => `${e.file}:${c.loc.start.line}`)))
    const unnamed = all.filter(
      // forms name these through fieldAttrs()
      (e) => e.tag === 'el-select' && !e.attrs.has('aria-label') && !e.file.endsWith('MemberFormDialog.vue') && !inFormItem.has(`${e.file}:${e.line}`),
    )
    // FormField wraps its control in the <label>
    const inField = new Set(all.filter((e) => e.tag === 'FormField').flatMap((e) => inside(e).map((c) => `${e.file}:${c.loc.start.line}`)))
    expect(unnamed.filter((e) => !inField.has(`${e.file}:${e.line}`)).map(at)).toEqual([])
  })
})

describe('the application form', () => {
  test('a group of checkboxes is not wrapped in one <label>', () => {
    for (const field of all.filter((e) => e.tag === 'FormField')) {
      const group = (field.children as any[]).some((c) => c.type === 1 && c.tag === 'el-checkbox-group')
      // a label around the group toggles its first box on any click on the caption
      if (group) expect(field.attrs.get('wrap')).toBe('false')
    }
  })

  test('field errors are announced', () => {
    expect(all.filter((e) => e.file.endsWith('FormField.vue') && e.attrs.get('role') === 'alert')).toHaveLength(1)
  })
})

test('the navigation is reachable where the header bar is hidden', () => {
  const header = all.filter((e) => e.file.endsWith('AppHeader.vue'))
  const items = header.filter((e) => e.tag === 'el-dropdown-item' && e.attrs.get('command') === 'item.path')
  expect(items).toHaveLength(1)
})
