import type { Project } from '../schema'

/** 空实体集合工厂：供搜索/测试构造最小工程使用。 */
export function emptyEntities(): Project['entities'] {
  return {
    characters: [],
    worldEntries: [],
    relations: [],
    events: [],
    maps: [],
    documents: [],
    works: [],
    workNodes: [],
    currencies: [],
    chartTemplates: [],
    charts: []
  }
}

export const PROJECT_EMPTY_ENTITIES = emptyEntities
