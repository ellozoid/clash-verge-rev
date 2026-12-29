export interface Program {
  name: string
  path: string
  icon?: string
  parent?: string
  running: boolean
}

export interface AppRoute {
  id: string
  name: string
  paths: string[]
  enabled: boolean
  server: string
  country: string
  policy: 'block' | 'country' | 'backup' | 'direct'
  backup: string
  members: string[]
}

export interface RouteSettings {
  active: boolean
  mode: 'selected' | 'all' | 'custom'
  defaultServer: string
  interval: number
  favorites: string[]
  apps: AppRoute[]
}

const codes =
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(
    ' ',
  )
const names = ['ru', 'en'].map(
  (lang) => new Intl.DisplayNames([lang], { type: 'region' }),
)
const labels = new Map<string, string>([
  ['USA', 'US'],
  ['UK', 'GB'],
  ['Turkey', 'TR'],
  ['Голландия', 'NL'],
  ['США', 'US'],
  ['Нидерланды', 'NL'],
  ['Amsterdam', 'NL'],
  ['Frankfurt', 'DE'],
  ['Helsinki', 'FI'],
  ['Istanbul', 'TR'],
])
for (const code of codes)
  for (const language of names) labels.set(language.of(code)!, code)
const countryNames = Array.from(labels).sort(([a], [b]) => b.length - a.length)

export function countryCode(name: string) {
  const flag = name.match(/\p{Regional_Indicator}{2}/u)?.[0]
  if (flag) {
    const code = Array.from(flag, (c) =>
      String.fromCharCode(c.codePointAt(0)! - 127397),
    ).join('')
    if (codes.includes(code)) return code
  }
  const normalized = ' ' + name.toLowerCase().replace(/[^\p{L}]+/gu, ' ') + ' '
  for (const [label, code] of countryNames)
    if (
      normalized.includes(
        ' ' + label.toLowerCase().replace(/[^\p{L}]+/gu, ' ') + ' ',
      )
    )
      return code
  return name.split(/[^A-Za-z]+/).find((word) => codes.includes(word)) ?? '??'
}

export function countryLabel(code: string, ru: boolean) {
  if (code === '??') return ru ? 'Не определена' : 'Unknown'
  const flag = Array.from(code, (c) =>
    String.fromCodePoint(c.charCodeAt(0) + 127397),
  ).join('')
  return flag + ' ' + names[ru ? 0 : 1].of(code)
}

export const pathKey = (path: string) =>
  path
    .replaceAll('/', '\\')
    .toLowerCase()
    .replace(/\\app-[0-9]+(?:\.[0-9.]+)\\/g, '\\app-*\\')
export function collectStats(
  paths: string[],
  connections: IConnectionsItem[],
  group: string,
  targets: string[],
) {
  const keys = new Set(paths.map(pathKey))
  const matches = connections.filter(
    (c) => c.metadata.processPath && keys.has(pathKey(c.metadata.processPath)),
  )
  const sum = (field: 'download' | 'upload' | 'curDownload' | 'curUpload') =>
    matches.reduce((n, c) => n + (c[field] ?? 0), 0)
  return {
    matches,
    mismatch: matches.some(
      (c) =>
        !c.chains.includes(group) ||
        !targets.some((target) => c.chains.includes(target)),
    ),
    download: sum('curDownload'),
    upload: sum('curUpload'),
    total: sum('download') + sum('upload'),
  }
}

export function updateMembers(settings: RouteSettings, servers: string[]) {
  return {
    ...settings,
    apps: settings.apps.map((a) => ({
      ...a,
      members:
        a.country && a.country !== '??'
          ? servers.filter((s) => countryCode(s) === a.country)
          : [],
    })),
  }
}

// Keep only cumulative bytes by route ID. Active socket identities never leave memory.
export function trafficCounter(startTime: number) {
  let previous = new Map<string, number>()
  return (
    apps: AppRoute[],
    connections: IConnectionsItem[],
    totals: Map<string, number>,
  ) => {
    const paths = new Map(
      apps.flatMap((a) => a.paths.map((p) => [pathKey(p), a.id] as const)),
    )
    const next = new Map<string, number>()
    let changed = false
    for (const c of connections) {
      const owner = paths.get(pathKey(c.metadata.processPath || ''))
      if (!owner) continue
      const bytes = c.download + c.upload
      if (!Number.isSafeInteger(bytes) || bytes < 0) continue
      const old =
        previous.get(c.id) ?? (Date.parse(c.start) < startTime ? bytes : 0)
      next.set(c.id, bytes)
      if (bytes <= old) continue
      totals.set(owner, (totals.get(owner) ?? 0) + bytes - old)
      changed = true
    }
    previous = next
    return changed
  }
}

// Only replace a country pool after stable, nonempty observations. Never redirect
// a missing fixed selection or change relative priority just because API order shifted.
export function refreshedPools(
  s: RouteSettings,
  names: string[],
): RouteSettings | undefined {
  if (!s.active || !names.length) return
  const catalog = new Set(names)
  const next = updateMembers(s, names)
  let changed = false
  const apps = s.apps.map((app, i) => {
    if (!app.enabled || (app.server && app.policy !== 'country')) return app
    const members = next.apps[i].members
    if (!members.length) return app
    const old = new Set(app.members)
    if (old.size === members.length && members.every((n) => old.has(n)))
      return app
    changed = true
    return {
      ...app,
      members: [
        ...app.members.filter((n) => catalog.has(n) && members.includes(n)),
        ...members.filter((n) => !old.has(n)).sort(),
      ],
    }
  })
  return changed ? { ...s, apps } : undefined
}

export type RouteFailure = {
  time: number
  reason: 'core' | 'direct' | 'server' | 'refresh' | 'mode'
  count: number
}
export function parseFailures(value: unknown): RouteFailure[] {
  if (!Array.isArray(value)) return []
  return value
    .filter(
      (v) =>
        v &&
        Number.isSafeInteger(v.time) &&
        v.time > 0 &&
        v.time < 8640000000000000 &&
        ['core', 'direct', 'server', 'refresh', 'mode'].includes(v.reason) &&
        Number.isSafeInteger(v.count) &&
        v.count > 0,
    )
    .slice(0, 20)
    .map(({ time, reason, count }) => ({ time, reason, count }))
}
