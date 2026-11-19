import { cache } from 'react'
import { cacheLife, cacheTag } from 'next/cache'

import { pagedQuery } from '@/lib/data/paged-query'
import { DELIVERY_PLAN_FILTER } from '@/lib/data/delivery-plan-filter'
import {
  CACHE_TAG_MONTH_FACTS,
  cacheTagSnapshot,
} from '@/lib/data/cache-tags'
import { createServiceClientCached } from '@/lib/supabase/server'

const PAGE = 1000

export type MonthFactCapacityRow = {
  person_id: string
  zone_id: string | null
  net_capacity_hours: number
  pto_hours: number
  /** Employed span inside the month (D-034); null = month start / month end. */
  employed_from: string | null
  employed_through: string | null
}

export type MonthFactPlanRow = {
  person_id: string
  planned_hours: number | null
}

export type MonthFactWorklogRow = {
  person_id: string
  project_id: string
  log_date: string
  billable_seconds: number
  logged_seconds: number
  is_commercial: boolean
}

/** PTO hours of one person on one working day (D-030). */
export type PtoDayRow = {
  person_id: string
  date: string
  hours: number
}

type PersonDayPtoRow = {
  person_id: string
  day: string
  pto_hours: number
}

export type MonthFactHolidayRow = {
  zone_id: string
  date: string
}

/**
 * Facts for capacity KPIs of one snapshot month. Every person-level list is limited
 * to the KPI population: people with a `fact_capacity` row (in-scope roles, no
 * contractors — D-028, D-032). Project views read `fact_worklogs` directly and keep
 * contractor hours.
 */
export type MonthFactBundle = {
  capacity: MonthFactCapacityRow[]
  /** Delivery plans only (`DELIVERY_PLAN_FILTER`). */
  plans: MonthFactPlanRow[]
  /** Non-PTO worklogs for the whole calendar month. */
  worklogs: MonthFactWorklogRow[]
  /**
   * PTO hours per working day from `mv_person_day` (capacity-mcp migration 035):
   * logged before the latest sync day, planned from it on, on working days of the
   * person's zone inside the employed span, capped at 8 h. Sums to
   * `fact_capacity.pto_hours` per person.
   */
  ptoDays: PtoDayRow[]
  holidays: MonthFactHolidayRow[]
}

export type MonthFactBundleResult = {
  data: MonthFactBundle | null
  error: string | null
}

/**
 * Paginated fact reads for one snapshot month. Cached across requests; consumers apply
 * `overviewLogThroughDate` and person filters in memory.
 */
async function loadMonthFactBundleCached(
  snapshotId: string,
  monthStartStr: string,
  monthEndStr: string
): Promise<MonthFactBundleResult> {
  'use cache'
  cacheLife({ stale: 120, revalidate: 300 })
  cacheTag(CACHE_TAG_MONTH_FACTS, cacheTagSnapshot(snapshotId))

  const supabase = createServiceClientCached()

  const [capRes, planRes, wlRes, ptoRes, holidayRes] = await Promise.all([
    pagedQuery<MonthFactCapacityRow>(async (from) =>
      supabase
        .from('fact_capacity')
        .select('person_id, zone_id, net_capacity_hours, pto_hours, employed_from, employed_through')
        .eq('snapshot_id', snapshotId)
        .eq('month_date', monthStartStr)
        .order('person_id')
        .range(from, from + PAGE - 1)
    ),
    pagedQuery<MonthFactPlanRow>(async (from) =>
      supabase
        .from('fact_plans')
        .select('person_id, planned_hours')
        .eq('snapshot_id', snapshotId)
        .eq('month_date', monthStartStr)
        .or(DELIVERY_PLAN_FILTER)
        .order('id')
        .range(from, from + PAGE - 1)
    ),
    pagedQuery<MonthFactWorklogRow>(async (from) =>
      supabase
        .from('fact_worklogs')
        .select('person_id, project_id, log_date, billable_seconds, logged_seconds, is_commercial')
        .eq('is_pto', false)
        .gte('log_date', monthStartStr)
        .lte('log_date', monthEndStr)
        .order('id')
        .range(from, from + PAGE - 1)
    ),
    pagedQuery<PersonDayPtoRow>(async (from) =>
      supabase
        .from('mv_person_day')
        .select('person_id, day, pto_hours')
        .gt('pto_hours', 0)
        .gte('day', monthStartStr)
        .lte('day', monthEndStr)
        .order('person_id')
        .order('day')
        .range(from, from + PAGE - 1)
    ),
    pagedQuery<MonthFactHolidayRow>(async (from) =>
      supabase
        .from('dim_holiday')
        .select('zone_id, date')
        .gte('date', monthStartStr)
        .lte('date', monthEndStr)
        .order('date')
        .range(from, from + PAGE - 1)
    ),
  ])

  if (capRes.error) {
    return { data: null, error: `fact_capacity: ${capRes.error}` }
  }
  if (planRes.error) {
    return { data: null, error: `fact_plans: ${planRes.error}` }
  }
  if (wlRes.error) {
    return { data: null, error: `fact_worklogs: ${wlRes.error}` }
  }
  if (ptoRes.error) {
    return { data: null, error: `mv_person_day: ${ptoRes.error}` }
  }
  if (holidayRes.error) {
    return { data: null, error: `dim_holiday: ${holidayRes.error}` }
  }

  const population = new Set(capRes.rows.map((r) => r.person_id))
  const ptoDays: PtoDayRow[] = ptoRes.rows
    .filter((r) => population.has(r.person_id))
    .map((r) => ({ person_id: r.person_id, date: r.day, hours: Number(r.pto_hours) }))

  return {
    data: {
      capacity: capRes.rows,
      plans: planRes.rows.filter((r) => population.has(r.person_id)),
      worklogs: wlRes.rows.filter((r) => population.has(r.person_id)),
      ptoDays,
      holidays: holidayRes.rows,
    },
    error: null,
  }
}

/** Request-scoped dedup on top of cross-request `'use cache'`. */
export const getMonthFactBundle = cache(loadMonthFactBundleCached)

export function filterRowsByPerson<T extends { person_id: string }>(
  rows: T[],
  personIdFilter: Set<string> | null | undefined
): T[] {
  if (personIdFilter == null) return rows
  return rows.filter((r) => personIdFilter.has(r.person_id))
}

export function filterWorklogsThrough<T extends { log_date: string }>(
  rows: T[],
  logThroughStr: string
): T[] {
  return rows.filter((r) => r.log_date <= logThroughStr)
}

export function filterHolidaysThrough(
  rows: MonthFactHolidayRow[],
  logThroughStr: string
): MonthFactHolidayRow[] {
  return rows.filter((r) => r.date <= logThroughStr)
}
