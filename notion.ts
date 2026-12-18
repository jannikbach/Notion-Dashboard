import { fetch } from "scripting"

export const TOKEN_KEY = "notion.habit-dashboard.write-token.v1"
export const LAST_ERROR_KEY = "notion.habit-dashboard.last-error.v2"
export const SNAPSHOT_KEY = "notion.habit-dashboard.snapshot.v3"
export const OPTIMISTIC_TS_KEY = "notion.habit-dashboard.optimistic-ts.v2"
export const OP_SEQ_KEY = "notion.habit-dashboard.op-seq.v2"

// v3 idempotent target-count sync keys (replaces legacy non-idempotent v2 delta queue)
export const DESIRED_TARGETS_KEY = "notion.habit-dashboard.desired-targets.v3"
export const RECENT_MUTATIONS_KEY = "notion.habit-dashboard.recent-mutations.v3"
export const SYNC_LOCK_KEY = "notion.habit-dashboard.sync-lock.v3"
const LEGACY_PENDING_OPS_KEY = "notion.habit-dashboard.pending-ops.v2"
const LEGACY_SNAPSHOT_KEY = "notion.habit-dashboard.snapshot.v2"

export interface DesiredHabitTarget {
  habitId: string
  todayUtc: number
  targetCount: number
  updatedAt: number
  rev: number
}

interface RecentCreatedPage {
  id: string
  habitId: string
  ts: number
}

interface RecentArchivedPage {
  id: string
  ts: number
}

interface RecentTodayMutations {
  todayUtc: number
  created: RecentCreatedPage[]
  archived: RecentArchivedPage[]
}

interface SyncLease {
  ownerId: string
  expiresAt: number
}

const SYNC_LEASE_TTL_MS = 12000
const INDEX_LAG_GRACE_MS = 60000
let inMemorySyncChain: Promise<void> = Promise.resolve()

export const HABITS_ID = "42eb04c0-d637-8139-992a-000bb06d8c4b"
export const LOG_ID = "42eb04c0-d637-8139-b1c6-000bdd4dc75e"
export const DAYS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"] as const
export const ZONE = "Europe/Berlin"
const DAY_MS = 86400000

export const dateFmt = new Intl.DateTimeFormat("de-DE", {
  timeZone: ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})

export const shortDateFmt = new Intl.DateTimeFormat("de-DE", {
  timeZone: ZONE,
  month: "2-digit",
  day: "2-digit",
})

export const clockFmt = new Intl.DateTimeFormat("de-DE", {
  timeZone: ZONE,
  hour: "2-digit",
  minute: "2-digit",
})

export type TodayStatusKind = "done" | "partial" | "missed_zero" | "open" | "optional"

export interface CachedHabit {
  id: string
  name: string
  counter: boolean
  mode: string
  goal: number
  days: string[]
  weekCounts: number[]
  todayPageIds: string[]
}

export interface CachedSnapshot {
  todayUtc: number
  todayWeekdayIndex: number
  habits: CachedHabit[]
  updatedAt: number
}

export interface TodayHabitItem {
  id: string
  name: string
  counter: boolean
  todayCount: number
  symbol: string
  status: TodayStatusKind
  isCompleted: boolean
}

export interface WeekHabitRow {
  id: string
  name: string
  counter: boolean
  mode: string
  days: string[]
  weekCounts: number[]
}

export interface DashboardData {
  todayWeekdayIndex: number
  todayDayLabel: string
  todayHabits: TodayHabitItem[]
  todayDoneCount: number
  weekRows: WeekHabitRow[]
}

function normId(id: string): string {
  return id.replace(/-/g, "").toLowerCase()
}

function sleepMs(ms: number): Promise<void> {
  if (typeof setTimeout === "function") {
    return new Promise((resolve) => setTimeout(resolve, ms))
  }
  return Promise.resolve()
}

function clearLegacyPendingQueue(): void {
  if (Storage.get(LEGACY_PENDING_OPS_KEY) !== undefined && Storage.get(LEGACY_PENDING_OPS_KEY) !== null) {
    Storage.remove(LEGACY_PENDING_OPS_KEY)
  }
  if (Storage.get(LEGACY_SNAPSHOT_KEY) !== undefined && Storage.get(LEGACY_SNAPSHOT_KEY) !== null) {
    Storage.remove(LEGACY_SNAPSHOT_KEY)
  }
}

export function getSavedToken(): string | null {
  return Keychain.get(TOKEN_KEY)
}

