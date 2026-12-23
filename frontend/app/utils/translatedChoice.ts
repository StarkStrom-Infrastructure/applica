type Choice = { key: string; value: string }

/**
 * A select whose values are translated labels: the same entry in the new
 * language, or the value as it was when it is none of them.
 */
export function translateChoice(value: string, before: readonly Choice[], after: readonly Choice[]): string {
  const key = before.find((c) => c.value === value)?.key
  return after.find((c) => c.key === key)?.value ?? value
}
