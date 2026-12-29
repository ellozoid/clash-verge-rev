import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useOutletContext } from 'react-router'
import {
  getBaseConfig,
  getProxies,
  delayProxyByName,
  type Proxy,
} from 'tauri-plugin-mihomo-api'

import { observeRouteTraffic } from '@/hooks/use-connection-data'
import { readRoutes, saveRoutes, setRouteHealth } from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'
import {
  trafficCounter,
  refreshedPools,
  parseFailures,
  type RouteFailure,
  type RouteSettings,
} from '@/utils/app-routing'

function load(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem('app-routing:' + key) ?? 'null')
  } catch {
    return null
  }
}
function persist(key: string, data: unknown) {
  try {
    localStorage.setItem('app-routing:' + key, JSON.stringify(data))
  } catch {
    /* Monitoring can continue without persistence. */
  }
}
function loadTotals() {
  const value = load('totals')
  const totals = new Map<string, number>()
  if (Array.isArray(value))
    for (const pair of value) {
      if (
        Array.isArray(pair) &&
        typeof pair[0] === 'string' &&
        Number.isSafeInteger(pair[1]) &&
        pair[1] >= 0
      )
        totals.set(pair[0], pair[1])
    }
  return totals
}

type Probe = { delay: number; last?: string; failures: number }
const excluded = new Set([
  'Direct',
  'Reject',
  'RejectDrop',
  'Compatible',
  'Pass',
  'PassRule',
  'Dns',
  'Selector',
  'Fallback',
  'URLTest',
  'LoadBalance',
])

export function useRouteHealth() {
  return useOutletContext<ReturnType<typeof useRouteMonitor>>()
}

