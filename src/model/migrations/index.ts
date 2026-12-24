import type { Project } from '../../schema'
import { migrateProjectContent } from '../../services/contentMigration'

export const SUPPORTED_FORMAT_VERSION = 1

export function migrateProject(raw: unknown): Project {
  if (!raw || typeof raw !== 'object') {
    throw new Error('工程数据不是合法对象')
  }
  const input = raw as Record<string, unknown>
  const version = typeof input.formatVersion === 'number' ? input.formatVersion : 1
  if (version > SUPPORTED_FORMAT_VERSION) {
    throw new Error(`工程格式版本 ${version} 高于当前支持版本 ${SUPPORTED_FORMAT_VERSION}`)
  }
  return migrateProjectContent(input as unknown as Project)
}
