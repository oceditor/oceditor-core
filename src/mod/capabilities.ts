import {
  API_IDS,
  CAPABILITY_BITS,
  CAPABILITY_DOMAINS,
  DENIED_APIS,
  MOD_ABI_LIMITS,
  MOD_EVENT_KINDS,
  THEME_TOKENS
} from '../protocol/v2/generated/modAbi'
import type { CapabilityName } from './manifest'

export {
  API_IDS,
  CAPABILITY_BITS,
  CAPABILITY_DOMAINS,
  DENIED_APIS,
  MOD_ABI_LIMITS,
  MOD_EVENT_KINDS,
  THEME_TOKENS
}

/** apiId 的高 8 位是能力域；域 = 能力位下标 + 1。 */
export function domainOf(apiId: number): number {
  return apiId >>> 8
}

export function capabilityBitOf(apiId: number): number {
  const domain = domainOf(apiId)
  if (domain <= 0) return 0
  return 1 << (domain - 1)
}

export function capabilityNameOf(apiId: number): CapabilityName | null {
  const domain = domainOf(apiId)
  const entry = Object.entries(CAPABILITY_DOMAINS).find(([, value]) => value === domain)
  return (entry?.[0] as CapabilityName | undefined) ?? null
}

/** 默认拒绝：未在 IDL 登记、或能力未授予，一律 false。 */
export function isApiAllowed(granted: readonly CapabilityName[], apiId: number): boolean {
  const name = capabilityNameOf(apiId)
  if (!name) return false
  return granted.includes(name)
}

export function resolveApiId(name: keyof typeof API_IDS | string): number | null {
  if (!Object.prototype.hasOwnProperty.call(API_IDS, name)) return null
  return API_IDS[name] ?? null
}

export function missingCapabilities(
  granted: readonly CapabilityName[],
  required: readonly CapabilityName[]
): CapabilityName[] {
  return required.filter((name) => !granted.includes(name))
}

export function capBitsOf(granted: readonly CapabilityName[]): number {
  return granted.reduce((bits, name) => bits | CAPABILITY_BITS[name], 0)
}

/** 负白名单只用于展示与审计；这些名字永远不会解析出 apiId。 */
export function isDeniedApi(name: string): boolean {
  return (DENIED_APIS as readonly string[]).includes(name)
}