export function saveToken(token: string): boolean {
  return Keychain.set(TOKEN_KEY, token)
}

export function getLastActionError(): string | null {
  return Storage.get<string>(LAST_ERROR_KEY)
}

export function setLastActionError(msg: string | null): void {
  if (msg) {
    Storage.set(LAST_ERROR_KEY, msg)
  } else {
    Storage.remove(LAST_ERROR_KEY)
  }
}

export function dateKey(date: Date): number {
  const parts = Object.fromEntries(dateFmt.formatToParts(date).map((x) => [x.type, x.value]))
  return Date.UTC(+parts.year, +parts.month - 1, +parts.day)
}

function isoDateFromUtc(dayUtc: number): string {
  return new Date(dayUtc).toISOString().slice(0, 10)
}

/**
 * Queries Notion log entries whose explicit `Datum` property falls in `[startDayUtc, endDayUtcInclusive]`
 * OR (only when `Datum` is empty) whose `created_time` falls in that range.
 * Includes a ±1 day buffer for timezone offsets; exact `Europe/Berlin` day classification runs via `resolveLogEntryDate`.
 */
function buildLogDateRangeFilter(startDayUtc: number, endDayUtcInclusive: number): Record<string, any> {
  const minDateStr = isoDateFromUtc(startDayUtc - DAY_MS)
  const maxDateStr = isoDateFromUtc(endDayUtcInclusive + DAY_MS)
  const minCreatedIso = new Date(startDayUtc - DAY_MS).toISOString()
  const maxCreatedIso = new Date(endDayUtcInclusive + 2 * DAY_MS).toISOString()

  return {
    or: [
      {
        and: [
          { property: "Datum", date: { on_or_after: minDateStr } },
          { property: "Datum", date: { on_or_before: maxDateStr } },
        ],
      },
      {
        and: [
          { property: "Datum", date: { is_empty: true } },
          { timestamp: "created_time", created_time: { on_or_after: minCreatedIso } },
          { timestamp: "created_time", created_time: { before: maxCreatedIso } },
        ],
      },
    ],
  }
}

/**
 * Resolves the effective calendar day (`Date.UTC(y, m, d)` in `Europe/Berlin`) of a log entry:
 * `Datum` always takes precedence; `created_time` ("Erstellt am") is used only when `Datum` is empty.
 */
export function resolveLogEntryDate(r: any): { dayUtc: number; sortTs: number } | null {
  const createdTs = r?.created_time ? new Date(r.created_time).getTime() : NaN
  const rawDatum =
    typeof r?.properties?.Datum?.date?.start === "string"
      ? r.properties.Datum.date.start.trim()
      : ""

  if (rawDatum) {
    const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(rawDatum)
    if (dateOnly) {
      const dayUtc = Date.UTC(+dateOnly[1], +dateOnly[2] - 1, +dateOnly[3])
      return {
        dayUtc,
        sortTs: Number.isFinite(createdTs) ? createdTs : dayUtc,
      }
    }
    const parsedDatum = new Date(rawDatum)
    if (!Number.isNaN(parsedDatum.getTime())) {
      return {
        dayUtc: dateKey(parsedDatum),
        sortTs: parsedDatum.getTime(),
      }
    }
  }

  if (Number.isFinite(createdTs)) {
    return {
      dayUtc: dateKey(new Date(createdTs)),
      sortTs: createdTs,
    }
  }

  return null
}

export function getCachedSnapshot(now: Date): CachedSnapshot | null {
  const snap = Storage.get<CachedSnapshot>(SNAPSHOT_KEY)
  if (!snap || snap.todayUtc !== dateKey(now) || !Array.isArray(snap.habits)) {
    return null
  }
  return snap
}

export function saveSnapshot(snap: CachedSnapshot): void {
  Storage.set(SNAPSHOT_KEY, snap)
}

export function markOptimisticRender(): void {
  Storage.set(OPTIMISTIC_TS_KEY, Date.now())
}

export function clearOptimisticRender(): void {
  Storage.remove(OPTIMISTIC_TS_KEY)
}

export function isOptimisticWindowActive(): boolean {
  const ts = Storage.get<number>(OPTIMISTIC_TS_KEY)
  if (!ts) return false
  if (Date.now() - ts < 15000) return true
  Storage.remove(OPTIMISTIC_TS_KEY)
  return false
}

export function nextOpSeq(): number {
  const seq = (Storage.get<number>(OP_SEQ_KEY) ?? 0) + 1
  Storage.set(OP_SEQ_KEY, seq)
  return seq
}

