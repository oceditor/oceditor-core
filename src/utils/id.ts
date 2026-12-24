const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const TIME_LEN = 10
const RANDOM_LEN = 16

function encodeTime(timestamp: number): string {
  let rest = timestamp
  let out = ''
  for (let i = 0; i < TIME_LEN; i += 1) {
    const mod = rest % 32
    out = ENCODING.charAt(mod) + out
    rest = (rest - mod) / 32
  }
  return out
}

function encodeRandom(): string {
  const bytes = new Uint8Array(RANDOM_LEN)
  globalThis.crypto.getRandomValues(bytes)
  let out = ''
  for (let i = 0; i < RANDOM_LEN; i += 1) {
    out += ENCODING.charAt((bytes[i] ?? 0) % 32)
  }
  return out
}

/** 生成 ULID（时间有序 + 随机后缀），用于实体 ID 的可排序可读性。 */
export function ulid(now: number = Date.now()): string {
  return encodeTime(now) + encodeRandom()
}

export type IdPrefix =
  | 'prj'
  | 'chr'
  | 'wld'
  | 'rel'
  | 'evt'
  | 'map'
  | 'doc'
  | 'ast'
  | 'snap'
  | 'cmt'
  | 'brc'
  | 'era'
  | 'fld'
  | 'cat'
  | 'rtp'
  | 'mkr'
  | 'wrk'
  | 'nod'
  | 'vw'
  | 'cur'
  | 'ctp'
  | 'cht'

export function newId(prefix: IdPrefix): string {
  return `${prefix}_${ulid()}`
}

export function nowIso(): string {
  return new Date().toISOString()
}
