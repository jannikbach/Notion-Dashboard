import {
  Button,
  Capsule,
  HStack,
  Image,
  RoundedRectangle,
  Spacer,
  Text,
  Toggle,
  VStack,
  Widget,
  ZStack,
} from "scripting"
import { DashboardActionIntent } from "./app_intents"
import {
  clockFmt,
  DashboardData,
  dateFmt,
  DAYS,
  getLastActionError,
  getSavedToken,
  hasPendingHabitTargets,
  loadDashboardData,
  markWeekCell,
  shortDateFmt,
  TodayHabitItem,
  TodayStatusKind,
  WeekHabitRow,
} from "./notion"

type HexColor = `#${string}`
type FontWeightName = "regular" | "medium" | "semibold" | "bold"

const BG: HexColor = "#FFFFFF"
const TEXT: HexColor = "#1F2328"
const DONE_TEXT: HexColor = "#24593E"
const MUTED: HexColor = "#6E7480"
const SUBTLE: HexColor = "#8E95A2"
const WARN_RED: HexColor = "#D94830"

interface CardPalette {
  cardBg: HexColor
  badgeBg: HexColor
  badgeFg: HexColor
  nameFg: HexColor
}

const TILE_STYLES: Record<TodayStatusKind, CardPalette> = {
  done: {
    cardBg: "#EEF9F3",
    badgeBg: "#D4EFE0",
    badgeFg: "#2E9A62",
    nameFg: DONE_TEXT,
  },
  partial: {
    cardBg: "#FEF9EC",
    badgeBg: "#FBEAB9",
    badgeFg: "#C98A14",
    nameFg: TEXT,
  },
  missed_zero: {
    cardBg: "#FEF4F1",
    badgeBg: "#FCDCD2",
    badgeFg: "#E56A43",
    nameFg: TEXT,
  },
  open: {
    cardBg: "#F6F7FB",
    badgeBg: "#FDF1D2",
    badgeFg: "#D1921B",
    nameFg: TEXT,
  },
  optional: {
    cardBg: "#F6F7FB",
    badgeBg: "#E8EEFF",
    badgeFg: "#4D74FF",
    nameFg: TEXT,
  },
}

const WEEK_STYLES: Record<string, { fg: HexColor; bg: HexColor | null; bold: boolean }> = {
  "✓": { fg: "#2E9A62", bg: "#DEF3E7", bold: true },
  "×": { fg: "#E56A43", bg: "#FDE8E1", bold: true },
  "○": { fg: "#D1921B", bg: "#FDF1D2", bold: true },
  "?": { fg: "#4D74FF", bg: "#E8EEFF", bold: true },
  "◌": { fg: "#7C97FF", bg: null, bold: false },
  "·": { fg: "#C2C8D4", bg: null, bold: false },
}

const TODAY_HEAD: { fg: HexColor; bg: HexColor } = { fg: "#3B63F5", bg: "#E6ECFF" }
const TODAY_EMPTY_BG: HexColor = "#F3F5FA"

function ErrorWidgetView({ message }: { message: string }) {
  return (
    <VStack
      alignment="leading"
      spacing={8}
      padding={18}
      frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "leading" }}
      widgetBackground={BG}
    >
      <Text font={17} fontWeight="bold" foregroundStyle={TEXT}>
        Notion-Dashboard
      </Text>
      <Text font={13} foregroundStyle={MUTED} lineLimit={5}>
        {message}
      </Text>
    </VStack>
  )
}

