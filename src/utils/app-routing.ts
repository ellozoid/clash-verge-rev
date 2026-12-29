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
