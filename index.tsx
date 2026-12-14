import {
  Button,
  HStack,
  List,
  Navigation,
  NavigationStack,
  Script,
  Section,
  SecureField,
  Spacer,
  Text,
  useState,
  Widget,
} from "scripting"
import {
  clearOptimisticRender,
  fetchFreshSnapshot,
  getSavedToken,
  markOptimisticRender,
  saveSnapshot,
  saveToken,
  setLastActionError,
  snapshotToDashboardData,
} from "./notion"

function SettingsView() {
  const dismiss = Navigation.useDismiss()
  const [hasToken, setHasToken] = useState(() => Boolean(getSavedToken()))
  const [tokenInput, setTokenInput] = useState("")
  const [statusMsg, setStatusMsg] = useState(
    hasToken
      ? "Token ist gespeichert. Wichtig: Für Direkt-Buttons & Löschen braucht die Integration in Notion Lese-, Einfüge- und Aktualisierungsrechte."
      : "Bitte deinen Notion-Token (Inhalte lesen, einfügen & aktualisieren) einfügen und speichern."
  )
  const [busy, setBusy] = useState(false)

  async function handleSave() {
    const cleaned = tokenInput.trim().replace(/^Bearer\s+/i, "").trim()
    if (!cleaned || /\s/.test(cleaned)) {
      setStatusMsg("Bitte einen gültigen Notion-Token ohne Leerzeichen eingeben.")
      return
    }
    setBusy(true)
    setStatusMsg("Prüfe Verbindung zu Notion …")
    try {
      const snap = await fetchFreshSnapshot(cleaned, new Date())
      saveToken(cleaned)
      saveSnapshot(snap)
      setLastActionError(null)
      markOptimisticRender()
      setHasToken(true)
      setTokenInput("")
      Widget.reloadAll()
      const dash = snapshotToDashboardData(snap)
      setStatusMsg(
        `Verbunden (${dash.todayHabits.length} Habits heute, ${dash.weekRows.length} gesamt). Homescreen wird aktualisiert!`
      )
    } catch (e: any) {
      setStatusMsg(`Fehler: ${e?.message || String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <NavigationStack>
      <List
        navigationTitle="Notion-Dashboard"
        navigationBarTitleDisplayMode="inline"
      >
        <Section
          header={<Text>Notion-Token (Lesen & Schreiben)</Text>}
          footer={<Text>{statusMsg}</Text>}
        >
          <HStack>
            <Text>Status</Text>
            <Spacer />
            <Text foregroundStyle={hasToken ? "#2E9A62" : "#D1921B"} fontWeight="semibold">
              {hasToken ? "Gespeichert ✓" : "Fehlt noch"}
            </Text>
          </HStack>

          <SecureField
            title="Token"
            prompt={hasToken ? "Neuen Schreib-Token einfügen" : "ntn_... oder secret_..."}
            value={tokenInput}
            onChanged={setTokenInput}
          />

          <Button
            title={busy ? "Prüfe …" : "Token speichern & verbinden"}
            action={() => {
              if (!busy) void handleSave()
            }}
          />
        </Section>

        <Section header={<Text>Dashboard-Vorschau & Reload</Text>}>
          <Button
            title="Homescreen-Widgets jetzt neu laden"
            action={() => {
              clearOptimisticRender()
              setLastActionError(null)
              Widget.reloadAll()
              setStatusMsg("Reload-Signal an den Homescreen gesendet.")
            }}
          />
          <Button
            title="Vorschau 4×6 (Extra Large Portrait)"
            action={() => {
              void Widget.preview({ family: "systemExtraLargePortrait" as any })
            }}
          />
          <Button
            title="Vorschau 4×4 (Large)"
            action={() => {
              void Widget.preview({ family: "systemLarge" })
            }}
          />
        </Section>

        <Section>
          <Button
            title="Schließen"
            action={() => {
              dismiss()
            }}
          />
        </Section>
      </List>
    </NavigationStack>
  )
}

async function main() {
  try {
    await Navigation.present({
      element: <SettingsView />,
    })
  } catch (e) {
    console.error(e)
    await console.present()
  }
  Script.exit()
}

void main()