export function getDesiredHabitTargets(todayUtc: number): Record<string, DesiredHabitTarget> {
  clearLegacyPendingQueue()
  const raw = Storage.get<Record<string, DesiredHabitTarget>>(DESIRED_TARGETS_KEY)
  if (!raw || typeof raw !== "object") return {}

  const valid: Record<string, DesiredHabitTarget> = {}
  let hadStale = false
  for (const [k, v] of Object.entries(raw)) {
    if (
      v &&
      typeof v.habitId === "string" &&
      v.todayUtc === todayUtc &&
      typeof v.targetCount === "number" &&
      Number.isFinite(v.targetCount)
    ) {
      valid[k] = v
    } else {
      hadStale = true
    }
  }

  if (hadStale) {
    saveDesiredHabitTargets(valid)
  }
  return valid
}

function saveDesiredHabitTargets(targets: Record<string, DesiredHabitTarget>): void {
  if (Object.keys(targets).length === 0) {
    Storage.remove(DESIRED_TARGETS_KEY)
  } else {
    Storage.set(DESIRED_TARGETS_KEY, targets)
  }
}

export function hasPendingHabitTargets(now: Date): boolean {
  return Object.keys(getDesiredHabitTargets(dateKey(now))).length > 0
}

export function setDesiredHabitTarget(
  habitId: string,
  todayUtc: number,
  targetCount: number
): DesiredHabitTarget {
  const clamped = Math.max(0, Math.floor(targetCount))
  const targets = getDesiredHabitTargets(todayUtc)
  const entry: DesiredHabitTarget = {
    habitId,
    todayUtc,
    targetCount: clamped,
    updatedAt: Date.now(),
    rev: nextOpSeq(),
  }
  targets[habitId] = entry
  saveDesiredHabitTargets(targets)
  return entry
}

function clearDesiredHabitTargetIfRevMatches(
  habitId: string,
  todayUtc: number,
  expectedRev: number
): boolean {
  const targets = getDesiredHabitTargets(todayUtc)
  const cur = targets[habitId]
  if (!cur) return true
  if (cur.rev !== expectedRev) return false
  delete targets[habitId]
  saveDesiredHabitTargets(targets)
  return true
}

function getRecentMutations(todayUtc: number): RecentTodayMutations {
  const nowTs = Date.now()
  const raw = Storage.get<RecentTodayMutations>(RECENT_MUTATIONS_KEY)
  if (!raw || raw.todayUtc !== todayUtc) {
    return { todayUtc, created: [], archived: [] }
  }
  return {
    todayUtc,
    created: Array.isArray(raw.created)
      ? raw.created.filter((c) => c && typeof c.id === "string" && nowTs - c.ts <= INDEX_LAG_GRACE_MS)
      : [],
    archived: Array.isArray(raw.archived)
      ? raw.archived.filter((a) => a && typeof a.id === "string" && nowTs - a.ts <= INDEX_LAG_GRACE_MS)
      : [],
  }
}

function saveRecentMutations(mut: RecentTodayMutations): void {
  if (mut.created.length === 0 && mut.archived.length === 0) {
    Storage.remove(RECENT_MUTATIONS_KEY)
  } else {
    Storage.set(RECENT_MUTATIONS_KEY, mut)
  }
}

function recordCreatedHabitPage(todayUtc: number, habitId: string, pageId: string): void {
  const mut = getRecentMutations(todayUtc)
  const nId = normId(pageId)
  mut.created = mut.created.filter((c) => normId(c.id) !== nId)
  mut.archived = mut.archived.filter((a) => normId(a.id) !== nId)
  mut.created.push({ id: pageId, habitId, ts: Date.now() })
  saveRecentMutations(mut)
}

function recordArchivedHabitPage(todayUtc: number, pageId: string): void {
  const mut = getRecentMutations(todayUtc)
  const nId = normId(pageId)
  mut.created = mut.created.filter((c) => normId(c.id) !== nId)
  mut.archived = mut.archived.filter((a) => normId(a.id) !== nId)
  mut.archived.push({ id: pageId, ts: Date.now() })
  saveRecentMutations(mut)
}

/**
 * Combines Notion's queried today rows with recently confirmed local creations/archivals
 * (60s grace window) so brief Notion search-index lag never causes duplicate writes or UI flicker.
 */
