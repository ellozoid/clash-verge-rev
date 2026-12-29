import { describe, expect, it } from 'vitest'

import {
  parseFailures,
  refreshedPools,
  trafficCounter,
  collectStats,
  countryCode,
  countryLabel,
  pathKey,
  updateMembers,
  type RouteSettings,
} from './app-routing'

describe('routing hints', () => {
  it('prefers flags and isolates unknown country names', () => {
    expect(countryCode('🇳🇱 UK relay')).toBe('NL')
    expect(countryCode('United States 5')).toBe('US')
    expect(countryCode('Германия #3')).toBe('DE')
    expect(countryCode('DE-11')).toBe('DE')
    expect(countryCode('Ukraine')).toBe('UA')
    expect(countryCode('private 12')).toBe('??')
    expect(countryLabel('FI', true)).toContain('Финляндия')
  })
  it('rebuilds country pools without changing the saved selection', () => {
    const settings: RouteSettings = {
      active: true,
      mode: 'selected',
      defaultServer: '',
      favorites: [],
      interval: 20,
      apps: [
        {
          id: 'one',
          name: 'Browser',
          enabled: false,
          paths: ['C:/Browser.exe'],
          country: 'DE',
          server: 'DE old',
          policy: 'country',
          backup: '',
          members: ['DE old'],
        },
      ],
    }
    const updated = updateMembers(settings, ['DE 1', 'NL 2', 'DE 3', 'unknown'])
    expect(updated.apps[0]).toMatchObject({
      members: ['DE 1', 'DE 3'],
      server: 'DE old',
      enabled: false,
    })
    expect(settings.apps[0].members).toEqual(['DE old'])
  })
})
describe('route evidence', () => {
  const path = 'C:/Discord/app-1.0/Discord.exe'
  const frame = (processPath: string, chains: string[]) =>
    ({
      metadata: { processPath },
      chains,
      download: 20,
      upload: 10,
      curDownload: 4,
      curUpload: 3,
    }) as IConnectionsItem
  it('allows version changes without merging same-name executables elsewhere', () => {
    expect(pathKey(path)).toBe(pathKey('c:/discord/app-1.1/discord.exe'))
    const stats = collectStats(
      [path],
      [
        frame('C:/other/Discord.exe', ['DIRECT']),
        frame('C:/Discord/app-1.1/Discord.exe', ['DE', 'AR-1']),
      ],
      'AR-1',
      ['DE'],
    )
    expect(stats.matches).toHaveLength(1)
    expect(stats).toMatchObject({
      total: 30,
      download: 4,
      upload: 3,
      mismatch: false,
    })
  })
  it('requires both the selected server and expected route group', () => {
    for (const chain of [['DE'], ['AR-1', 'NL'], ['DIRECT']])
      expect(
        collectStats([path], [frame(path, chain)], 'AR-1', ['DE']).mismatch,
      ).toBe(true)
    expect(collectStats([path], [], 'AR-1', ['DE'])).toMatchObject({
      matches: [],
      mismatch: false,
    })
  })
})

describe('app routing persistence', () => {
  const app = {
    id: 'a',
    paths: ['C:/Apps/B.exe'],
    name: 'B',
    enabled: true,
    country: 'DE',
    policy: 'country' as const,
    server: 'DE old',
    backup: '',
    members: ['DE 2', 'DE 1'],
  }
  const settings: RouteSettings = {
    active: true,
    mode: 'selected',
    defaultServer: '',
    favorites: [],
    interval: 20,
    apps: [app],
  }
  it('updates eligible country pools without reprioritizing or following a rename', () => {
    expect(refreshedPools(settings, ['DE 1', 'DE 2'])).toBeUndefined()
    expect(refreshedPools(settings, ['NL 1'])).toBeUndefined()
    expect(
      refreshedPools(settings, ['DE 3', 'DE 1', 'NL 4'])?.apps[0],
    ).toMatchObject({ members: ['DE 1', 'DE 3'], server: 'DE old' })
    expect(
      refreshedPools({ ...settings, apps: [{ ...app, policy: 'block' }] }, [
        'DE 3',
      ]),
    ).toBeUndefined()
    expect(
      refreshedPools({ ...settings, active: false }, ['DE 3']),
    ).toBeUndefined()
  })
  it('counts increments and new flows once, even after restarting the monitor', () => {
    const totals = new Map<string, number>()
    const row = (download: number, start = 101) =>
      ({
        metadata: { processPath: 'c:/apps/b.exe' },
        upload: 10,
        download,
        id: 'flow',
        start: new Date(start).toISOString(),
      }) as IConnectionsItem
    const sample = trafficCounter(100)
    sample([app], [row(10)], totals)
    sample([app], [row(10)], totals)
    sample([app], [row(35)], totals)
    expect(totals.get('a')).toBe(45)
    const again = trafficCounter(200)
    again([app], [row(35)], totals)
    again([app], [row(45)], totals)
    again([app], [], totals)
    again([app], [row(15, 210)], totals)
    expect(totals.get('a')).toBe(80)
  })
  it('persists only validated aggregate failure fields with a finite history', () => {
    expect(parseFailures(null)).toEqual([])
    const item = { time: 12345, reason: 'server', count: 2 }
    expect(
      parseFailures([
        { ...item, reason: 'raw error' },
        { ...item, text: 'untrusted' },
      ]),
    ).toEqual([item])
    expect(parseFailures(Array(40).fill(item))).toHaveLength(20)
  })
})
