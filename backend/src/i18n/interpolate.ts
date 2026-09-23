/**
 * Replace {token} placeholders in a locale string with the given values.
 * Unknown tokens are left untouched rather than replaced with 'undefined'.
 */
export function interpolate(template: string, params: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key) => params[key] ?? match)
}