function mergeTodayEntriesWithRecentMutations(
  todayUtc: number,
  queriedByHabit: Map<string, { ts: number; id: string }[]>
): Map<string, { ts: number; id: string }[]> {
  const mut = getRecentMutations(todayUtc)
  const archivedNorm = new Set(mut.archived.map((a) => normId(a.id)))
  const queriedNorm = new Set<string>()
  const merged = new Map<string, { ts: number; id: string }[]>()

  for (const [habitId, list] of queriedByHabit.entries()) {
    const kept: { ts: number; id: string }[] = []
    for (const entry of list) {
      const nId = normId(entry.id)
      queriedNorm.add(nId)
      if (!archivedNorm.has(nId)) {
        kept.push(entry)
      }
    }
    if (kept.length > 0) {
      merged.set(habitId, kept)
    }
  }

  const stillUnindexedCreated: RecentCreatedPage[] = []
  for (const c of mut.created) {
    const nId = normId(c.id)
    if (archivedNorm.has(nId)) {
      continue
    }
    if (queriedNorm.has(nId)) {
      // Notion query index now includes this created page -> no longer needed in grace ledger
      continue
    }
    stillUnindexedCreated.push(c)
    const list = merged.get(c.habitId) || []
    list.push({ ts: c.ts, id: c.id })
    merged.set(c.habitId, list)
  }

  saveRecentMutations({
    todayUtc,
    created: stillUnindexedCreated,
    archived: mut.archived,
  })

  for (const [habitId, list] of merged.entries()) {
    list.sort((a, b) => a.ts - b.ts)
    merged.set(habitId, list)
  }

  return merged
}

async function tryAcquireSyncLease(ownerId: string): Promise<boolean> {
  const nowTs = Date.now()
  const cur = Storage.get<SyncLease>(SYNC_LOCK_KEY)
  if (cur && cur.ownerId !== ownerId && nowTs < cur.expiresAt) {
    return false
  }
  Storage.set(SYNC_LOCK_KEY, { ownerId, expiresAt: nowTs + SYNC_LEASE_TTL_MS })
  await sleepMs(20)
  const verify = Storage.get<SyncLease>(SYNC_LOCK_KEY)
  return verify?.ownerId === ownerId
}

function renewSyncLease(ownerId: string): boolean {
  const nowTs = Date.now()
  const cur = Storage.get<SyncLease>(SYNC_LOCK_KEY)
  if (cur && cur.ownerId !== ownerId && nowTs < cur.expiresAt) {
    return false
  }
  Storage.set(SYNC_LOCK_KEY, { ownerId, expiresAt: nowTs + SYNC_LEASE_TTL_MS })
  return true
}

function releaseSyncLease(ownerId: string): void {
  const cur = Storage.get<SyncLease>(SYNC_LOCK_KEY)
  if (cur?.ownerId === ownerId) {
    Storage.remove(SYNC_LOCK_KEY)
  }
}

class NotionAuthPermissionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "NotionAuthPermissionError"
  }
}

async function fetchWithRateLimitRetry(
  url: string,
  options: Record<string, any>,
  maxRetries = 2
): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, options)
    if (res.status === 429 && attempt < maxRetries) {
      const retryHeader = Number(res.headers?.get?.("retry-after") || 0)
      const waitMs = retryHeader > 0 ? Math.min(4000, retryHeader * 1000) : 700 * (attempt + 1)
      await sleepMs(waitMs)
      continue
    }
    return res
  }
}

export async function createHabitLog(token: string, habitId: string): Promise<string | null> {
  const res = await fetchWithRateLimitRetry("https://api.notion.com/v1/pages", {
    method: "POST",
    timeout: 10,
    headers: {
      Authorization: `Bearer ${token}`,
      "Notion-Version": "2025-09-03",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      parent: {
        type: "data_source_id",
        data_source_id: LOG_ID,
      },
      properties: {
        Eintrag: {
          title: [{ text: { content: "Erledigt" } }],
        },
        Gewohnheit: {
          relation: [{ id: habitId }],
        },
      },
    }),
  })

  if (res.status === 401) {
    throw new NotionAuthPermissionError("Token ungültig – bitte in Notion-Dashboard neu speichern.")
  }
  if (res.status === 403 || res.status === 404) {
    throw new NotionAuthPermissionError("Schreibrecht fehlt („Inhalte einfügen“ in Notion prüfen).")
  }
  if (res.status === 429) {
    throw new Error("Zu viele Notion-Abfragen – wird automatisch nachgeholt.")
  }
  if (!res.ok) {
    throw new Error(`Speichern fehlgeschlagen (HTTP ${res.status}).`)
  }
  try {
    const data = await res.json()
    return typeof data?.id === "string" ? data.id : null
  } catch {
    return null
  }
}

