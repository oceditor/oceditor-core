import type { EntityKind, EntityRef, Project } from '../schema'

export function defaultCategoryId(project: Project): string {
  return project.settings.categories[0]?.id ?? 'cat_other'
}

export function defaultRelationTypeId(project: Project): string {
  return project.settings.relationTypes[0]?.id ?? 'rtp_other'
}

export function defaultEraId(project: Project): string | undefined {
  return project.settings.eras[0]?.id
}

export function findEntityTitle(project: Project, ref: EntityRef): string | undefined {
  switch (ref.kind) {
    case 'character':
      return project.entities.characters.find((c) => c.id === ref.id)?.name
    case 'worldEntry':
      return project.entities.worldEntries.find((e) => e.id === ref.id)?.title
    case 'document':
      return project.entities.documents.find((d) => d.id === ref.id)?.title
    case 'event':
      return project.entities.events.find((e) => e.id === ref.id)?.title
    case 'map':
      return project.entities.maps.find((m) => m.id === ref.id)?.name
    default:
      return undefined
  }
}

export function entityExists(project: Project, kind: EntityKind, id: string): boolean {
  switch (kind) {
    case 'character':
      return project.entities.characters.some((c) => c.id === id)
    case 'worldEntry':
      return project.entities.worldEntries.some((e) => e.id === id)
    case 'relation':
      return project.entities.relations.some((r) => r.id === id)
    case 'event':
      return project.entities.events.some((e) => e.id === id)
    case 'map':
      return project.entities.maps.some((m) => m.id === id)
    case 'document':
      return project.entities.documents.some((d) => d.id === id)
    default:
      return false
  }
}
