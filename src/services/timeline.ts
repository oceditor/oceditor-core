import type { EntityRef, Project, TimelineEvent } from '../schema'
import { isDeleted } from './mutation'

export const UNDATED_YEAR = 0

export interface EraGroup {
  eraId: string | null
  eraName: string
  color: string
  events: TimelineEvent[]
}

function eraOrder(project: Project, eraId?: string): number {
  if (!eraId) return -1
  const index = project.settings.eras.findIndex((era) => era.id === eraId)
  return index < 0 ? 999 : index
}

export function compareEvents(project: Project, a: TimelineEvent, b: TimelineEvent): number {
  const eraDiff = eraOrder(project, a.date.eraId) - eraOrder(project, b.date.eraId)
  if (eraDiff !== 0) return eraDiff
  if (a.date.year !== b.date.year) return a.date.year - b.date.year
  const monthDiff = (a.date.month ?? 1) - (b.date.month ?? 1)
  if (monthDiff !== 0) return monthDiff
  const dayDiff = (a.date.day ?? 1) - (b.date.day ?? 1)
  if (dayDiff !== 0) return dayDiff
  return a.createdAt.localeCompare(b.createdAt)
}

export function sortEvents(project: Project, events: TimelineEvent[]): TimelineEvent[] {
  return [...events].sort((a, b) => compareEvents(project, a, b))
}

export function getTimeline(project: Project): {
  dated: TimelineEvent[]
  undated: TimelineEvent[]
  groups: EraGroup[]
} {
  const all = project.entities.events.filter((event) => !isDeleted(event))
  const dated = sortEvents(
    project,
    all.filter((event) => event.date.year !== UNDATED_YEAR)
  )
  const undated = [...all]
    .filter((event) => event.date.year === UNDATED_YEAR)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))

  const groups: EraGroup[] = []
  for (const event of dated) {
    const eraId = event.date.eraId ?? null
    const era = project.settings.eras.find((item) => item.id === eraId)
    let group = groups.find((g) => g.eraId === eraId)
    if (!group) {
      group = {
        eraId,
        eraName: era?.name ?? '未指定纪元',
        color: era?.color ?? 'stone',
        events: []
      }
      groups.push(group)
    }
    group.events.push(event)
  }
  return { dated, undated, groups }
}

export function eventsForEntity(project: Project, ref: EntityRef): TimelineEvent[] {
  return sortEvents(
    project,
    project.entities.events.filter(
      (event) =>
        !isDeleted(event) &&
        event.entityRefs.some((item) => item.kind === ref.kind && item.id === ref.id)
    )
  )
}

export function formatEventDate(project: Project, event: TimelineEvent): string {
  if (event.date.display) return event.date.display
  const era = project.settings.eras.find((item) => item.id === event.date.eraId)
  const year = event.date.year < 0 ? `前 ${Math.abs(event.date.year)} 年` : `${event.date.year} 年`
  const parts = [era?.name, year]
  if (event.date.precision !== 'year' && event.date.month) parts.push(`${event.date.month} 月`)
  if (event.date.precision === 'day' && event.date.day) parts.push(`${event.date.day} 日`)
  return parts.filter(Boolean).join(' ')
}