export async function archiveHabitLog(token: string, pageId: string): Promise<void> {
  const res = await fetchWithRateLimitRetry(`https://api.notion.com/v1/pages/${pageId}`, {
    method: "PATCH",
    timeout: 10,
    headers: {
      Authorization: `Bearer ${token}`,
      "Notion-Version": "2025-09-03",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ archived: true }),
  })

  if (res.status === 401) {
    throw new NotionAuthPermissionError("Token ungültig – bitte in Notion-Dashboard neu speichern.")
  }
  if (res.status === 403 || res.status === 404) {
    throw new NotionAuthPermissionError("Löschen braucht „Inhalte aktualisieren“ in Notion.")
  }
  if (res.status === 400 || res.status === 409) {
    let detail = ""
    try {
      const err = await res.json()
      detail = String(err?.message || "").toLowerCase()
    } catch {
      // fall through
    }
    if (detail.includes("archived") || detail.includes("unarchive") || detail.includes("trash")) {
      // Page is already archived in Notion -> idempotent success
      return
    }
  }
  if (res.status === 429) {
    throw new Error("Zu viele Notion-Abfragen – wird automatisch nachgeholt.")
  }
  if (!res.ok) {
    throw new Error(`Löschen fehlgeschlagen (HTTP ${res.status}).`)
  }
}

async function queryDataSource(id: string, token: string, body: Record<string, any>): Promise<any[]> {
  const rows: any[] = []
  let cursor: string | null = null

  do {
    const res = await fetchWithRateLimitRetry(`https://api.notion.com/v1/data_sources/${id}/query`, {
      method: "POST",
      timeout: 10,
      headers: {
        Authorization: `Bearer ${token}`,
        "Notion-Version": "2025-09-03",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        page_size: 100,
        ...body,
        ...(cursor ? { start_cursor: cursor } : {}),
      }),
    })

    if (res.status === 401) {
      throw new NotionAuthPermissionError("Token ungültig. Öffne Notion-Dashboard in Scripting.")
    }
    if (res.status === 403 || res.status === 404) {
      throw new NotionAuthPermissionError("Keine Lesefreigabe für beide Notion-Datenbanken.")
    }
    if (res.status === 429) {
      throw new Error("Zu viele Notion-Abfragen – bitte kurz warten.")
    }

    let data: any = null
    try {
      data = await res.json()
    } catch {
      // Status check below
    }

    if (!res.ok || !data || !Array.isArray(data.results)) {
      const err: any = new Error("Notion konnte nicht gelesen werden.")
      err.status = res.status
      throw err
    }

    rows.push(...data.results)
    if (data.has_more && (!data.next_cursor || data.next_cursor === cursor)) {
      throw new Error("Unvollständige Antwort von Notion.")
    }
    cursor = data.has_more ? data.next_cursor : null
  } while (cursor)

  return rows
}

function parseHabitRow(row: any): CachedHabit {
  const p = row.properties || {}
  const raw = (p.Name?.title || []).map((t: any) => t.plain_text).join("").trim()
  const mode = p.Rhythmus?.select?.name
  if (!raw || !["Täglich", "Feste Tage", "Optional", "Wochenziel"].includes(mode)) {
    throw new Error("Eine Gewohnheit hat keinen Namen oder gültigen Rhythmus.")
  }
  const isHandstand = /^handstand\b/i.test(raw)
  const name = isHandstand ? "Handstand" : raw
  const goal = typeof p.Wochenziel?.number === "number" && p.Wochenziel.number > 0 ? p.Wochenziel.number : 1
  const days = (p.Tage?.multi_select || []).map((x: any) => x.name)
  return {
    id: row.id,
    name,
    counter: isHandstand,
    mode,
    goal,
    days,
    weekCounts: Array(7).fill(0),
    todayPageIds: [],
  }
}

async function queryLogEntriesInRange(
  token: string,
  startDayUtc: number,
  endDayUtcInclusive: number
): Promise<any[]> {
  try {
    return await queryDataSource(LOG_ID, token, {
      filter: buildLogDateRangeFilter(startDayUtc, endDayUtcInclusive),
    })
  } catch (e: any) {
    if (e?.status !== 400) throw e
    return await queryDataSource(LOG_ID, token, {
      filter: {
        and: [
          {
            timestamp: "created_time",
            created_time: { on_or_after: new Date(startDayUtc - DAY_MS).toISOString() },
          },
          {
            timestamp: "created_time",
            created_time: { before: new Date(endDayUtcInclusive + 2 * DAY_MS).toISOString() },
          },
        ],
      },
    })
  }
}

