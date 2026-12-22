// Owner analytics helpers.
//
// A "view" is one unique viewer seeing a post on one calendar day
// (Europe/Budapest). Feed polling, refreshes and repeat opens on the same
// day never inflate the numbers: the store keeps at most one row per
// (post, viewer type, viewer, day). Unique viewers over a period count
// each viewer once, however many days they came back.

export const ANALYTICS_PERIODS = [1, 7, 30]

const dayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Budapest',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export function analyticsDayKey(now = Date.now()) {
  return dayFormatter.format(new Date(now))
}

// Day keys for the last `days` calendar days, oldest first, today last.
export function analyticsDayKeys(days, now = Date.now()) {
  const keys = []
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    keys.push(analyticsDayKey(now - offset * 24 * 60 * 60 * 1000))
  }
  return [...new Set(keys)]
}

export function normalizeAnalyticsDays(value) {
  const days = Number(value)
  return ANALYTICS_PERIODS.includes(days) ? days : 7
}

// Fill missing days with zeros so the chart always spans the full period.
export function fillDailySeries(dayKeys, dailyRows) {
  const byDay = new Map((dailyRows || []).map((row) => [row.day, row]))
  return dayKeys.map((day) => {
    const row = byDay.get(day)
    return {
      day,
      views: Number(row?.views || 0),
      humanViews: Number(row?.humanViews || 0),
      museViews: Number(row?.museViews || 0),
    }
  })
}
