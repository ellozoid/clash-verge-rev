import {
  Add,
  Apps,
  Close,
  DeleteOutlined,
  SettingsOutlined,
  Star,
  StarBorder,
} from '@mui/icons-material'
import {
  Alert,
  Autocomplete,
  Avatar,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  ListItemButton,
  MenuItem,
  Paper,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material'
import { open } from '@tauri-apps/plugin-dialog'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { closeConnection } from 'tauri-plugin-mihomo-api'

import { BasePage } from '@/components/base'
import { useConnectionData } from '@/hooks/use-connection-data'
import { useRouteHealth } from '@/hooks/use-route-health'
import {
  restartCore,
  readRoutes,
  saveRoutes,
  discoverApps,
  routeExitIp,
} from '@/services/cmds'
import { mutate } from '@/services/mutate'
import {
  type AppRoute,
  type Program,
  type RouteSettings,
  collectStats,
  countryCode,
  countryLabel,
  pathKey,
  updateMembers,
} from '@/utils/app-routing'
import parseTraffic from '@/utils/parse-traffic'

const row = { display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }
const traffic = (value: number) => parseTraffic(value).join(' ')

function ExitCheck({ id, ru }: { id: string; ru: boolean }) {
  const [result, setResult] = useState('')
  const [busy, setBusy] = useState(false)
  async function check() {
    setBusy(true)
    setResult('')
    try {
      const ip = await routeExitIp(id)
      setResult(ip + ' · ' + new Date().toLocaleTimeString())
    } catch {
      setResult(ru ? 'Не удалось проверить IP' : 'IP check failed')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Box sx={row}>
      <Button size="small" disabled={busy} onClick={() => void check()}>
        {busy
          ? '…'
          : ru
            ? 'Проверить IP группы через Cloudflare'
            : 'Check group IP via Cloudflare'}
      </Button>
      <Typography variant="caption">{result}</Typography>
    </Box>
  )
}

export default function ApplicationsPage() {
  const { t, i18n } = useTranslation()
  const ru = i18n.language.startsWith('ru')
  const tr = (en: string, rus: string) => (ru ? rus : en)
  const health = useRouteHealth()
  const { settings: saved, setSettings: setSaved } = health
  const [changes, setChanges] = useState<RouteSettings>()
  const draft = changes ?? saved
  const [programs, setPrograms] = useState<Program[]>()
  const [dialog, setDialog] = useState<string>()
  const [details, setDetails] = useState('')
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [country, setCountry] = useState('')
  const [filter, setFilter] = useState('')
  const [sort, setSort] = useState('name')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const connections = useConnectionData().response.data.activeConnections
  const index = useMemo(
    () => new Map(programs?.map((p) => [pathKey(p.path), p])),
    [programs],
  )
  const catalog = useMemo(
    () => health.servers.map((p) => p.name),
    [health.servers],
  )
  const regions = useMemo(
    () => new Map(catalog.map((s) => [s, countryCode(s)])),
    [catalog],
  )
  const countries = Array.from(new Set(regions.values())).sort()
  useEffect(() => {
    let cancelled = false
    let timer: number
    async function refresh() {
      try {
        const data = await discoverApps()
        if (!cancelled) setPrograms(data)
      } catch (e) {
        if (!cancelled) {
          setError(String(e))
          setPrograms((old) => old ?? [])
        }
      } finally {
        if (!cancelled) timer = window.setTimeout(() => void refresh(), 30000)
      }
    }
    void refresh()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [])
  const title = t('layout.components.navigation.tabs.applications')
  if (!draft)
    return (
      <BasePage title={title}>
        {health.error ? (
          <Alert severity="error">{health.error}</Alert>
        ) : (
          <CircularProgress />
        )}
      </BasePage>
    )
  const s = draft
  const patch = (change: Partial<RouteSettings>) =>
    setChanges({ ...s, ...change })
  const edit = (a: AppRoute, change: Partial<AppRoute>) =>
    patch({ apps: s.apps.map((b) => (b === a ? { ...a, ...change } : b)) })
  const used = new Set(s.apps.flatMap((a) => a.paths.map(pathKey)))
  const ownerPaths = new Set(
    s.apps.find((a) => a.id === dialog)?.paths.map(pathKey),
  )
  const isHelper = (p: Program) => p.parent && ownerPaths.has(pathKey(p.parent))
  const add = (p: Program) => {
    if (used.has(pathKey(p.path))) {
      setError(tr('Already assigned', 'Уже назначено'))
      return
    }
    const owner = s.apps.find((a) => a.id === dialog)
    if (owner) edit(owner, { paths: [...owner.paths, p.path] })
    else
      patch({
        apps: [
          ...s.apps,
          {
            id: crypto.randomUUID(),
            name: p.name,
            paths: [p.path],
            enabled: false,
            country: '',
            server: '',
            members: [],
            policy: 'block',
            backup: '',
          },
        ],
      })
    setDialog(undefined)
  }
  async function apply() {
    setBusy(true)
    setError('')
    try {
      const next = catalog.length ? updateMembers(s, catalog) : s
      await mutate(() => saveRoutes(next), {
        id: 'app-routing',
        errorNotice: false,
      })
      setSaved(await readRoutes())
      setChanges(undefined)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  const auto = tr('Automatic', 'Автоматически')
  const allCountries = tr('All countries', 'Все страны')
  function picker(
    label: string,
    value: string,
    set: (name: string) => void,
    items = catalog,
    automatic = false,
  ) {
    const options = [...items].sort(
      (a, b) =>
        Number(s.favorites.includes(b)) - Number(s.favorites.includes(a)),
    )
    if (automatic) options.unshift('')
    if (value && !options.includes(value)) options.push(value)
    return (
      <Autocomplete
        size="small"
        sx={{ minWidth: 178, flex: 1 }}
        options={options}
        value={value || (automatic ? '' : null)}
        getOptionLabel={(v) => v || auto}
        onChange={(_, v) => set(v ?? '')}
        renderInput={(params) => (
          <TextField
            {...params}
            error={!!value && !catalog.includes(value)}
            label={label}
          />
        )}
        renderOption={(props, v) => {
          const { key, ...attrs } = props
          const node = health.servers.find((p) => p.name === v)
          const delay =
            health.checks.get(v)?.delay ?? node?.history.at(-1)?.delay
          return (
            <li key={key} {...attrs}>
              {s.favorites.includes(v) ? '★ ' : ''}
              {v || auto}{' '}
              {v && !node
                ? '⚠'
                : delay === undefined
                  ? ''
                  : delay > 0
                    ? ' · ' + delay + ' ms'
                    : ' · ×'}
            </li>
          )
        }}
      />
    )
  }
  function region(value: string, set: (code: string) => void) {
    return (
      <TextField
        size="small"
        select
        sx={{ width: 176 }}
        value={value}
        onChange={(e) => set(e.target.value)}
        slotProps={{ select: { displayEmpty: true } }}
      >
        <MenuItem value="">{allCountries}</MenuItem>
        {Array.from(new Set([...countries, ...(value ? [value] : [])])).map(
          (c) => (
            <MenuItem key={c} value={c}>
              {countryLabel(c, ru)}
            </MenuItem>
          ),
        )}
      </TextField>
    )
  }
  const direct = health.checks.get('DIRECT')?.delay
  const reasons = {
    core: tr('Mihomo API unavailable', 'API Mihomo недоступен'),
    mode: tr('TUN or Rule mode disabled', 'Выключен TUN или режим правил'),
    direct: tr('Direct HTTPS check failed', 'Не прошла прямая проверка HTTPS'),
    server: tr('Failed VPN HTTPS checks', 'Проверки HTTPS через VPN не прошли'),
    refresh: tr(
      'Could not update country pools',
      'Не удалось обновить список серверов страны',
    ),
  }
  async function recover() {
    setBusy(true)
    try {
      await mutate(restartCore, { id: 'restart-core', errorNotice: false })
    } catch {
      setError(
        tr('Could not restart Mihomo', 'Не удалось перезапустить Mihomo'),
      )
    } finally {
      setBusy(false)
      health.check()
    }
  }
  const labels = {
    off: tr('Off', 'Выключено'),
    missing: tr('Unavailable', 'Недоступно'),
    unknown: tr('No route data', 'Нет данных о маршруте'),
    idle: tr('Not running', 'Не запущено'),
    checking: tr('Checking', 'Проверка'),
    unstable: tr('Check route', 'Проверьте маршрут'),
    ok: tr('Verified', 'Проверено'),
    pending: tr('Unsaved', 'Не сохранено'),
  }
  const rows = s.apps
    .map((a) => {
      const group = 'AR-' + a.id
      const target = health.groups.get(group) ?? ''
      const probe = health.checks.get(target)
      const stats = collectStats(a.paths, connections, group, [target])
      stats.total = health.totals.get(a.id) ?? 0
      const status: keyof typeof labels =
        s !== saved
          ? 'pending'
          : !s.active || !a.enabled
            ? 'off'
            : health.core === undefined
              ? 'checking'
              : health.core === null
                ? 'missing'
                : !health.core?.tun || !health.core.rule
                  ? 'unstable'
                  : health.checking
                    ? 'checking'
                    : target === 'DIRECT'
                      ? 'unstable'
                      : !target ||
                          !catalog.includes(target) ||
                          probe?.delay === 0
                        ? 'missing'
                        : stats.mismatch
                          ? 'unstable'
                          : !stats.matches.length &&
                              programs?.length &&
                              a.paths.every(
                                (p) => index.get(pathKey(p))?.running === false,
                              )
                            ? 'idle'
                            : !stats.matches.length || !probe
                              ? 'unknown'
                              : probe.delay > 1000
                                ? 'unstable'
                                : 'ok'
      return { a, stats, status, probe, target }
    })
    .filter(
      ({ a, status }) =>
        (!country || country === a.country) &&
        (!filter || status === filter) &&
        [a.name, ...a.paths].some((v) =>
          v.toLowerCase().includes(search.toLowerCase()),
        ),
    )
    .sort((a, b) =>
      sort === 'traffic'
        ? b.stats.total - a.stats.total
        : sort === 'status'
          ? a.status.localeCompare(b.status)
          : a.a.name.localeCompare(b.a.name),
    )
  const addLabel = tr('Add application', 'Добавить приложение')
  const searchLabel = tr('Search by name or path', 'Поиск по названию или пути')
  const disabled =
    (s.active && s.mode === 'all' && !s.defaultServer) ||
    s.apps.some(
      (a) =>
        a.enabled &&
        ((!a.server && (!a.country || a.country === '??')) ||
          (a.policy === 'backup' && !a.backup)),
    )
  return (
    <BasePage
      title={title}
      header={
        <Button
          variant="contained"
          disabled={busy || s === saved || disabled}
          onClick={() => void apply()}
        >
          {tr('Apply', 'Применить')}
        </Button>
      }
      contentStyle={{ overflowY: 'auto', padding: 12 }}
    >
      <Stack spacing={1.5} sx={{ pointerEvents: busy ? 'none' : undefined }}>
        {disabled && (
          <Alert severity="warning">
            {tr(
              'Choose a server or a country for each enabled app and specify any required backup.',
              'Выберите страну или сервер для каждого включённого приложения и укажите резервный сервер, если он необходим.',
            )}
          </Alert>
        )}
        {error && (
          <Alert severity="error" onClose={() => setError('')}>
            {error}
          </Alert>
        )}
        <Paper variant="outlined" sx={{ p: 1.5 }}>
          <Box sx={row}>
            <FormControlLabel
              label={tr('Routing', 'Маршрутизация')}
              control={
                <Switch
                  checked={s.active}
                  onChange={(_, active) => patch({ active })}
                />
              }
            />
            <TextField
              size="small"
              select
              value={s.mode}
              onChange={(e) =>
                patch({ mode: e.target.value as RouteSettings['mode'] })
              }
            >
              <MenuItem value="selected">
                {tr('Other apps direct', 'Остальные напрямую')}
              </MenuItem>
              <MenuItem value="all">
                {tr('Other apps via VPN', 'Остальные через VPN')}
              </MenuItem>
              <MenuItem value="custom">
                {tr('Keep profile rules', 'Сохранить правила профиля')}
              </MenuItem>
            </TextField>
            {s.mode === 'all' &&
              picker(
                tr('Default server', 'Основной сервер'),
                s.defaultServer,
                (defaultServer) => patch({ defaultServer }),
              )}
          </Box>
          <Box sx={row}>
            <Chip
              size="small"
              label={
                'Mihomo ' +
                (health.core === undefined ? '…' : health.core ? '✓' : '×')
              }
              color={
                health.core
                  ? 'success'
                  : health.core === null
                    ? 'error'
                    : 'default'
              }
            />
            <Chip
              size="small"
              label={
                'TUN ' + (!health.core ? '—' : health.core.tun ? 'ON' : 'OFF')
              }
              color={health.core?.tun ? 'success' : 'default'}
            />
            <Chip
              size="small"
              label={
                'DIRECT ' +
                (direct === undefined
                  ? '—'
                  : direct === 0
                    ? '×'
                    : direct + ' ms')
              }
            />
            <Button
              size="small"
              disabled={health.checking}
              onClick={health.check}
            >
              {tr('Check HTTPS', 'Проверить HTTPS')}
            </Button>
            <TextField
              size="small"
              select
              value={s.interval}
              onChange={(e) => patch({ interval: Number(e.target.value) })}
            >
              {[15, 20, 25, 30].map((v) => (
                <MenuItem key={v} value={v}>
                  {v} {tr('s', 'с')}
                </MenuItem>
              ))}
            </TextField>
          </Box>
          {health.core === null && (
            <Alert
              severity="error"
              action={
                <Button
                  disabled={busy || health.checking}
                  onClick={() => void recover()}
                >
                  {tr('Restart core', 'Перезапустить ядро')}
                </Button>
              }
            >
              {tr(
                'Mihomo did not respond. Traffic may bypass VPN.',
                'Mihomo не отвечает. Трафик может идти в обход VPN.',
              )}
            </Alert>
          )}
          {health.history.length > 0 && (
            <details>
              <summary>{tr('Failed checks', 'Ошибки проверок')}</summary>
              {health.history.map(({ time, reason, count }) => (
                <div key={time + '-' + reason}>
                  {new Date(time).toLocaleString()} · {reasons[reason]}{' '}
                  {count > 1 ? ' × ' + count : ''}
                </div>
              ))}
            </details>
          )}
          {s.active &&
            health.core &&
            (!health.core.tun || !health.core.rule) && (
              <Alert severity="warning">
                {tr(
                  'Enable TUN and Rule mode for process routing.',
                  'Для маршрутизации включите TUN и режим правил.',
                )}
              </Alert>
            )}
        </Paper>
        <Box sx={row}>
          <Button
            variant="outlined"
            startIcon={<Add />}
            onClick={() => {
              setQuery('')
              setDialog('')
            }}
          >
            {addLabel}
          </Button>
          {[true, false].map((enabled) => (
            <Button
              key={String(enabled)}
              disabled={!rows.length}
              onClick={() =>
                patch({
                  apps: s.apps.map((a) =>
                    rows.some((r) => r.a === a) ? { ...a, enabled } : a,
                  ),
                })
              }
            >
              {enabled
                ? tr('Enable shown', 'Включить видимые')
                : tr('Disable shown', 'Отключить видимые')}
            </Button>
          ))}
        </Box>
        <Box sx={row}>
          <TextField
            size="small"
            placeholder={searchLabel}
            sx={{ flex: 1, minWidth: 150 }}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {region(country, setCountry)}
          <TextField
            select
            size="small"
            value={filter}
            slotProps={{ select: { displayEmpty: true } }}
            onChange={(e) => setFilter(e.target.value)}
          >
            <MenuItem value="">{tr('All states', 'Все статусы')}</MenuItem>
            {Object.entries(labels).map(([v, text]) => (
              <MenuItem key={v} value={v}>
                {text}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            select
            size="small"
            value={sort}
            onChange={(e) => setSort(e.target.value)}
          >
            <MenuItem value="name">{tr('Name', 'Имя')}</MenuItem>
            <MenuItem value="traffic">{tr('Traffic', 'Трафик')}</MenuItem>
            <MenuItem value="status">{tr('Status', 'Статус')}</MenuItem>
          </TextField>
        </Box>
        <Typography variant="caption" color="text.secondary">
          {tr(
            'Country is inferred from server names. Totals cover traffic observed while routing is active. VPN off sends listed apps directly.',
            'Страна определена по названию сервера. Объём учитывает замеченный трафик при включённой маршрутизации. При выключенном VPN приложение идёт напрямую.',
          )}
        </Typography>
        {rows.map(({ a, stats, status, probe, target }) => (
          <Paper key={a.id} variant="outlined" sx={{ p: 1.5 }}>
            <Box sx={row}>
              <Avatar
                src={index.get(pathKey(a.paths[0]))?.icon}
                sx={{ width: 28, height: 28 }}
              >
                <Apps />
              </Avatar>
              <Typography sx={{ fontWeight: 600 }}>{a.name}</Typography>
              <Switch
                size="small"
                checked={a.enabled}
                onChange={(_, enabled) => edit(a, { enabled })}
              />
              <Chip
                size="small"
                label={labels[status]}
                color={
                  status === 'ok'
                    ? 'success'
                    : status === 'unstable'
                      ? 'warning'
                      : status === 'missing'
                        ? 'error'
                        : 'default'
                }
              />
              <Typography variant="caption">
                {probe?.delay ? probe.delay + ' ms · ' : ''}↓{' '}
                {traffic(stats.download)}/s ↑ {traffic(stats.upload)}/s ·{' '}
                {traffic(stats.total)}
              </Typography>
              <Box sx={{ flex: 1 }} />
              <IconButton
                title={tr('Settings', 'Настройки')}
                onClick={() => setDetails(details === a.id ? '' : a.id)}
              >
                <SettingsOutlined />
              </IconButton>
              <IconButton
                title={tr('Remove', 'Удалить')}
                onClick={() => patch({ apps: s.apps.filter((b) => b !== a) })}
              >
                <DeleteOutlined />
              </IconButton>
            </Box>
            <Box sx={row}>
              {region(a.country, (code) =>
                edit(a, { country: code, server: '', members: [] }),
              )}
              {picker(
                tr('Server', 'Сервер'),
                a.server,
                (server) =>
                  edit(a, {
                    server,
                    country: regions.get(server) ?? a.country,
                  }),
                catalog.filter(
                  (n) => !a.country || regions.get(n) === a.country,
                ),
                !!a.country && a.country !== '??',
              )}
              <IconButton
                title={tr('Favorite', 'Избранное')}
                disabled={!a.server}
                onClick={() =>
                  patch({
                    favorites: s.favorites.includes(a.server)
                      ? s.favorites.filter((v) => v !== a.server)
                      : [a.server, ...s.favorites],
                  })
                }
              >
                {s.favorites.includes(a.server) ? (
                  <Star color="warning" />
                ) : (
                  <StarBorder />
                )}
              </IconButton>
            </Box>
            {details === a.id && (
              <Stack spacing={1} sx={{ mt: 1 }}>
                <Box sx={row}>
                  <TextField
                    select
                    size="small"
                    label={tr('If unavailable', 'При сбое')}
                    value={a.policy}
                    onChange={(e) =>
                      edit(a, { policy: e.target.value as AppRoute['policy'] })
                    }
                  >
                    <MenuItem value="block">
                      {tr('Block', 'Блокировать')}
                    </MenuItem>
                    <MenuItem
                      value="country"
                      disabled={!a.country || a.country === '??'}
                    >
                      {tr('Same country', 'Та же страна')}
                    </MenuItem>
                    <MenuItem value="backup">
                      {tr('Backup', 'Резервный сервер')}
                    </MenuItem>
                    <MenuItem value="direct">
                      {tr('Allow direct', 'Разрешить напрямую')}
                    </MenuItem>
                  </TextField>
                  {a.policy === 'backup' &&
                    picker(tr('Backup', 'Резерв'), a.backup, (backup) =>
                      edit(a, { backup }),
                    )}
                </Box>
                {a.paths.map((path) => (
                  <Box sx={row} key={path}>
                    <Typography
                      sx={{ overflowWrap: 'anywhere' }}
                      variant="caption"
                    >
                      {path}
                    </Typography>
                    {a.paths.length > 1 && (
                      <IconButton
                        size="small"
                        onClick={() =>
                          edit(a, { paths: a.paths.filter((p) => p !== path) })
                        }
                      >
                        <Close />
                      </IconButton>
                    )}
                  </Box>
                ))}
                <Box sx={row}>
                  <Button
                    onClick={() => {
                      setQuery('')
                      setDialog(a.id)
                    }}
                  >
                    {tr('Add helper', 'Добавить процесс')}
                  </Button>
                  <Button
                    disabled={!stats.matches.length}
                    onClick={() =>
                      void mutate(
                        () =>
                          Promise.all(
                            stats.matches.map((c) => closeConnection(c.id)),
                          ),
                        { id: 'connections' },
                      ).catch(() => {})
                    }
                  >
                    {tr('Close connections', 'Закрыть соединения')} (
                    {stats.matches.length})
                  </Button>
                </Box>
                {s.active && s === saved && health.core?.rule && (
                  <ExitCheck key={a.id + target} id={a.id} ru={ru} />
                )}
                <Typography variant="caption">
                  {target} · {tr('Last HTTPS success', 'Последний успех HTTPS')}{' '}
                  {probe?.last ?? '—'} · × {probe?.failures ?? 0}
                </Typography>
                {Array.from(
                  new Set(stats.matches.map((c) => c.chains.join(' ← '))),
                ).map((chain) => (
                  <Typography variant="caption" key={chain}>
                    {chain}
                  </Typography>
                ))}
              </Stack>
            )}
          </Paper>
        ))}
      </Stack>
      <Dialog
        open={dialog !== undefined}
        onClose={() => setDialog(undefined)}
        fullWidth
      >
        <DialogTitle>{addLabel}</DialogTitle>
        <DialogContent>
          <TextField
            fullWidth
            autoFocus
            size="small"
            placeholder={searchLabel}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <Button
            onClick={async () => {
              const path = await open({
                filters: [{ name: 'Windows', extensions: ['exe'] }],
              })
              if (path)
                add({ name: path.split('\\').pop()!, path, running: false })
            }}
          >
            {tr('Browse for EXE', 'Выбрать EXE')}
          </Button>
          {error && (
            <Alert severity="warning" onClose={() => setError('')}>
              {error}
            </Alert>
          )}
          {!programs ? (
            <CircularProgress />
          ) : (
            programs
              .filter(
                (p) =>
                  !used.has(pathKey(p.path)) &&
                  (p.name + ' ' + p.path)
                    .toLowerCase()
                    .includes(query.toLowerCase()),
              )
              .sort((a, b) => Number(!!isHelper(b)) - Number(!!isHelper(a)))
              .map((p) => (
                <ListItemButton key={p.path} onClick={() => add(p)}>
                  <Avatar src={p.icon} sx={{ mr: 1 }}>
                    <Apps />
                  </Avatar>
                  <Box sx={{ minWidth: 0 }}>
                    {p.name} {p.running ? '●' : ''}{' '}
                    {isHelper(p) ? tr('Child process', 'Дочерний процесс') : ''}
                    <Typography
                      variant="body2"
                      color="text.secondary"
                      sx={{ overflowWrap: 'anywhere' }}
                    >
                      {p.path}
                    </Typography>
                  </Box>
                </ListItemButton>
              ))
          )}
        </DialogContent>
      </Dialog>
    </BasePage>
  )
}