async function queryTodayHabitEntries(
  token: string,
  todayUtc: number
): Promise<Map<string, { ts: number; id: string }[]>> {
  const records = await queryLogEntriesInRange(token, todayUtc, todayUtc)

  const rawTodayByHabit = new Map<string, { ts: number; id: string }[]>()
  for (const r of records) {
    if (r.archived || r.in_trash) continue
    const resolved = resolveLogEntryDate(r)
    if (!resolved || resolved.dayUtc !== todayUtc) continue
    const prop = r.properties?.Gewohnheit
    if (!Array.isArray(prop?.relation) || prop.has_more) {
      throw new Error("Die Gewohnheiten-Verknüpfungen sind nicht vollständig lesbar.")
    }
    for (const rel of prop.relation) {
      if (typeof rel?.id === "string") {
        const list = rawTodayByHabit.get(rel.id) || []
        list.push({ ts: resolved.sortTs, id: r.id })
        rawTodayByHabit.set(rel.id, list)
      }
    }
  }

  return mergeTodayEntriesWithRecentMutations(todayUtc, rawTodayByHabit)
}

export async function fetchFreshSnapshot(token: string, now: Date): Promise<CachedSnapshot> {
  const todayUtc = dateKey(now)
  const todayWeekdayIndex = (new Date(todayUtc).getUTCDay() + 6) % 7
  const weekStart = todayUtc - todayWeekdayIndex * DAY_MS
  const weekEndInclusive = weekStart + 6 * DAY_MS

  const [rows, records] = await Promise.all([
    queryDataSource(HABITS_ID, token, {
      sorts: [{ property: "Reihenfolge", direction: "ascending" }],
    }),
    queryLogEntriesInRange(token, weekStart, weekEndInclusive),
  ])

  const rawName = (r: any) => (r.properties?.Name?.title || []).map((t: any) => t.plain_text).join("").trim()
  const habits = rows
    .filter((r) => !rawName(r).toLowerCase().includes("volleyball"))
    .map(parseHabitRow)

  if (!habits.length) {
    throw new Error("Keine Gewohnheiten in Notion gefunden.")
  }

  const byID = new Map(habits.map((h) => [h.id, h]))
  const rawTodayEntriesByHabit = new Map<string, { ts: number; id: string }[]>()
  let inWeek = 0
  let matched = 0

  for (const r of records) {
    if (r.archived || r.in_trash) continue
    const resolved = resolveLogEntryDate(r)
    if (!resolved) continue
    const dIdx = Math.round((resolved.dayUtc - weekStart) / DAY_MS)
    if (!(dIdx >= 0 && dIdx < 7)) continue
    inWeek++
    const prop = r.properties?.Gewohnheit
    if (!Array.isArray(prop?.relation) || prop.has_more) {
      throw new Error("Die Gewohnheiten-Verknüpfungen sind nicht vollständig lesbar.")
    }
    for (const rel of prop.relation) {
      const h = byID.get(rel.id)
      if (h) {
        if (dIdx === todayWeekdayIndex) {
          const list = rawTodayEntriesByHabit.get(h.id) || []
          list.push({ ts: resolved.sortTs, id: r.id })
          rawTodayEntriesByHabit.set(h.id, list)
        } else {
          h.weekCounts[dIdx]++
        }
        matched++
      }
    }
  }

  if (inWeek && !matched) {
    throw new Error("Keine passenden Verknüpfungen lesbar. Prüfe Freigabe und Protokoll.")
  }

  // Merge today's queried rows with 60s local mutation ledger (guards against Notion index lag)
  const mergedTodayEntries = mergeTodayEntriesWithRecentMutations(todayUtc, rawTodayEntriesByHabit)
  for (const h of habits) {
    const entries = mergedTodayEntries.get(h.id) || []
    h.todayPageIds = entries.map((e) => e.id)
    h.weekCounts[todayWeekdayIndex] = entries.length
  }

  // Override today's count directly with any unreconciled desired target (NEVER additive, zero double-counting)
  const pendingTargets = getDesiredHabitTargets(todayUtc)
  for (const target of Object.values(pendingTargets)) {
    const h = byID.get(target.habitId)
    if (h) {
      h.weekCounts[todayWeekdayIndex] = Math.max(0, target.targetCount)
    }
  }

  return {
    todayUtc,
    todayWeekdayIndex,
    habits,
    updatedAt: Date.now(),
  }
}