function InteractiveHabitTile({
  habit,
  width,
  height,
  fontSize,
  radius,
}: {
  habit: TodayHabitItem
  width: number
  height: number
  fontSize: number
  radius: number
}) {
  const pal = TILE_STYLES[habit.status]
  const badgeH = Math.max(18, Math.min(23, height - 10))
  const badgeW = Math.max(23, badgeH + 3)
  const badgeRadius = Math.max(5, radius - 3)

  // Counter habit (Handstand): identical outer card frame & identical trailing badge alignment;
  // small minus icon sits directly to the left of the counter badge inside the card.
  if (habit.counter) {
    return (
      <HStack
        frame={{ width, height }}
        background={<RoundedRectangle fill={pal.cardBg} cornerRadius={radius} />}
      >
        <HStack
          spacing={4}
          alignment="center"
          padding={{ leading: 10, trailing: 7 }}
        >
          <Button
            intent={DashboardActionIntent(`add:${habit.id}`)}
            buttonStyle="plain"
          >
            <HStack alignment="center">
              <Text
                font={fontSize}
                fontWeight="medium"
                foregroundStyle={pal.nameFg}
                lineLimit={1}
                minScaleFactor={0.72}
              >
                {habit.name}
              </Text>
              <Spacer />
            </HStack>
          </Button>

          {habit.todayCount > 0 ? (
            <Button
              intent={DashboardActionIntent(`dec:${habit.id}`)}
              buttonStyle="plain"
            >
              <Image
                systemName="minus.circle.fill"
                font={15}
                foregroundStyle="#9AA3B2"
                frame={{ width: 20, height: badgeH, alignment: "center" }}
              />
            </Button>
          ) : null}

          <Button
            intent={DashboardActionIntent(`add:${habit.id}`)}
            buttonStyle="plain"
          >
            <Text
              font={Math.max(10, fontSize - 1)}
              fontWeight="bold"
              foregroundStyle={pal.badgeFg}
              lineLimit={1}
              monospacedDigit
              frame={{ width: badgeW, height: badgeH, alignment: "center" }}
              background={<RoundedRectangle fill={pal.badgeBg} cornerRadius={badgeRadius} />}
            >
              {habit.symbol}
            </Text>
          </Button>
        </HStack>
      </HStack>
    )
  }

  // Standard habit: identical outer card frame & identical trailing badge alignment
  const intentPayload = habit.todayCount > 0 ? `dec:${habit.id}` : `add:${habit.id}`

  return (
    <Toggle
      value={habit.todayCount > 0}
      intent={DashboardActionIntent(intentPayload)}
      toggleStyle="button"
      buttonStyle="plain"
    >
      <HStack
        frame={{ width, height }}
        background={<RoundedRectangle fill={pal.cardBg} cornerRadius={radius} />}
      >
        <HStack
          spacing={6}
          alignment="center"
          padding={{ leading: 10, trailing: 7 }}
        >
          <Text
            font={fontSize}
            fontWeight="medium"
            foregroundStyle={pal.nameFg}
            lineLimit={1}
            minScaleFactor={0.72}
          >
            {habit.name}
          </Text>
          <Spacer />
          <Text
            font={Math.max(10, fontSize - 1)}
            fontWeight="bold"
            foregroundStyle={pal.badgeFg}
            lineLimit={1}
            monospacedDigit
            frame={{ width: badgeW, height: badgeH, alignment: "center" }}
            background={<RoundedRectangle fill={pal.badgeBg} cornerRadius={badgeRadius} />}
          >
            {habit.symbol}
          </Text>
        </HStack>
      </HStack>
    </Toggle>
  )
}

function WeekDayCell({
  text,
  width,
  height,
  fg,
  bg,
  radius,
  size,
  weight,
}: {
  text: string
  width: number
  height: number
  fg: HexColor
  bg: HexColor | null
  radius: number
  size: number
  weight: FontWeightName
}) {
  return (
    <Text
      font={size}
      fontWeight={weight}
      foregroundStyle={fg}
      lineLimit={1}
      minScaleFactor={0.7}
      monospacedDigit
      frame={{ width, height, alignment: "center" }}
      background={bg ? <RoundedRectangle fill={bg} cornerRadius={radius} /> : undefined}
    >
      {text}
    </Text>
  )
}

