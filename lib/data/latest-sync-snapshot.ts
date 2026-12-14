import { CACHE_TAG_SYNC_LATEST } from '@/lib/data/cache-tags'
import { createServiceClientCached } from '@/lib/supabase/server'
import { cacheLife, cacheTag } from 'next/cache'

export type LatestSyncSnapshot = {
  id: string
  /** Ingestion `sync_snapshot.taken_at` (when the run was taken). */
  createdAt: string
}

/**
 * The current snapshot (D-037): the latest present-day sync. A re-sync of a past
 * month writes a newer snapshot that never stands in for the present.
 */
async function queryLatestSyncSnapshot(): Promise<LatestSyncSnapshot | null> {
  const supabase = createServiceClientCached()
  const { data, error } = await supabase
    .from('v_current_snapshot')
    .select('snapshot_id, taken_at')
    .maybeSingle()

  if (error || !data?.snapshot_id || !data.taken_at) return null
  return {
    id: data.snapshot_id,
    createdAt: data.taken_at,
  }
}

/**
 * Uncached read for `/api/sync-version` and other live freshness probes.
 */
export async function getLatestSyncSnapshotLive(): Promise<LatestSyncSnapshot | null> {
  return queryLatestSyncSnapshot()
}

/** Current snapshot (`v_current_snapshot`) — anchor for snapshot fact tables and the sync badge. */
export async function getLatestSyncSnapshot(): Promise<LatestSyncSnapshot | null> {
  'use cache'
  cacheLife('minutes')
  cacheTag(CACHE_TAG_SYNC_LATEST)

  return queryLatestSyncSnapshot()
}
