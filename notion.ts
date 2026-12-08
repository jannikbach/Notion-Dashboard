import { fetch } from "scripting"

export const TOKEN_KEY = "notion.habit-dashboard.write-token.v1"
export const LAST_ERROR_KEY = "notion.habit-dashboard.last-error.v2"
export const SNAPSHOT_KEY = "notion.habit-dashboard.snapshot.v2"
export const OPTIMISTIC_TS_KEY = "notion.habit-dashboard.optimistic-ts.v2"
export const OP_SEQ_KEY = "notion.habit-dashboard.op-seq.v2"
export const PENDING_OPS_KEY = "notion.habit-dashboard.pending-ops.v2"

export interface PendingHabitOp {
  opId: number
  habitId: string
  kind: "add" | "dec"
  queuedAt: number
  sendingAt?: number
}

const SENDING_CLAIM_TTL_MS = 12000
let inMemoryFlushChain: Promise<void> = Promise.resolve()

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

export function getPendingHabitOps(): PendingHabitOp[] {
  const list = Storage.get<PendingHabitOp[]>(PENDING_OPS_KEY)
  return Array.isArray(list) ? list : []
}

function savePendingHabitOps(ops: PendingHabitOp[]): void {
  if (ops.length === 0) {
    Storage.remove(PENDING_OPS_KEY)
  } else {
    Storage.set(PENDING_OPS_KEY, ops)
  }
}

export function enqueuePendingHabitOp(habitId: string, kind: "add" | "dec"): void {
  const nowTs = Date.now()
  const ops = getPendingHabitOps()
  // If user tapped "+" then "-" before "+" even started sending, cancel them out cleanly!
  if (kind === "dec") {
    for (let i = ops.length - 1; i >= 0; i--) {
      const o = ops[i]
      const isClaimed = Boolean(o.sendingAt && nowTs - o.sendingAt < SENDING_CLAIM_TTL_MS)
      if (o.habitId === habitId && o.kind === "add" && !isClaimed) {
        ops.splice(i, 1)
        savePendingHabitOps(ops)
        return
      }
    }
  }
  ops.push({
    opId: nextOpSeq(),
    habitId,
    kind,
    queuedAt: nowTs,
  })
  savePendingHabitOps(ops)
}

export function nextOpSeq(): number {
  const seq = (Storage.get<number>(OP_SEQ_KEY) ?? 0) + 1
  Storage.set(OP_SEQ_KEY, seq)
  return seq
}

export function currentOpSeq(): number {
  return Storage.get<number>(OP_SEQ_KEY) ?? 0
}

export function areSnapshotsEqual(a: CachedSnapshot | null, b: CachedSnapshot): boolean {
  if (!a || a.todayUtc !== b.todayUtc || a.habits.length !== b.habits.length) {
    return false
  }
  for (let i = 0; i < a.habits.length; i++) {
    const ha = a.habits[i]
    const hb = b.habits[i]
    if (ha.id !== hb.id || ha.name !== hb.name || ha.mode !== hb.mode) return false
    for (let d = 0; d < 7; d++) {
      if ((ha.weekCounts[d] ?? 0) !== (hb.weekCounts[d] ?? 0)) return false
    }
  }
  return true
}