function WeekMatrixSection({
  rows,
  todayIdx,
  innerW,
  availH,
}: {
  rows: WeekHabitRow[]
  todayIdx: number
  innerW: number
  availH: number
}) {
  const dayGap = innerW >= 300 ? 3 : 2
  const colW = Math.floor((innerW * 0.65 - dayGap * 6) / 7)
  const nameW = Math.max(72, innerW - (colW * 7 + dayGap * 6) - 10)
  const totalRows = rows.length + 1
  const rowGap = 3
  const rowH = Math.max(16, Math.min(26, Math.floor((availH - rowGap * (totalRows - 1)) / totalRows)))
  const headH = Math.max(16, rowH - 3)
  const fontSize = rowH >= 22 ? 13 : rowH >= 18 ? 12 : 11
  const headSize = Math.max(10, fontSize - 1)
  const radius = rowH >= 21 ? 6 : 5

  return (
    <VStack spacing={rowGap} alignment="leading">
      <HStack spacing={0} alignment="center">
        <Text
          font={10}
          fontWeight="semibold"
          foregroundStyle={MUTED}
          kerning={0.4}
          lineLimit={1}
          frame={{ width: nameW, height: headH, alignment: "leading" }}
        >
          DIESE WOCHE
        </Text>
        <Spacer />
        <HStack spacing={dayGap} alignment="center">
          {DAYS.map((d, i) => {
            const isToday = i === todayIdx
            return (
              <WeekDayCell
                text={d}
                width={colW}
                height={headH}
                fg={isToday ? TODAY_HEAD.fg : MUTED}
                bg={isToday ? TODAY_HEAD.bg : null}
                radius={radius}
                size={headSize}
                weight={isToday ? "bold" : "semibold"}
              />
            )
          })}
        </HStack>
      </HStack>

      {rows.map((h) => (
        <HStack spacing={0} alignment="center">
          <Text
            font={fontSize}
            fontWeight="medium"
            foregroundStyle={TEXT}
            lineLimit={1}
            minScaleFactor={0.72}
            frame={{ width: nameW, height: rowH, alignment: "leading" }}
          >
            {h.name}
          </Text>
          <Spacer />
          <HStack spacing={dayGap} alignment="center">
            {DAYS.map((_, i) => {
              const markChar = markWeekCell(h, i, todayIdx)
              const isCount = /^\d+$/.test(markChar)
              const st = isCount ? (+markChar >= 3 ? WEEK_STYLES["✓"] : WEEK_STYLES["○"]) : WEEK_STYLES[markChar]
              const isToday = i === todayIdx
              return (
                <WeekDayCell
                  text={markChar}
                  width={colW}
                  height={rowH}
                  fg={isToday && markChar === "·" ? "#9AA3B2" : st.fg}
                  bg={st.bg || (isToday ? TODAY_EMPTY_BG : null)}
                  radius={radius}
                  size={isCount ? Math.max(10, fontSize - 1) : fontSize}
                  weight={st.bold || isToday ? "bold" : "regular"}
                />
              )
            })}
          </HStack>
        </HStack>
      ))}
    </VStack>
  )
}

