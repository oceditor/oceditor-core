import { describe, expect, it } from 'vitest'
import {
  createCharacter,
  createProject,
  createRelation,
  createTimelineEvent
} from '../src/model/factories'
import { applyCommit } from '../src/services/mutation'
import { buildGraph, neighborhood } from '../src/services/graph'
import { getTimeline, compareEvents } from '../src/services/timeline'
import { projectStats } from '../src/services/stats'

function graphProject() {
  const project = createProject({ name: '图谱测试' })
  const a = createCharacter({ name: '甲' })
  const b = createCharacter({ name: '乙' })
  const c = createCharacter({ name: '丙' })
  const ab = createRelation({ fromId: a.id, toId: b.id, typeId: 'rtp_friend', directed: false })
  const bc = createRelation({ fromId: b.id, toId: c.id, typeId: 'rtp_enemy', directed: false })
  const e1 = createTimelineEvent({ eraId: 'era_primary', title: '早年' })
  const e2 = createTimelineEvent({ eraId: 'era_primary', title: '晚年' })
  return {
    project: applyCommit(project, {
      baseRevision: project.revision,
      puts: [
        { kind: 'character', entity: a },
        { kind: 'character', entity: b },
        { kind: 'character', entity: c },
        { kind: 'relation', entity: ab },
        { kind: 'relation', entity: bc },
        { kind: 'event', entity: { ...e1, date: { eraId: 'era_primary', year: 10, precision: 'year' } } },
        { kind: 'event', entity: { ...e2, date: { eraId: 'era_primary', year: 2, precision: 'year' } } }
      ],
      deletes: []
    }),
    a,
    b,
    c
  }
}

describe('图谱 / 时间线 / 统计', () => {
  it('构图、度数、邻域', () => {
    const { project, a, b } = graphProject()
    const graph = buildGraph(project)
    expect(graph.nodes).toHaveLength(3)
    expect(graph.edges).toHaveLength(2)
    expect(graph.nodes.find((n) => n.id === b.id)?.degree).toBe(2)
    const local = neighborhood(graph, a.id, 1)
    expect(local.nodes.map((n) => n.id).sort()).toEqual([a.id, b.id].sort())
  })

  it('时间线按纪年与年份排序，未定日期归入待定区', () => {
    const { project } = graphProject()
    const e3 = createTimelineEvent({ title: '未定之事' })
    const withEvent = applyCommit(project, {
      baseRevision: project.revision,
      puts: [{ kind: 'event', entity: e3 }],
      deletes: []
    })
    const timeline = getTimeline(withEvent)
    expect(timeline.groups[0]?.events[0]?.title).toBe('晚年')
    expect(timeline.undated.some((e) => e.id === e3.id)).toBe(true)
    expect(compareEvents(withEvent, timeline.dated[0]!, timeline.dated[1]!)).toBeLessThan(0)
  })

  it('统计覆盖实体与字数', () => {
    const { project } = graphProject()
    const stats = projectStats(project)
    expect(stats.characters).toBe(3)
    expect(stats.relations).toBe(2)
    expect(stats.events).toBe(2)
  })
})
