import { cacheLife, cacheTag } from 'next/cache'

import { CACHE_TAG_MONTH_FACTS, CACHE_TAG_MONTH_OPS } from '@/lib/data/cache-tags'
import { pagedQuery } from '@/lib/data/paged-query'
import { excludedPtoHours, type PtoExclusionReason } from '@/lib/domain/pto-exclusions'
import { createServiceClientCached } from '@/lib/supabase/server'

const PAGE = 1000

/** Logged PTO hours of one person-day left out of the month's PTO figure. */
export type PtoExclusionRow = {
  month_date: string
  log_date: string
  person_name: string
  /** Month role from the canonical `fact_capacity`. */
  role_id: string | null
  hours: number
  reason: PtoExclusionReason
}

function lastDayOfMonth(monthDate: string): string {
  const [year, month] = monthDate.split('-').map(Number)
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10)
}

/**
 * HR worklogs (`fact_worklogs.is_pto`) of each synced month checked against the capacity row
 * of that month's canonical snapshot, the one `fact_month_ops.pto_hours` was built from.
 * Only the capacity population: people without that row are outside every KPI.
 * PTO logged in Tempo after that snapshot is not in `fact_worklogs` and cannot be listed.
 */
export async function loadPtoExclusions(
  snapshotByMonth: Record<string, string>
): Promise<{ rows: PtoExclusionRow[]; error: string | null }> {
  'use cache'
  cacheLife({ stale: 120, revalidate: 300 })
  cacheTag(CACHE_TAG_MONTH_OPS, CACHE_TAG_MONTH_FACTS)

  const months = Object.keys(snapshotByMonth).sort()
  if (months.length === 0) return { rows: [], error: null }
  const from = months[0]
  const through = lastDayOfMonth(months[months.length - 1])
  const snapshotIds = [...new Set(Object.values(snapshotByMonth))]

  const supabase = createServiceClientCached()
  const [worklogs, capacity, snapshots, people, holidays] = await Promise.all([
    pagedQuery<{ person_id: string; log_date: string; logged_seconds: number }>(async (start) =>
      supabase
        .from('fact_worklogs')
        .select('person_id, log_date, logged_seconds')
        .eq('is_pto', true)
        .gte('log_date', from)
        .lte('log_date', through)
        .order('id')
        .range(start, start + PAGE - 1)
    ),
    pagedQuery<{
      snapshot_id: string
      person_id: string
      month_date: string
      role_id: string | null
      employed_from: string | null
      employed_through: string | null
    }>(async (start) =>
      supabase
        .from('fact_capacity')
        .select('snapshot_id, person_id, month_date, role_id, employed_from, employed_through')
        .in('snapshot_id', snapshotIds)
        .in('month_date', months)
        .order('id')
        .range(start, start + PAGE - 1)
    ),
    supabase.from('sync_snapshot').select('id, taken_at, sync_log_id').in('id', snapshotIds),
    pagedQuery<{ id: string; name: string; zone_id: string | null }>(async (start) =>
      supabase
        .from('dim_person')
        .select('id, name, zone_id')
        .order('id')
        .range(start, start + PAGE - 1)
    ),
    pagedQuery<{ zone_id: string; date: string }>(async (start) =>
      supabase
        .from('dim_holiday')
        .select('zone_id, date')
        .gte('date', from)
        .lte('date', through)
        .order('date')
        .range(start, start + PAGE - 1)
    ),
  ])
  if (worklogs.error) return { rows: [], error: `fact_worklogs (PTO): ${worklogs.error}` }
  if (capacity.error) return { rows: [], error: `fact_capacity (PTO): ${capacity.error}` }
  if (snapshots.error) return { rows: [], error: snapshots.error.message }
  if (people.error) return { rows: [], error: people.error }
  if (holidays.error) return { rows: [], error: holidays.error }

  // The sync day is the run's `sync_log.snapshot_date` (UTC), as in mv_person_day.
  const logIds = (snapshots.data ?? []).map((s) => s.sync_log_id).filter((id): id is string => Boolean(id))
  const logs =
    logIds.length > 0
      ? await supabase.from('sync_log').select('id, snapshot_date').in('id', logIds)
      : { data: [], error: null }
  if (logs.error) return { rows: [], error: logs.error.message }
  const snapshotDateByLog = new Map((logs.data ?? []).map((log) => [log.id, log.snapshot_date]))
  const syncDayBySnapshot = new Map(
    (snapshots.data ?? []).map((s) => [
      s.id,
      (s.sync_log_id && snapshotDateByLog.get(s.sync_log_id)) || s.taken_at.slice(0, 10),
    ])
  )

  const capacityByPersonMonth = new Map(
    capacity.rows
      .filter((row) => snapshotByMonth[row.month_date] === row.snapshot_id)
      .map((row) => [`${row.person_id}|${row.month_date}`, row])
  )
  const personById = new Map(people.rows.map((person) => [person.id, person]))
  const holidaySet = new Set(holidays.rows.map((h) => `${h.zone_id}|${h.date}`))

  const hoursByPersonDay = new Map<string, { personId: string; day: string; hours: number }>()
  for (const log of worklogs.rows) {
    const key = `${log.person_id}|${log.log_date}`
    const entry = hoursByPersonDay.get(key) ?? { personId: log.person_id, day: log.log_date, hours: 0 }
    entry.hours += (Number(log.logged_seconds) || 0) / 3600
    hoursByPersonDay.set(key, entry)
  }

  const rows: PtoExclusionRow[] = []
  for (const { personId, day, hours } of hoursByPersonDay.values()) {
    const month = `${day.slice(0, 7)}-01`
    const snapshotId = snapshotByMonth[month]
    const syncDay = snapshotId ? syncDayBySnapshot.get(snapshotId) : undefined
    if (!syncDay) continue
    const cap = capacityByPersonMonth.get(`${personId}|${month}`)
    if (!cap) continue
    const person = personById.get(personId)
    const excluded = excludedPtoHours({
      day,
      hours,
      capacity: { employedFrom: cap.employed_from, employedThrough: cap.employed_through },
      isZoneHoliday: Boolean(person?.zone_id && holidaySet.has(`${person.zone_id}|${day}`)),
      syncDay,
    })
    if (!excluded) continue
    rows.push({
      month_date: month,
      log_date: day,
      person_name: person?.name ?? personId,
      role_id: cap.role_id,
      hours: excluded.hours,
      reason: excluded.reason,
    })
  }
  rows.sort((a, b) => a.log_date.localeCompare(b.log_date) || a.person_name.localeCompare(b.person_name, 'en'))
  return { rows, error: null }
}