function DashboardWidgetView({
  data,
  now,
  actionError,
}: {
  data: DashboardData
  now: Date
  actionError: string | null
}) {
  const family: string = Widget.family
  if (family === "systemSmall" || family === "systemMedium") {
    return (
      <ErrorWidgetView message="Dieses Dashboard ist für das 4×6-Widget (Extra Large Portrait) oder 4×4 (Large) ausgelegt." />
    )
  }

  const size = Widget.displaySize
  const isExtraLarge = family === "systemExtraLargePortrait" || (size?.height ?? 0) >= 460
  const ww = size?.width > 100 ? size.width : 338
  const wh = size?.height > 100 ? size.height : isExtraLarge ? 554 : 354

  const padX = 15
  const padTop = 15
  const padBot = 12
  const innerW = ww - padX * 2

  const items = data.todayHabits
  const totalToday = items.length
  const allDone = totalToday > 0 && data.todayDoneCount === totalToday
  const progressRatio = totalToday > 0 ? Math.min(1, data.todayDoneCount / totalToday) : 1
  const fillW = Math.round(innerW * progressRatio)

  const cols = totalToday >= 3 ? 2 : 1
  const numTileRows = Math.max(1, Math.ceil(totalToday / cols))
  const colGap = 8
  const tileGap = 6
  const tileW = cols === 2 ? Math.floor((innerW - colGap) / 2) : innerW
  const tileH = isExtraLarge
    ? numTileRows >= 5
      ? 32
      : 36
    : numTileRows >= 4
      ? 31
      : 35
  const tileFont = tileH >= 34 ? 13 : 12
  const tileRadius = 10

  const headerBlockH = 33
  const tilesBlockH = totalToday > 0 ? numTileRows * tileH + (numTileRows - 1) * tileGap : 38
  const footerBlockH = 15
  const sectionGap = isExtraLarge ? 14 : 10

  const matrixAvailH =
    wh - (padTop + padBot + headerBlockH + sectionGap + tilesBlockH + sectionGap + footerBlockH + sectionGap)
  const showWeekMatrix = isExtraLarge && matrixAvailH >= 150

  const rowIndices = Array.from({ length: numTileRows }, (_, r) => r)
  const stamp = `${clockFmt.format(now)} · ${dateFmt.format(now)}`

  return (
    <VStack
      alignment="leading"
      spacing={0}
      padding={{ top: padTop, bottom: padBot, leading: padX, trailing: padX }}
      frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "topLeading" }}
      widgetBackground={BG}
    >
      {/* ZONE 1: MacroFactor Today Progress */}
      <VStack spacing={7} alignment="leading">
        <HStack alignment="center">
          <Text font={11} fontWeight="semibold" foregroundStyle={MUTED} kerning={0.5}>
            {`HEUTE · ${data.todayDayLabel.toUpperCase()}, ${shortDateFmt.format(now)}`}
          </Text>
          <Spacer />
          <Text
            font={15}
            fontWeight="bold"
            foregroundStyle={allDone ? "#2E9A62" : TEXT}
            monospacedDigit
          >
            {`${data.todayDoneCount} / ${totalToday}`}
          </Text>
        </HStack>

        <ZStack alignment="leading" frame={{ width: innerW, height: 9 }}>
          <Capsule
            fill={allDone ? "#BDE0CC" : "#C1CDFF"}
            frame={{ width: innerW, height: 9 }}
          />
          {fillW > 0 ? (
            <Capsule
              fill={allDone ? "#44A971" : "#4D74FF"}
              frame={{ width: Math.max(9, fillW), height: 9 }}
            />
          ) : null}
        </ZStack>
      </VStack>

      <Spacer />

      {/* ZONE 2: Uniform Interactive Today Habit Cards */}
      {totalToday === 0 ? (
        <HStack frame={{ width: innerW, height: 36, alignment: "center" }}>
          <Text
            font={13}
            fontWeight="semibold"
            foregroundStyle="#2E9A62"
            padding={{ horizontal: 14, vertical: 8 }}
            background={<RoundedRectangle fill="#EEF9F3" cornerRadius={10} />}
          >
            Heute steht nichts weiter an ✓
          </Text>
        </HStack>
      ) : (
        <VStack spacing={tileGap} alignment="leading">
          {rowIndices.map((r) => {
            if (cols === 1) {
              return (
                <InteractiveHabitTile
                  habit={items[r]}
                  width={tileW}
                  height={tileH}
                  fontSize={tileFont}
                  radius={tileRadius}
                />
              )
            }
            const left = items[r * 2]
            const right = items[r * 2 + 1]
            return (
              <HStack spacing={colGap} alignment="center">
                <InteractiveHabitTile
                  habit={left}
                  width={tileW}
                  height={tileH}
                  fontSize={tileFont}
                  radius={tileRadius}
                />
                {right ? (
                  <InteractiveHabitTile
                    habit={right}
                    width={tileW}
                    height={tileH}
                    fontSize={tileFont}
                    radius={tileRadius}
                  />
                ) : (
                  <HStack frame={{ width: tileW, height: tileH }} />
                )}
              </HStack>
            )
          })}
        </VStack>
      )}

      {/* ZONE 3: Spacious Weekly Overview Matrix */}
      {showWeekMatrix ? <Spacer /> : null}
      {showWeekMatrix ? (
        <WeekMatrixSection
          rows={data.weekRows}
          todayIdx={data.todayWeekdayIndex}
          innerW={innerW}
          availH={matrixAvailH}
        />
      ) : null}

      <Spacer />

      {/* FOOTER: Sync Timestamp + Red Warning Only On Error */}
      <HStack alignment="center" spacing={6}>
        <Button intent={DashboardActionIntent("refresh")} buttonStyle="plain">
          <HStack spacing={3} alignment="center">
            <Image systemName="arrow.clockwise" font={9} foregroundStyle={SUBTLE} />
            <Text font={10} foregroundStyle={SUBTLE} lineLimit={1} monospacedDigit>
              {stamp}
            </Text>
          </HStack>
        </Button>
        <Spacer />
        {actionError ? (
          <HStack spacing={3} alignment="center">
            <Image systemName="exclamationmark.triangle.fill" font={9} foregroundStyle={WARN_RED} />
            <Text
              font={9}
              fontWeight="semibold"
              foregroundStyle={WARN_RED}
              lineLimit={1}
              minScaleFactor={0.7}
            >
              {actionError}
            </Text>
          </HStack>
        ) : null}
      </HStack>
    </VStack>
  )
}

async function render() {
  const defaultNextRefresh = new Date(Date.now() + 5 * 60 * 1000)
  try {
    const token = getSavedToken()
    if (!token) {
      Widget.present(
        <ErrorWidgetView message="Öffne „Notion-Dashboard“ einmal in der Scripting-App, um deinen Notion-Schreibtoken zu speichern." />,
        { policy: "after", date: defaultNextRefresh }
      )
      return
    }
    const now = new Date()
    const data = await loadDashboardData(token, now, true)
    const actionError = getLastActionError()
    const refreshDelayMs = hasPendingHabitTargets(now) ? 45 * 1000 : 5 * 60 * 1000
    const nextRefresh = new Date(Date.now() + refreshDelayMs)
    Widget.present(<DashboardWidgetView data={data} now={now} actionError={actionError} />, {
      policy: "after",
      date: nextRefresh,
    })
  } catch (e: any) {
    Widget.present(
      <ErrorWidgetView message={e?.message || "Dashboard nicht verfügbar."} />,
      { policy: "after", date: defaultNextRefresh }
    )
  }
}

void render()