export interface ReconcileOptions {
  waitForLock?: boolean
  onFatalErrorReload?: () => void
}

/**
 * Idempotently reconciles Notion's actual today log rows to match `DESIRED_TARGETS_KEY`.
 * Safe against mid-request iOS AppIntent suspension, retries, and concurrent widget reloads.
 */
export async function reconcileHabitTargets(
  token: string,
  options?: ReconcileOptions
): Promise<void> {
  const waitForLock = Boolean(options?.waitForLock)
  const onFatalErrorReload = options?.onFatalErrorReload

  const run = inMemorySyncChain.then(async () => {
    const todayCheck = dateKey(new Date())
    if (Object.keys(getDesiredHabitTargets(todayCheck)).length === 0) {
      return
    }

    const ownerId = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
    const deadline = Date.now() + (waitForLock ? SYNC_LEASE_TTL_MS + 1500 : 3500)
    let acquired = false

    while (Date.now() <= deadline) {
      if (Object.keys(getDesiredHabitTargets(dateKey(new Date()))).length === 0) {
        return
      }
      if (await tryAcquireSyncLease(ownerId)) {
        acquired = true
        break
      }
      await sleepMs(180)
    }

    if (!acquired) {
      return
    }

    try {
      for (let pass = 0; pass < 10; pass++) {
        const todayUtc = dateKey(new Date())
        const targetsMap = getDesiredHabitTargets(todayUtc)
        const targetList = Object.values(targetsMap)
        if (targetList.length === 0) break

        if (!renewSyncLease(ownerId)) return

        const entriesByHabit = await queryTodayHabitEntries(token, todayUtc)

        for (const initial of targetList) {
          const habitId = initial.habitId
          const entries = [...(entriesByHabit.get(habitId) || [])]

          for (let step = 0; step < 30; step++) {
            const latest = getDesiredHabitTargets(todayUtc)[habitId]
            if (!latest) break

            const desiredCount = Math.max(0, latest.targetCount)
            const actualCount = entries.length

            if (actualCount === desiredCount) {
              clearDesiredHabitTargetIfRevMatches(habitId, todayUtc, latest.rev)
              break
            }

            if (!renewSyncLease(ownerId)) return

            if (actualCount < desiredCount) {
              const createdId = await createHabitLog(token, habitId)
              if (!createdId) {
                // Re-query on next pass so we always track real Notion page IDs
                break
              }
              const nowTs = Date.now()
              recordCreatedHabitPage(todayUtc, habitId, createdId)
              entries.push({ ts: nowTs, id: createdId })
            } else {
              const victim = entries.pop()
              if (!victim) break
              await archiveHabitLog(token, victim.id)
              recordArchivedHabitPage(todayUtc, victim.id)
            }
          }

          entriesByHabit.set(habitId, entries)
          setLastActionError(null)
        }
      }
    } catch (e: any) {
      const msg = String(e?.message || "Fehler beim Speichern in Notion.")
      if (e instanceof NotionAuthPermissionError) {
        Storage.remove(DESIRED_TARGETS_KEY)
        setLastActionError(msg)
        try {
          clearOptimisticRender()
          const rollback = await fetchFreshSnapshot(token, new Date())
          saveSnapshot(rollback)
          markOptimisticRender()
        } catch {
          // ignore offline during rollback
        }
        onFatalErrorReload?.()
      }
      // For transient network / offline / 429 errors, keep DESIRED_TARGETS_KEY intact:
      // idempotent target reconciliation will converge cleanly on the next sync pass.
    } finally {
      releaseSyncLease(ownerId)
    }
  })

  inMemorySyncChain = run.catch(() => {})
  await run
}

export function markWeekCell(h: WeekHabitRow, dayIndex: number, todayIndex: number): string {
  const count = h.weekCounts[dayIndex] ?? 0
  if (count > 0) {
    return h.counter ? String(count) : "✓"
  }
  if (h.mode === "Optional") {
    return h.days.includes(DAYS[dayIndex]) ? "?" : "·"
  }
  if (h.mode !== "Täglich" && !(h.mode === "Feste Tage" && h.days.includes(DAYS[dayIndex]))) {
    return "·"
  }
  if (h.counter) {
    return dayIndex <= todayIndex ? "×" : "◌"
  }
  return dayIndex < todayIndex ? "×" : dayIndex === todayIndex ? "○" : "◌"
}

