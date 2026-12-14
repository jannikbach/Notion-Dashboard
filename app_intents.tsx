import { AppIntentManager, AppIntentProtocol, Widget } from "scripting"
import {
  fetchFreshSnapshot,
  getCachedSnapshot,
  getSavedToken,
  markOptimisticRender,
  reconcileHabitTargets,
  saveSnapshot,
  setDesiredHabitTarget,
  setLastActionError,
} from "./notion"

/**
 * Payload formats:
 * - "refresh"
 * - "add:<habitId>"
 * - "dec:<habitId>"
 *
 * NOTE: iOS WidgetKit holds off redrawing the widget UI until `perform()` returns!
 * Therefore `add:` and `dec:` update Storage + durable DesiredTarget synchronously (~2ms),
 * call `Widget.reloadAll()`, trigger `void reconcileHabitTargets(...)` without `await`,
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
        await reconcileHabitTargets(token, { waitForLock: true })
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
        const currentCount = h.weekCounts[ti] ?? 0
        let nextCount: number
        if (isAdd) {
          nextCount = h.counter ? currentCount + 1 : 1
        } else {
          if (currentCount <= 0) return
          nextCount = h.counter ? Math.max(0, currentCount - 1) : 0
        }

        h.weekCounts[ti] = nextCount
        snap.updatedAt = Date.now()
        saveSnapshot(snap)
        setDesiredHabitTarget(habitId, snap.todayUtc, nextCount)
        setLastActionError(null)
        markOptimisticRender()
        Widget.reloadAll()
        void reconcileHabitTargets(token, {
          waitForLock: false,
          onFatalErrorReload: () => Widget.reloadAll(),
        })
        return
      }
    }

    // Fallback only if no cache existed yet today (e.g. first tap right after midnight before first render)
    try {
      await reconcileHabitTargets(token, { waitForLock: true })
      const fresh = await fetchFreshSnapshot(token, now)
      const h = fresh.habits.find((item) => item.id === habitId)
      if (h) {
        const ti = fresh.todayWeekdayIndex
        const currentCount = h.weekCounts[ti] ?? 0
        const nextCount = isAdd
          ? h.counter
            ? currentCount + 1
            : 1
          : h.counter
            ? Math.max(0, currentCount - 1)
            : 0
        h.weekCounts[ti] = nextCount
        fresh.updatedAt = Date.now()
        saveSnapshot(fresh)
        setDesiredHabitTarget(habitId, fresh.todayUtc, nextCount)
        setLastActionError(null)
        markOptimisticRender()
        Widget.reloadAll()
        await reconcileHabitTargets(token, {
          waitForLock: true,
          onFatalErrorReload: () => Widget.reloadAll(),
        })
        return
      }
      saveSnapshot(fresh)
      markOptimisticRender()
    } catch (e: any) {
      setLastActionError(e?.message || "Fehler beim Speichern.")
    }
    Widget.reloadAll()
  },
})
