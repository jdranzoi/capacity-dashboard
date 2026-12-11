import type { PtoExclusionReason } from '@/lib/domain/pto-exclusions'

export const CAPACITY_YEAR_KPI_KEYS = [
  'netCapacityHours',
  'headcount',
  'projectCount',
  'loggedHours',
  'commercialLoggedHours',
  'nonCommercialLoggedHours',
  'utilizationPct',
  'commercialUtilizationPct',
  'ptoHours',
] as const

export type CapacityYearKpiKey = (typeof CAPACITY_YEAR_KPI_KEYS)[number]

export type CapacityYearKpiKind = 'hours' | 'pct' | 'count'

export type CapacityYearCompareRow = {
  year: number
  period: number | null
  full: number | null
  deltaPct: number | null
}

export type CapacityYearMonthPoint = {
  monthIndex: number
  value: number | null
}

export type CapacityYearSeries = {
  year: number
  points: CapacityYearMonthPoint[]
  id?: string
  label?: string
  muted?: boolean
}

export type CapacityYearStackLayer = {
  key: string
  label: string
  colorVar: string
  points: CapacityYearMonthPoint[]
}

export type CapacityYearKpiCard = {
  key: CapacityYearKpiKey
  label: string
  kind: CapacityYearKpiKind
  years: CapacityYearCompareRow[]
  series: CapacityYearSeries[]
  stacks?: CapacityYearStackLayer[]
}

export const CAPACITY_YEAR_GRID_ROW_KEYS = [
  'headcount',
  'netCapacityHours',
  'plannedHours',
  'ptoHours',
  'loggedHours',
  'commercialLoggedHours',
  'nonCommercialLoggedHours',
  'plannedUtilizationPct',
  'utilizationPct',
  'commercialUtilizationPct',
] as const

export type CapacityYearGridRowKey = (typeof CAPACITY_YEAR_GRID_ROW_KEYS)[number]

export type CapacityYearGridColumnKind = 'month' | 'quarter' | 'year'

export type CapacityYearGridColumn = {
  key: string
  label: string
  kind: CapacityYearGridColumnKind
  /** Month in progress: logged hours run through the last sync, net capacity is the full month. */
  inProgress: boolean
  /** Month not synced yet (values from the latest snapshot's plan), or a period that includes one. */
  plan: boolean
  /** `YYYY-MM` on month columns (Overview `?month=` value); null on quarters and the year. */
  monthKey: string | null
}

/** Logged PTO hours of one person-day that the PTO figure leaves out, and why. */
export type CapacityYearPtoExclusion = {
  personName: string
  /** `YYYY-MM-DD`. */
  date: string
  hours: number
  reason: PtoExclusionReason
}

export type CapacityYearGridRow = {
  /** Row key; breakdown rows use `<parent key>:<role or project type key>`. */
  key: string
  label: string
  kind: CapacityYearKpiKind
  /** One value per column, in column order. Null when the period has no data. */
  values: (number | null)[]
  /** Rows that split this one, e.g. by role or by project type. */
  breakdown?: { label: string; rows: CapacityYearGridRow[] }
  /** Grouping row without values of its own: its cells show this note instead. */
  note?: string
  /** PTO rows only: per column, the logged PTO hours not counted in that period. */
  excludedPto?: CapacityYearPtoExclusion[][]
}

export type CapacityYearGrid = {
  year: number
  columns: CapacityYearGridColumn[]
  rows: CapacityYearGridRow[]
  /**
   * One grouping row, "Contractors", when the year has contractor hours: planned and logged
   * hours, then person, then project. Outside every capacity KPI above (D-035).
   */
  contractorRows: CapacityYearGridRow[]
}

export type CapacityYearPayload = {
  currentYear: number
  throughMonthIndex: number
  throughLabel: string
  cards: CapacityYearKpiCard[]
  /** Month x KPI matrix per year, most recent first. */
  grids: CapacityYearGrid[]
}