export function useRouteMonitor() {
  const [settings, setSettings] = useState<RouteSettings>()
  const [error, setError] = useState('')
  const { i18n } = useTranslation()
  const ru = i18n.language.startsWith('ru')
  const page = useLocation().pathname === '/applications'
  const monitor = !!settings?.active || page
  const sampleRef = useRef<RouteSettings | null>(null)
  const previousRef = useRef<boolean | null>(null)
  useEffect(() => {
    let cancelled = false
    void readRoutes()
      .then((value) => {
        if (!cancelled) setSettings(value)
      })
      .catch((e) => {
        if (!cancelled) setError(String(e))
      })
    return () => {
      cancelled = true
    }
  }, [])

  const [servers, setServers] = useState<Proxy[]>([])
  const [groups, setGroups] = useState<Map<string, string>>(() => new Map())
  const [checks, setChecks] = useState<Map<string, Probe>>(() => new Map())
  const [history, setHistory] = useState(() => parseFailures(load('history')))
  useEffect(() => persist('history', history), [history])
  const [totals] = useState(loadTotals)
  useEffect(() => {
    if (!settings) return
    const savedIds = new Set(settings.apps.map((a) => a.id))
    for (const id of totals.keys()) if (!savedIds.has(id)) totals.delete(id)
    const flush = () => persist('totals', Array.from(totals))
    flush()
    if (!settings.active || !settings.apps.length) return
    const sample = trafficCounter(Date.now())
    let dirty = false
    const stop = observeRouteTraffic((rows) => {
      if (sample(settings.apps, rows, totals)) dirty = true
    })
    const write = () => {
      if (dirty) {
        flush()
        dirty = false
      }
    }
    const timer = window.setInterval(write, 5000)
    window.addEventListener('pagehide', write)
    return () => {
      stop()
      window.clearInterval(timer)
      window.removeEventListener('pagehide', write)
      write()
    }
  }, [settings, totals])
  const [core, setCore] = useState<{ tun: boolean; rule: boolean } | null>()
  const [checking, setChecking] = useState(false)
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    if (!settings || !monitor) return
    let cancel = false
    let timer: number
    let previousCatalog = ''
    function failure(reason: RouteFailure['reason'], count = 1) {
      const time = Date.now()
      setHistory((old) => [{ time, reason, count }, ...old].slice(0, 20))
    }
    async function run(s: RouteSettings) {
      setChecking(true)
      try {
        const [config, { proxies }] = await Promise.all([
          getBaseConfig(),
          getProxies(),
        ])
        if (cancel) return
        setCore({ tun: config.tun.enable, rule: config.mode === 'rule' })
        setGroups(
          new Map(
            s.apps.map((a) => ['AR-' + a.id, proxies['AR-' + a.id]?.now ?? '']),
          ),
        )
        const nodes = Object.values(proxies).filter(
          (p) => !p.all?.length && !excluded.has(String(p.type)),
        )
        setServers(nodes)
        const names = nodes.map((p) => p.name).sort()
        const catalog = JSON.stringify(names)
        if (catalog === previousCatalog && s.active) {
          const next = refreshedPools(s, names)
          if (next) {
            try {
              await mutate(
                async () => {
                  const current = await readRoutes()
                  if (cancel || JSON.stringify(current) !== JSON.stringify(s))
                    return
                  await saveRoutes(next)
                  if (!cancel) setSettings(next)
                },
                { id: 'app-routing', errorNotice: false },
              )
            } catch {
              if (!cancel) failure('refresh')
            }
            if (cancel) return
          }
        }
        previousCatalog = catalog
        if (s.active && (!config.tun.enable || config.mode !== 'rule'))
          failure('mode')
        const active = new Set(['DIRECT'])
        if (s.active) {
          if (s.mode === 'all' && s.defaultServer) active.add(s.defaultServer)
          for (const a of s.apps)
            if (a.enabled) {
              const target = proxies['AR-' + a.id]?.now || a.server
              if (target) active.add(target)
            }
        }
        const queue = Array.from(active)
        const result = new Map<string, number>()
        async function worker() {
          while (queue.length && !cancel) {
            const target = queue.shift()!
            try {
              const { delay } = await delayProxyByName(
                target,
                'https://www.gstatic.com/generate_204',
                5000,
              )
              result.set(target, delay)
            } catch {
              result.set(target, 0)
            }
          }
        }
        await Promise.all(
          Array.from({ length: Math.min(4, queue.length) }, worker),
        )
        if (cancel) return
        const time = new Date().toLocaleTimeString()
        setChecks(
          (prev) =>
            new Map(
              Array.from(result, ([key, delay]) => {
                const old = prev.get(key)
                return [
                  key,
                  {
                    delay,
                    last: delay > 0 ? time : old?.last,
                    failures: (old?.failures ?? 0) + (delay > 0 ? 0 : 1),
                  },
                ]
              }),
            ),
        )
        if (result.get('DIRECT') === 0) failure('direct')
        const failures = Array.from(result).filter(
          ([key, ms]) => key !== 'DIRECT' && ms <= 0,
        )
        if (failures.length) failure('server', failures.length)
      } catch {
        if (!cancel) {
          previousCatalog = ''
          failure('core')
          setCore(null)
          setChecks(new Map())
        }
      } finally {
        if (!cancel) {
          sampleRef.current = s
          setChecking(false)
          timer = window.setTimeout(
            () => void run(s),
            Math.max(15, s.interval) * 1000,
          )
        }
      }
    }
    void run(settings)
    return () => {
      cancel = true
      window.clearTimeout(timer)
    }
  }, [settings, refresh, monitor])
  useEffect(() => {
    if (!settings) return
    let label = ''
    if (settings.active) {
      if (core === undefined || checking || sampleRef.current !== settings)
        return
      const failed = Array.from(checks.values()).filter(
        (p) => p.delay <= 0,
      ).length
      const diverted = settings.apps.some(
        (a) =>
          a.enabled &&
          ['REJECT', 'DIRECT', ''].includes(groups.get('AR-' + a.id) ?? ''),
      )
      const problem = !core || !core.tun || !core.rule || failed > 0 || diverted
      label = !core
        ? 'Mihomo ×'
        : !core.tun
          ? 'TUN ×'
          : !core.rule
            ? 'Rule ×'
            : diverted
              ? ru
                ? 'Маршрут VPN недоступен'
                : 'VPN route unavailable'
              : failed
                ? 'HTTPS × ' + failed
                : 'HTTPS ✓ ' + checks.size
      if (previousRef.current !== problem) {
        if (problem)
          showNotice.warning(
            (ru ? 'Сбой проверки сети · ' : 'Network check failed · ') + label,
          )
        else if (previousRef.current === true)
          showNotice.success(
            ru ? 'Проверки сети снова проходят' : 'Network checks recovered',
          )
      }
      previousRef.current = problem
    } else {
      if (previousRef.current === null) return
      previousRef.current = null
    }
    void mutate(() => setRouteHealth(label), {
      id: 'route-health',
      errorNotice: false,
    }).catch(() => {})
  }, [core, checks, checking, groups, settings, ru])
  return {
    settings,
    setSettings,
    error,
    groups,
    servers,
    checks,
    core,
    checking,
    totals,
    history,
    check: () => setRefresh((i) => i + 1),
  }
}
