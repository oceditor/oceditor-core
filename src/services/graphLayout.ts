import type { GraphEdge, GraphNode } from './graph'

export type GraphLayoutMode = 'circle' | 'force' | 'radial'

export interface Point {
  x: number
  y: number
}

export type GraphPositions = Record<string, Point>

function circlePositions(nodes: GraphNode[], radius: number): GraphPositions {
  const positions: GraphPositions = {}
  const count = Math.max(1, nodes.length)
  nodes.forEach((node, index) => {
    const angle = (index / count) * Math.PI * 2 - Math.PI / 2
    positions[node.id] = { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius }
  })
  return positions
}

/** 环形布局：按连接数降序均匀分布，便于快速浏览全貌。 */
export function circleLayout(nodes: GraphNode[], radius = 320): GraphPositions {
  const ordered = [...nodes].sort((a, b) => b.degree - a.degree || a.name.localeCompare(b.name))
  return circlePositions(ordered, radius)
}

/** 径向布局：以度数最高的节点为中心，按 BFS 层级向外扩散。 */
export function radialLayout(nodes: GraphNode[], edges: GraphEdge[]): GraphPositions {
  if (nodes.length === 0) return {}
  const adjacency = new Map<string, string[]>()
  for (const node of nodes) adjacency.set(node.id, [])
  for (const edge of edges) {
    adjacency.get(edge.from)?.push(edge.to)
    adjacency.get(edge.to)?.push(edge.from)
  }
  const ordered = [...nodes].sort((a, b) => b.degree - a.degree || a.name.localeCompare(b.name))
  const positions: GraphPositions = {}
  const visited = new Set<string>()
  let component = 0

  for (const root of ordered) {
    if (visited.has(root.id)) continue
    const shift = component * 900
    const layers = new Map<number, string[]>()
    const queue: Array<{ id: string; depth: number }> = [{ id: root.id, depth: 0 }]
    visited.add(root.id)
    while (queue.length > 0) {
      const current = queue.shift()!
      const layer = layers.get(current.depth) ?? []
      layer.push(current.id)
      layers.set(current.depth, layer)
      for (const next of adjacency.get(current.id) ?? []) {
        if (visited.has(next)) continue
        visited.add(next)
        queue.push({ id: next, depth: current.depth + 1 })
      }
    }
    for (const [depth, ids] of layers) {
      const radius = depth * 220
      ids.forEach((id, index) => {
        if (depth === 0) {
          positions[id] = { x: shift, y: 0 }
          return
        }
        const angle = (index / Math.max(1, ids.length)) * Math.PI * 2 + depth * 0.4
        positions[id] = { x: shift + Math.cos(angle) * radius, y: Math.sin(angle) * radius }
      })
    }
    component += 1
  }
  return positions
}

/** 力导向布局：固定迭代次数，结果确定，适合中等规模图谱。 */
export function forceLayout(
  nodes: GraphNode[],
  edges: GraphEdge[],
  iterations = 220
): GraphPositions {
  if (nodes.length === 0) return {}
  const count = nodes.length
  const area = count * 900
  const k = Math.sqrt(area / count)
  const positions: Record<string, Point> = {}
  const velocity: Record<string, Point> = {}
  nodes.forEach((node, index) => {
    const angle = (index / count) * Math.PI * 2
    const radius = 200 + (index % 5) * 30
    positions[node.id] = { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius }
    velocity[node.id] = { x: 0, y: 0 }
  })

  const indexOf = new Map(nodes.map((node, index) => [node.id, index]))

  for (let step = 0; step < iterations; step += 1) {
    const temperature = Math.max(0.1, 1 - step / iterations)
    for (let i = 0; i < count; i += 1) {
      const a = nodes[i]!
      const pa = positions[a.id]!
      for (let j = i + 1; j < count; j += 1) {
        const b = nodes[j]!
        const pb = positions[b.id]!
        let dx = pa.x - pb.x
        let dy = pa.y - pb.y
        let distance = Math.hypot(dx, dy)
        if (distance < 1) {
          dx = (i % 7) - (j % 5) + 0.5
          dy = (j % 7) - (i % 5) + 0.5
          distance = Math.hypot(dx, dy) || 1
        }
        const force = (k * k) / distance
        const fx = (dx / distance) * force
        const fy = (dy / distance) * force
        velocity[a.id]!.x += fx
        velocity[a.id]!.y += fy
        velocity[b.id]!.x -= fx
        velocity[b.id]!.y -= fy
      }
    }

    for (const edge of edges) {
      if (!indexOf.has(edge.from) || !indexOf.has(edge.to)) continue
      const pa = positions[edge.from]!
      const pb = positions[edge.to]!
      let dx = pa.x - pb.x
      let dy = pa.y - pb.y
      const distance = Math.hypot(dx, dy) || 1
      const force = (distance * distance) / k
      const fx = (dx / distance) * force * 0.02
      const fy = (dy / distance) * force * 0.02
      velocity[edge.from]!.x -= fx
      velocity[edge.from]!.y -= fy
      velocity[edge.to]!.x += fx
      velocity[edge.to]!.y += fy
    }

    for (const node of nodes) {
      const v = velocity[node.id]!
      const p = positions[node.id]!
      const length = Math.hypot(v.x, v.y) || 1
      const limit = Math.min(length, 40 * temperature)
      p.x += (v.x / length) * limit
      p.y += (v.y / length) * limit
      v.x = 0
      v.y = 0
    }
  }

  return positions
}

export function computeLayout(
  nodes: GraphNode[],
  edges: GraphEdge[],
  mode: GraphLayoutMode
): GraphPositions {
  if (mode === 'force') return forceLayout(nodes, edges)
  if (mode === 'radial') return radialLayout(nodes, edges)
  return circleLayout(nodes)
}
