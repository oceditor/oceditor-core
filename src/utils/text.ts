export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function normalizeTitle(input: string): string {
  return input.trim().replace(/\s+/g, ' ').toLowerCase()
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/

/** 字数统计：CJK 按字符计，其它语言按词计。 */
export function countWords(text: string): number {
  if (!text) return 0
  let count = 0
  const rest = text.replace(/[\u3400-\u9fff\uf900-\ufaff]/g, () => {
    count += 1
    return ' '
  })
  const words = rest.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w))
  return count + words.length
}

export function truncate(input: string, max = 80): string {
  const text = input.replace(/\s+/g, ' ').trim()
  if (text.length <= max) return text
  return `${text.slice(0, max)}…`
}

export function unique<T>(items: T[]): T[] {
  return Array.from(new Set(items))
}

export function uniqueBy<T, K>(items: T[], key: (item: T) => K): T[] {
  const seen = new Set<K>()
  const out: T[] = []
  for (const item of items) {
    const k = key(item)
    if (seen.has(k)) continue
    seen.add(k)
    out.push(item)
  }
  return out
}

export function isCjkText(input: string): boolean {
  return CJK.test(input)
}
