import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useOutletContext } from 'react-router'
import {
  getBaseConfig,
  getProxies,
  delayProxyByName,
  type Proxy,
} from 'tauri-plugin-mihomo-api'

import { readRoutes, setRouteHealth } from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'
import type { RouteSettings } from '@/utils/app-routing'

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
  const [history, setHistory] = useState<string[]>([])
  const [core, setCore] = useState<{ tun: boolean; rule: boolean } | null>()
  const [checking, setChecking] = useState(false)
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    if (!settings || !monitor) return
    let cancel = false
    let timer: number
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
        setServers(
          Object.values(proxies).filter(
            (p) => !p.all?.length && !excluded.has(String(p.type)),
          ),
        )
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
        const failed = Array.from(result)
          .filter(([, ms]) => ms <= 0)
          .map(([key]) => time + ' · HTTPS · ' + key)
        if (failed.length) setHistory((old) => [...failed, ...old].slice(0, 20))
      } catch {
        if (!cancel) {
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
    history,
    check: () => setRefresh((i) => i + 1),
  }
}
