import { AppIntentManager, AppIntentProtocol, Widget } from "scripting"
import {
  archiveHabitLog,
  areSnapshotsEqual,
  clearOptimisticRender,
  createHabitLog,
  currentOpSeq,
  fetchFreshSnapshot,
  getCachedSnapshot,
  getSavedToken,
  markOptimisticRender,
  nextOpSeq,
  saveSnapshot,
  setLastActionError,
} from "./notion"

// Serialize background Notion API writes so rapid multi-taps execute in exact order
let writeQueue: Promise<void> = Promise.resolve()

/**
 * Payload formats:
 * - "refresh"
 * - "add:<habitId>"
 * - "dec:<habitId>"
 */
export const DashboardActionIntent = AppIntentManager.register({
  name: "DashboardActionIntent",
  protocol: AppIntentProtocol.AppIntent,
  perform: async (payload: string) => {
    try {
      HapticFeedback.mediumImpact()
    } catch {
      // Ignored if iOS WidgetExtension blocks background haptics
    }
    const token = getSavedToken()
    if (!token) {
      setLastActionError("Kein Token gespeichert – öffne Notion-Dashboard in Scripting.")
      Widget.reloadAll()
      return
    }

    if (!payload || payload === "refresh") {
      try {
        const fresh = await fetchFreshSnapshot(token, new Date())
        saveSnapshot(fresh)
        setLastActionError(null)
        markOptimisticRender()
      } catch (e: any) {
        setLastActionError(e?.message || "Aktualisierung fehlgeschlagen.")
      }
      Widget.reloadAll()
      return
    }

    const isAdd = payload.startsWith("add:")
    const isDec = payload.startsWith("dec:")
    if (!isAdd && !isDec) return

    const habitId = payload.slice(4)
    if (!habitId) return

    const now = new Date()
    const seq = nextOpSeq()

    // 1. INSTANT OPTIMISTIC UI UPDATE (~0ms network wait!)
    const snap = getCachedSnapshot(now)
    if (snap) {
      const h = snap.habits.find((item) => item.id === habitId)
      if (h) {
        const ti = snap.todayWeekdayIndex
        if (isAdd) {
          h.weekCounts[ti] = (h.weekCounts[ti] ?? 0) + 1
          h.todayPageIds.push("pending")
        } else if (isDec && (h.weekCounts[ti] ?? 0) > 0) {
          h.weekCounts[ti] = Math.max(0, (h.weekCounts[ti] ?? 0) - 1)
        }
        snap.updatedAt = Date.now()
        saveSnapshot(snap)
        setLastActionError(null)
        markOptimisticRender()
        Widget.reloadAll()
      }
    }

    // 2. BACKGROUND NOTION WRITE + RECONCILIATION (only reloads if DB differs or on error!)
    const task = writeQueue.then(async () => {
      try {
        if (isAdd) {
          const createdId = await createHabitLog(token, habitId)
          if (createdId) {
            const latestSnap = getCachedSnapshot(new Date())
            const target = latestSnap?.habits.find((item) => item.id === habitId)
            if (latestSnap && target) {
              const pendingIdx = target.todayPageIds.indexOf("pending")
              if (pendingIdx >= 0) {
                target.todayPageIds[pendingIdx] = createdId
              } else {
                target.todayPageIds.push(createdId)
              }
              saveSnapshot(latestSnap)
            }
          }
        } else if (isDec) {
          let pageIdToArchive: string | null = null
          const latestSnap = getCachedSnapshot(new Date())
          const target = latestSnap?.habits.find((item) => item.id === habitId)
          if (target && target.todayPageIds.length > 0) {
            const candidate = target.todayPageIds.pop() || null
            if (latestSnap) saveSnapshot(latestSnap)
            if (candidate && candidate !== "pending") {
              pageIdToArchive = candidate
            }
          }
          if (!pageIdToArchive) {
            // Fallback: fetch latest real pageId for this habit today from Notion
            const freshLookup = await fetchFreshSnapshot(token, new Date())
            const freshHabit = freshLookup.habits.find((item) => item.id === habitId)
            pageIdToArchive = freshHabit?.todayPageIds.pop() || null
          }
          if (pageIdToArchive) {
            await archiveHabitLog(token, pageIdToArchive)
          }
        }

        // Only verify against Notion after the LAST tap in a rapid burst finishes
        if (currentOpSeq() !== seq) {
          return
        }

        const expectedSnap = getCachedSnapshot(new Date())
        const verifiedSnap = await fetchFreshSnapshot(token, new Date())
        if (currentOpSeq() !== seq) {
          return
        }

        const matches = areSnapshotsEqual(expectedSnap, verifiedSnap)
        saveSnapshot(verifiedSnap)
        setLastActionError(null)

        // If Notion matches our optimistic UI, clear flag and do NOTHING (no redundant reload/flicker)!
        if (matches) {
          clearOptimisticRender()
        } else {
          markOptimisticRender()
          Widget.reloadAll()
        }
      } catch (e: any) {
        setLastActionError(e?.message || "Fehler beim Speichern in Notion.")
        try {
          const rollbackSnap = await fetchFreshSnapshot(token, new Date())
          saveSnapshot(rollbackSnap)
          markOptimisticRender()
        } catch {
          // Keep current cache if offline, error banner will still show
        }
        Widget.reloadAll()
      }
    })

    writeQueue = task.catch(() => {})
    await task
  },
})