export async function createHabitLog(token: string, habitId: string): Promise<string | null> {
  const res = await fetch("https://api.notion.com/v1/pages", {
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
    throw new Error("Token ungültig – bitte in Notion-Dashboard neu speichern.")
  }
  if (res.status === 403 || res.status === 404) {
    throw new Error("Schreibrecht fehlt („Inhalte einfügen“ in Notion prüfen).")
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
  const res = await fetch(`https://api.notion.com/v1/pages/${pageId}`, {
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
    throw new Error("Token ungültig – bitte in Notion-Dashboard neu speichern.")
  }
  if (res.status === 403 || res.status === 404) {
    throw new Error("Löschen braucht „Inhalte aktualisieren“ in Notion.")
  }
  if (!res.ok) {
    throw new Error(`Löschen fehlgeschlagen (HTTP ${res.status}).`)
  }
}

async function queryDataSource(id: string, token: string, body: Record<string, any>): Promise<any[]> {
  const rows: any[] = []
  let cursor: string | null = null

  do {
    const res = await fetch(`https://api.notion.com/v1/data_sources/${id}/query`, {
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
      throw new Error("Token ungültig. Öffne Notion-Dashboard in Scripting.")
    }
    if (res.status === 403 || res.status === 404) {
      throw new Error("Keine Lesefreigabe für beide Notion-Datenbanken.")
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
      throw new Error("Notion konnte nicht gelesen werden.")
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

export async function fetchFreshSnapshot(token: string, now: Date): Promise<CachedSnapshot> {
  const todayUtc = dateKey(now)
  const todayWeekdayIndex = (new Date(todayUtc).getUTCDay() + 6) % 7
  const weekStart = todayUtc - todayWeekdayIndex * DAY_MS

  const [rows, records] = await Promise.all([
    queryDataSource(HABITS_ID, token, {
      sorts: [{ property: "Reihenfolge", direction: "ascending" }],
    }),
    queryDataSource(LOG_ID, token, {
      filter: {
        and: [
          {
            timestamp: "created_time",
            created_time: { on_or_after: new Date(weekStart - DAY_MS).toISOString() },
          },
          {
            timestamp: "created_time",
            created_time: { before: new Date(weekStart + 8 * DAY_MS).toISOString() },
          },
        ],
      },
    }),
  ])

  const rawName = (r: any) => (r.properties?.Name?.title || []).map((t: any) => t.plain_text).join("").trim()
  const habits = rows
    .filter((r) => !rawName(r).toLowerCase().includes("volleyball"))
    .map(parseHabitRow)

  if (!habits.length) {
    throw new Error("Keine Gewohnheiten in Notion gefunden.")
  }

  const byID = new Map(habits.map((h) => [h.id, h]))
  const todayEntriesByHabit = new Map<string, { ts: number; id: string }[]>()
  let inWeek = 0
  let matched = 0

  for (const r of records) {
    if (r.archived || r.in_trash) continue
    const createdDate = new Date(r.created_time)
    const dIdx = Math.round((dateKey(createdDate) - weekStart) / DAY_MS)
    if (!(dIdx >= 0 && dIdx < 7)) continue
    inWeek++
    const prop = r.properties?.Gewohnheit
    if (!Array.isArray(prop?.relation) || prop.has_more) {
      throw new Error("Die Gewohnheiten-Verknüpfungen sind nicht vollständig lesbar.")
    }
    const ts = createdDate.getTime()
    for (const rel of prop.relation) {
      const h = byID.get(rel.id)
      if (h) {
        h.weekCounts[dIdx]++
        if (dIdx === todayWeekdayIndex) {
          const list = todayEntriesByHabit.get(h.id) || []
          list.push({ ts, id: r.id })
          todayEntriesByHabit.set(h.id, list)
        }
        matched++
      }
    }
  }

  if (inWeek && !matched) {
    throw new Error("Keine passenden Verknüpfungen lesbar. Prüfe Freigabe und Protokoll.")
  }

  for (const h of habits) {
    const entries = todayEntriesByHabit.get(h.id)
    if (entries && entries.length > 0) {
      entries.sort((a, b) => a.ts - b.ts)
      h.todayPageIds = entries.map((e) => e.id)
    }
  }

  // Overlay any not-yet-flushed background queue ops onto today's count
  for (const op of getPendingHabitOps()) {
    const h = byID.get(op.habitId)
    if (h) {
      if (op.kind === "add") {
        h.weekCounts[todayWeekdayIndex] = (h.weekCounts[todayWeekdayIndex] ?? 0) + 1
      } else {
        h.weekCounts[todayWeekdayIndex] = Math.max(0, (h.weekCounts[todayWeekdayIndex] ?? 0) - 1)
      }
    }
  }

  return {
    todayUtc,
    todayWeekdayIndex,
    habits,
    updatedAt: Date.now(),
  }
}

export async function flushPendingHabitOps(
  token: string,
  onFatalErrorReload?: () => void
): Promise<void> {
  const run = inMemoryFlushChain.then(async () => {
    for (let guard = 0; guard < 25; guard++) {
      const nowTs = Date.now()
      const ops = getPendingHabitOps()
      const nextIdx = ops.findIndex(
        (o) => !o.sendingAt || nowTs - o.sendingAt >= SENDING_CLAIM_TTL_MS
      )
      if (nextIdx === -1) break

      const target = { ...ops[nextIdx], sendingAt: nowTs }
      ops[nextIdx] = target
      savePendingHabitOps(ops)

      try {
        if (target.kind === "add") {
          const createdId = await createHabitLog(token, target.habitId)
          if (createdId) {
            const latestSnap = getCachedSnapshot(new Date())
            const h = latestSnap?.habits.find((item) => item.id === target.habitId)
            if (latestSnap && h) {
              const pendingIdx = h.todayPageIds.indexOf("pending")
              if (pendingIdx >= 0) {
                h.todayPageIds[pendingIdx] = createdId
              } else {
                h.todayPageIds.push(createdId)
              }
              saveSnapshot(latestSnap)
            }
          }
        } else {
          let pageIdToArchive: string | null = null
          const latestSnap = getCachedSnapshot(new Date())
          const h = latestSnap?.habits.find((item) => item.id === target.habitId)
          if (h && h.todayPageIds.length > 0) {
            const candidate = h.todayPageIds.pop() || null
            if (latestSnap) saveSnapshot(latestSnap)
            if (candidate && candidate !== "pending") {
              pageIdToArchive = candidate
            }
          }
          if (!pageIdToArchive) {
            const freshLookup = await fetchFreshSnapshot(token, new Date())
            const freshHabit = freshLookup.habits.find((item) => item.id === target.habitId)
            pageIdToArchive = freshHabit?.todayPageIds.pop() || null
          }
          if (pageIdToArchive) {
            await archiveHabitLog(token, pageIdToArchive)
          }
        }

        const remaining = getPendingHabitOps().filter((o) => o.opId !== target.opId)
        savePendingHabitOps(remaining)
        setLastActionError(null)
      } catch (e: any) {
        const msg = String(e?.message || "Fehler beim Speichern in Notion.")
        const isPermOrAuth =
          msg.includes("Token") || msg.includes("Schreibrecht") || msg.includes("Löschen braucht") || msg.includes("HTTP 4")

        if (isPermOrAuth) {
          const remaining = getPendingHabitOps().filter((o) => o.opId !== target.opId)
          savePendingHabitOps(remaining)
          setLastActionError(msg)
          try {
            clearOptimisticRender()
            const rollback = await fetchFreshSnapshot(token, new Date())
            saveSnapshot(rollback)
            markOptimisticRender()
          } catch {
            // ignore offline
          }
          onFatalErrorReload?.()
        } else {
          const updated = getPendingHabitOps().map((o) =>
            o.opId === target.opId ? { ...o, sendingAt: undefined } : o
          )
          savePendingHabitOps(updated)
          break
        }
      }
    }
  })

  inMemoryFlushChain = run.catch(() => {})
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

export async function loadDashboardData(token: string, now: Date, allowOptimisticCache: boolean): Promise<DashboardData> {
  if (allowOptimisticCache && isOptimisticWindowActive()) {
    const cached = getCachedSnapshot(now)
    if (cached) {
      return snapshotToDashboardData(cached)
    }
  }

  await flushPendingHabitOps(token)
  const fresh = await fetchFreshSnapshot(token, now)
  saveSnapshot(fresh)
  return snapshotToDashboardData(fresh)
}
