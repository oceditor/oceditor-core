import type {
  ChartDimension,
  Settings,
  WorkArticleKind,
  WorkKind,
  WorkTargetKind,
  WorkView
} from '../schema'

export const DEFAULT_CATEGORIES = [
  { id: 'cat_geo', name: '地理', color: 'teal', order: 0 },
  { id: 'cat_faction', name: '势力', color: 'rose', order: 1 },
  { id: 'cat_race', name: '种族', color: 'amber', order: 2 },
  { id: 'cat_magic', name: '魔法体系', color: 'violet', order: 3 },
  { id: 'cat_item', name: '物品', color: 'orange', order: 4 },
  { id: 'cat_lang', name: '语言', color: 'sky', order: 5 },
  { id: 'cat_history', name: '历史', color: 'stone', order: 6 },
  { id: 'cat_other', name: '其他', color: 'slate', order: 7 }
]

export const DEFAULT_RELATION_TYPES = [
  { id: 'rtp_family', name: '亲属', color: 'rose', directed: false, inverseName: '亲属' },
  { id: 'rtp_friend', name: '挚友', color: 'sky', directed: false, inverseName: '挚友' },
  { id: 'rtp_enemy', name: '敌对', color: 'red', directed: false, inverseName: '敌对' },
  { id: 'rtp_ally', name: '同盟', color: 'teal', directed: false, inverseName: '同盟' },
  { id: 'rtp_mentor', name: '师徒', color: 'amber', directed: true, inverseName: '徒弟' },
  { id: 'rtp_lover', name: '恋人', color: 'pink', directed: false, inverseName: '恋人' },
  { id: 'rtp_superior', name: '上下级', color: 'violet', directed: true, inverseName: '下属' },
  { id: 'rtp_other', name: '其他', color: 'slate', directed: false, inverseName: '其他' }
]

export const DEFAULT_ERAS = [{ id: 'era_primary', name: '主纪元', startYear: 0, color: 'stone' }]

export const DEFAULT_FIELD_DEFS = [
  {
    id: 'fld_realname',
    scope: 'character' as const,
    group: '基础',
    label: '本名',
    type: 'text' as const,
    order: 0
  },
  {
    id: 'fld_gender',
    scope: 'character' as const,
    group: '基础',
    label: '性别',
    type: 'text' as const,
    order: 1
  },
  {
    id: 'fld_age',
    scope: 'character' as const,
    group: '基础',
    label: '年龄',
    type: 'text' as const,
    order: 2
  },
  {
    id: 'fld_birthday',
    scope: 'character' as const,
    group: '基础',
    label: '生日',
    type: 'text' as const,
    order: 3
  },
  {
    id: 'fld_height',
    scope: 'character' as const,
    group: '基础',
    label: '身高',
    type: 'text' as const,
    order: 4
  },
  {
    id: 'fld_species',
    scope: 'character' as const,
    group: '基础',
    label: '种族',
    type: 'text' as const,
    order: 5
  },
  {
    id: 'fld_occupation',
    scope: 'character' as const,
    group: '基础',
    label: '职业',
    type: 'text' as const,
    order: 6
  },
  {
    id: 'fld_affiliation',
    scope: 'character' as const,
    group: '基础',
    label: '所属',
    type: 'text' as const,
    order: 7
  },
  {
    id: 'fld_appearance',
    scope: 'character' as const,
    group: '形象',
    label: '外貌',
    type: 'longtext' as const,
    order: 8
  },
  {
    id: 'fld_personality',
    scope: 'character' as const,
    group: '形象',
    label: '性格',
    type: 'longtext' as const,
    order: 9
  },
  {
    id: 'fld_entry_scale',
    scope: 'worldEntry' as const,
    group: '扩展',
    label: '规模 / 体量',
    type: 'text' as const,
    order: 0
  },
  {
    id: 'fld_entry_origin',
    scope: 'worldEntry' as const,
    group: '扩展',
    label: '起源',
    type: 'text' as const,
    order: 1
  }
]

export const DEFAULT_SETTINGS: Settings = {
  locale: 'zh-CN',
  theme: 'system',
  fieldDefs: DEFAULT_FIELD_DEFS,
  categories: DEFAULT_CATEGORIES,
  relationTypes: DEFAULT_RELATION_TYPES,
  eras: DEFAULT_ERAS
}

export interface WorkKindDef {
  kind: WorkKind
  label: string
  articleKind: WorkArticleKind
  allowedTargetKinds: WorkTargetKind[]
  color: string
  icon: string
}

export const WORK_KIND_DEFS: Record<WorkKind, WorkKindDef> = {
  novel: {
    kind: 'novel',
    label: '小说',
    articleKind: 'document',
    allowedTargetKinds: ['document', 'chart'],
    color: 'indigo',
    icon: 'book'
  },
  worldbook: {
    kind: 'worldbook',
    label: '世界观文档库',
    articleKind: 'worldEntry',
    allowedTargetKinds: ['worldEntry', 'document', 'currency', 'chart'],
    color: 'teal',
    icon: 'globe'
  },
  setting: {
    kind: 'setting',
    label: '设定集',
    articleKind: 'document',
    allowedTargetKinds: ['document', 'chart'],
    color: 'amber',
    icon: 'settings'
  },
  characterbook: {
    kind: 'characterbook',
    label: '角色志',
    articleKind: 'document',
    allowedTargetKinds: ['document', 'chart'],
    color: 'rose',
    icon: 'user'
  },
  chronicle: {
    kind: 'chronicle',
    label: '年表',
    articleKind: 'document',
    allowedTargetKinds: ['document', 'chart'],
    color: 'violet',
    icon: 'clock'
  },
  custom: {
    kind: 'custom',
    label: '自由作品',
    articleKind: 'document',
    allowedTargetKinds: ['document', 'chart'],
    color: 'slate',
    icon: 'layers'
  }
}

export const WORK_KINDS: WorkKind[] = [
  'novel',
  'worldbook',
  'setting',
  'characterbook',
  'chronicle',
  'custom'
]

export function builtinTreeView(): WorkView {
  return {
    id: 'vw_tree',
    name: '目录树',
    mode: 'tree',
    groupBy: 'none',
    sort: 'manual',
    builtin: true
  }
}

export function builtinRecentView(): WorkView {
  return {
    id: 'vw_recent',
    name: '最近编辑',
    mode: 'list',
    groupBy: 'none',
    sort: 'updatedAt',
    builtin: true
  }
}

export function defaultViewsForKind(kind: WorkKind): WorkView[] {
  if (kind === 'worldbook') {
    return [
      builtinTreeView(),
      {
        id: 'vw_category',
        name: '按分类',
        mode: 'list',
        groupBy: 'category',
        sort: 'title',
        builtin: true
      },
      {
        id: 'vw_currency',
        name: '货币',
        mode: 'list',
        groupBy: 'none',
        sort: 'title',
        filter: { targetKinds: ['currency'] },
        builtin: true
      },
      builtinRecentView()
    ]
  }
  return [builtinTreeView(), builtinRecentView()]
}

const CHART_DIMENSION_COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ec4899']

export function defaultChartDimensions(count = 5): ChartDimension[] {
  const safeCount = Math.max(3, Math.min(64, Math.floor(count)))
  return Array.from({ length: safeCount }, (_, index) => {
    const id = `dim_${index + 1}`
    return {
      id,
      label: `维度 ${index + 1}`,
      max: 10,
      color: CHART_DIMENSION_COLORS[index % CHART_DIMENSION_COLORS.length],
      order: index
    }
  })
}
