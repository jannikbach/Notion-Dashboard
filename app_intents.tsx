import { AppIntentManager, AppIntentProtocol, Widget } from "scripting"
import {
  enqueuePendingHabitOp,
  fetchFreshSnapshot,
  flushPendingHabitOps,
  getCachedSnapshot,
  getSavedToken,
  markOptimisticRender,
  saveSnapshot,
  setLastActionError,
} from "./notion"

/**
 * Payload formats:
 * - "refresh"
 * - "add:<habitId>"
 * - "dec:<habitId>"
 *
 * NOTE: iOS WidgetKit holds off redrawing the widget UI until `perform()` returns!
 * Therefore `add:` and `dec:` update Storage + durable PendingQueue synchronously (~2ms),
 * call `Widget.reloadAll()`, trigger `void flushPendingHabitOps(...)` without `await`,
 * and return immediately for ~50-100ms UI responsiveness!
 */
export const DashboardActionIntent = AppIntentManager.register({
  name: "DashboardActionIntent",
  protocol: AppIntentProtocol.AppIntent,
  perform: async (payload: string) => {
    const token = getSavedToken()
    if (!token) {
      setLastActionError("Kein Token gespeichert – öffne Notion-Dashboard in Scripting.")
      Widget.reloadAll()
      return
    }

    if (!payload || payload === "refresh") {
      try {
        await flushPendingHabitOps(token)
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
    const snap = getCachedSnapshot(now)
    if (snap) {
      const h = snap.habits.find((item) => item.id === habitId)
      if (h) {
        const ti = snap.todayWeekdayIndex
        if (isAdd) {
          h.weekCounts[ti] = (h.weekCounts[ti] ?? 0) + 1
          h.todayPageIds.push("pending")
          enqueuePendingHabitOp(habitId, "add")
        } else if (isDec && (h.weekCounts[ti] ?? 0) > 0) {
          h.weekCounts[ti] = Math.max(0, (h.weekCounts[ti] ?? 0) - 1)
          enqueuePendingHabitOp(habitId, "dec")
        } else {
          return
        }

        snap.updatedAt = Date.now()
        saveSnapshot(snap)
        setLastActionError(null)
        markOptimisticRender()
        Widget.reloadAll()
        void flushPendingHabitOps(token, () => Widget.reloadAll())
        return
      }
    }

    // Fallback only if no cache existed yet today (e.g. first tap right after midnight before first render)
    enqueuePendingHabitOp(habitId, isAdd ? "add" : "dec")
    await flushPendingHabitOps(token)
    try {
      const fresh = await fetchFreshSnapshot(token, new Date())
      saveSnapshot(fresh)
      markOptimisticRender()
    } catch (e: any) {
      setLastActionError(e?.message || "Fehler beim Speichern.")
    }
    Widget.reloadAll()
  },
})