function evaluateTodayItem(h: CachedHabit, todayWeekdayIndex: number): TodayHabitItem | null {
  const todayDayName = DAYS[todayWeekdayIndex]
  const todayCount = h.weekCounts[todayWeekdayIndex] ?? 0

  if (h.counter) {
    const dueToday = h.mode === "Täglich" || (h.mode === "Feste Tage" && h.days.includes(todayDayName))
    if (!dueToday && todayCount === 0) return null
    if (todayCount === 0) {
      return {
        id: h.id,
        name: h.name,
        counter: true,
        todayCount: 0,
        symbol: "×",
        status: "missed_zero",
        isCompleted: false,
      }
    }
    return {
      id: h.id,
      name: h.name,
      counter: true,
      todayCount,
      symbol: String(todayCount),
      status: todayCount >= 3 ? "done" : "partial",
      isCompleted: todayCount >= 3,
    }
  }

  if (h.mode === "Täglich") {
    return todayCount > 0
      ? { id: h.id, name: h.name, counter: false, todayCount, symbol: "✓", status: "done", isCompleted: true }
      : { id: h.id, name: h.name, counter: false, todayCount: 0, symbol: "+", status: "open", isCompleted: false }
  }

  if (h.mode === "Feste Tage") {
    const dueToday = h.days.includes(todayDayName)
    if (!dueToday && todayCount === 0) return null
    return todayCount > 0
      ? { id: h.id, name: h.name, counter: false, todayCount, symbol: "✓", status: "done", isCompleted: true }
      : { id: h.id, name: h.name, counter: false, todayCount: 0, symbol: "+", status: "open", isCompleted: false }
  }

  if (h.mode === "Optional") {
    const optionalToday = h.days.includes(todayDayName)
    if (!optionalToday && todayCount === 0) return null
    return todayCount > 0
      ? { id: h.id, name: h.name, counter: false, todayCount, symbol: "✓", status: "done", isCompleted: true }
      : { id: h.id, name: h.name, counter: false, todayCount: 0, symbol: "?", status: "optional", isCompleted: false }
  }

  if (h.mode === "Wochenziel") {
    if (todayCount > 0) {
      return { id: h.id, name: h.name, counter: false, todayCount, symbol: "✓", status: "done", isCompleted: true }
    }
    const doneDaysSoFar = h.weekCounts.filter((c) => c > 0).length
    if (doneDaysSoFar >= h.goal) return null
    const remainingNeeded = h.goal - doneDaysSoFar
    const daysLeftIncludingToday = 7 - todayWeekdayIndex
    const mustDoToday = daysLeftIncludingToday <= remainingNeeded
    return {
      id: h.id,
      name: h.name,
      counter: false,
      todayCount: 0,
      symbol: mustDoToday ? "+" : "?",
      status: mustDoToday ? "open" : "optional",
      isCompleted: false,
    }
  }

  return null
}

export function snapshotToDashboardData(snap: CachedSnapshot): DashboardData {
  const todayHabits: TodayHabitItem[] = []
  for (const h of snap.habits) {
    const item = evaluateTodayItem(h, snap.todayWeekdayIndex)
    if (item) todayHabits.push(item)
  }
  const todayDoneCount = todayHabits.filter((t) => t.isCompleted).length
  const weekRows: WeekHabitRow[] = snap.habits.map((h) => ({
    id: h.id,
    name: h.name,
    counter: h.counter,
    mode: h.mode,
    days: h.days,
    weekCounts: h.weekCounts,
  }))

  return {
    todayWeekdayIndex: snap.todayWeekdayIndex,
    todayDayLabel: DAYS[snap.todayWeekdayIndex],
    todayHabits,
    todayDoneCount,
    weekRows,
  }
}

export async function loadDashboardData(
  token: string,
  now: Date,
  allowOptimisticCache: boolean
): Promise<DashboardData> {
  if (allowOptimisticCache && isOptimisticWindowActive()) {
    const cached = getCachedSnapshot(now)
    if (cached) {
      return snapshotToDashboardData(cached)
    }
  }

  await reconcileHabitTargets(token, { waitForLock: true })
  const fresh = await fetchFreshSnapshot(token, now)
  saveSnapshot(fresh)
  return snapshotToDashboardData(fresh)
}
