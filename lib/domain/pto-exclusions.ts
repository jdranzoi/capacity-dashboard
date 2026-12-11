import { STANDARD_WORKDAY_HOURS } from '@/lib/domain/workload-metrics'

/**
 * Why logged PTO (HR worklogs) did not reach a month's PTO figure. The rules mirror the
 * ingestion's `fact_capacity.pto_hours` (D-030, D-034) for people of the capacity
 * population: only employed working days of the person's zone, logged hours before the sync
 * day (the Tempo plan from that day on), at most one workday per day.
 */
export type PtoExclusionReason =
  | 'outside_employed_span'
  | 'weekend'
  | 'zone_holiday'
  | 'plan_used'
  | 'over_daily_cap'

export const PTO_EXCLUSION_REASON_LABEL: Record<PtoExclusionReason, string> = {
  outside_employed_span: 'Outside employed span',
  weekend: 'Weekend',
  zone_holiday: 'Zone holiday',
  plan_used: 'On or after sync day: Tempo plan counted',
  over_daily_cap: 'Over 8h per day',
}

export type PtoDayInput = {
  /** `YYYY-MM-DD`. */
  day: string
  /** Logged PTO hours of the person on that day. */
  hours: number
  /** Employed span from the capacity row of the month's canonical snapshot. */
  capacity: { employedFrom: string | null; employedThrough: string | null }
  isZoneHoliday: boolean
  /** Sync day of the month's canonical snapshot: logged PTO counts only before it. */
  syncDay: string
}

function isWeekend(day: string): boolean {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay()
  return weekday === 0 || weekday === 6
}

/** Logged PTO hours of one person-day that do not count, with the reason; null when all count. */
export function excludedPtoHours(input: PtoDayInput): {
  hours: number
  reason: PtoExclusionReason
} | null {
  const { day, hours, capacity } = input
  if (hours <= 0) return null
  if (
    (capacity.employedFrom && day < capacity.employedFrom) ||
    (capacity.employedThrough && day > capacity.employedThrough)
  ) {
    return { hours, reason: 'outside_employed_span' }
  }
  if (isWeekend(day)) return { hours, reason: 'weekend' }
  if (input.isZoneHoliday) return { hours, reason: 'zone_holiday' }
  if (day >= input.syncDay) return { hours, reason: 'plan_used' }
  if (hours > STANDARD_WORKDAY_HOURS) {
    return { hours: hours - STANDARD_WORKDAY_HOURS, reason: 'over_daily_cap' }
  }
  return null
}
