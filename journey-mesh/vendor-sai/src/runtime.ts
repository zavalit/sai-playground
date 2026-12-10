import { execFileSync } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { request } from 'node:https'
import { connect } from 'node:net'
import { join, relative, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { lineReader, runOwnedProcess } from '@journey-mesh/plugin/node'

export type Log = (line: string) => void
/** A development frontend served by the stack from a directory of the SAI checkout. */
export interface Frontend { origin: string; directory: string }
/** The Authorization Agent UI is part of every SAI development stack. */
export const authorizationUi: Frontend = { origin: 'https://ui.auth.docker', directory: 'ui/authorization' }
/** The example application of the SAI development stack; replaceable via `applications`. */
export const vuejectron: Frontend = { origin: 'https://vuejectron.docker', directory: 'examples/vuejectron' }

export interface StackOptions {
  root: string
  upstream: string
  /** Applications to wait for and warm besides the Authorization UI. Default: the stack's Vuejectron. */
  applications?: Frontend[]
  hostIp?: string
  caroot?: string
  project?: string
  envFile?: string
  signal?: AbortSignal
}
export interface RunOptions { cwd?: string; onLine?: Log; signal?: AbortSignal; timeoutMs?: number }
export const services = ['router', 'dns', 'postgresql', 'temporal-admin-tools', 'temporal',
  'temporal-create-namespace', 'garage', 'fuseki', 'auth', 'registry', 'data', 'worker', 'id', 'ui', 'vuejectron']

/** Shared infrastructure only; no browser state or scenario-specific policy. */
export function createSaiRuntime(options: StackOptions) {
  const { root, upstream } = options
  const hostIp = options.hostIp ?? '127.0.0.1'
  const caroot = () => options.caroot ?? execFileSync('mkcert', ['-CAROOT'], { encoding: 'utf8' }).trim()
  const certificate = join(upstream, 'environments/dev/traefik/certs/cert.pem')
  const applications = options.applications ?? [vuejectron]
  const override = join(root, 'compose.override.yaml')
  const composeFiles = [join(upstream, 'docker-compose.yaml'), ...(existsSync(override) ? [override] : [])]
  const composeArgs = ['compose', '--project-directory', upstream,
    ...(options.envFile ? ['--env-file', options.envFile] : []),
    ...(options.project ? ['--project-name', options.project] : []), ...composeFiles.flatMap(file => ['-f', file])]

  async function run(file: string, args: string[], settings: RunOptions = {}): Promise<string> {
    const lines = lineReader(settings.onLine ?? (() => {}))
    try {
      return await runOwnedProcess(file, args, {
        cwd: settings.cwd ?? root, env: { ...process.env, CAROOT: caroot(), HUSKY: '0' },
        signal: settings.signal ?? options.signal, timeoutMs: settings.timeoutMs ?? 20 * 60_000,
        stdoutOnly: true, onOutput: chunk => lines.write(chunk),
      })
    } finally { lines.flush() }
  }
  const compose = (args: string[], onLine?: Log, signal?: AbortSignal) => run('docker', [...composeArgs, ...args], { onLine, signal })
  const upstreamNode = (args: string[], onLine?: Log) => run(process.execPath, args, { cwd: upstream, onLine })

  function checkSetup(): void {
    const missing = ['package.json', 'node_modules', 'packages/components/dist/workers/main.js',
      'ui/authorization/node_modules', 'examples/vuejectron/node_modules', 'services/id/node_modules',
      'environments/dev/traefik/certs/cert.pem'].filter(path => !existsSync(join(upstream, path)))
    if (missing.length) throw new Error(`setup incomplete (${missing.join(', ')}): run pnpm setup`)
    execFileSync('docker', ['info'], { stdio: 'ignore' })
  }

  function traefikSpki(): string {
    const cert = new X509Certificate(readFileSync(certificate))
    return createHash('sha256').update(cert.publicKey.export({ type: 'spki', format: 'der' })).digest('base64')
  }

  function get(url: string, accept?: string, cookie?: string): Promise<{ status: number; body: string; location?: string }> {
    const target = new URL(url)
    return new Promise((resolve, reject) => {
      const req = request({ host: hostIp, port: 443, servername: target.hostname,
        path: target.pathname + target.search, headers: { host: target.hostname, ...(accept ? { accept } : {}), ...(cookie ? { cookie } : {}) },
        ca: readFileSync(join(caroot(), 'rootCA.pem')), timeout: 10_000, signal: options.signal }, res => {
        // Probes include long-lived event streams: do not wait for their body.
        if (!accept) { resolve({ status: res.statusCode ?? 500, body: '' }); req.destroy(); return }
        let body = ''
        res.setEncoding('utf8')
        res.on('data', chunk => { body += chunk })
        res.on('end', () => resolve({ status: res.statusCode ?? 500, body, location: res.headers.location }))
        res.on('error', reject)
      })
      req.on('timeout', () => req.destroy(new Error(`timeout fetching ${target.origin}${target.pathname}`)))
      req.on('error', reject)
      req.end()
    })
  }
  const probe = (url: string, cookie?: string) => get(url, undefined, cookie).then(r => r.status, () => undefined)
  async function fetchText(url: string, accept: string, hops = 3): Promise<string> {
    const r = await get(url, accept)
    return r.status >= 300 && r.status < 400 && r.location && hops > 0
      ? fetchText(new URL(r.location, url).href, accept, hops - 1) : r.body
  }

  async function until(what: string, check: () => Promise<boolean>, timeoutMs: number) {
    const deadline = Date.now() + timeoutMs
    while (!(await check())) {
      options.signal?.throwIfAborted()
      if (Date.now() > deadline) throw new Error(`${what} not ready after ${timeoutMs / 1000}s`)
      await delay(1000, undefined, { signal: options.signal })
    }
  }
  const portOpen = (port: number): Promise<boolean> => new Promise(resolve => {
    const socket = connect({ host: hostIp, port, timeout: 2000 })
    const done = (open: boolean) => { socket.destroy(); resolve(open) }
    socket.once('connect', () => done(true)); socket.once('timeout', () => done(false)); socket.once('error', () => done(false))
  })
  async function waitReady(timeoutMs = 360_000): Promise<void> {
    await until('Temporal', () => portOpen(7233), timeoutMs)
    await until('Garage', () => portOpen(3903), timeoutMs)
    await until('Fuseki', async () => (await fetch('http://localhost:3030/$/ping', { signal: AbortSignal.timeout(5000) }).catch(() => undefined))?.ok ?? false, timeoutMs)
    for (const url of ['https://auth.docker/.well-known/openid-configuration', 'https://reg.docker/',
      'https://alice.id.docker', authorizationUi.origin, ...applications.map(app => app.origin)]) {
      await until(url, async () => ((await probe(url)) ?? 500) < 500, timeoutMs)
    }
  }
  async function stackRunning(): Promise<boolean> {
    const running = new Set((await compose(['ps', '--status', 'running', '--services'])).split('\n'))
    return ['router', 'auth', 'registry', 'data', 'worker', 'id', 'fuseki', 'ui', 'vuejectron'].every(s => running.has(s))
  }
  async function isSeeded(cookie: string): Promise<boolean> {
    const response = await fetch('http://localhost:3030/reg-alice/sparql', { method: 'POST',
      headers: { 'content-type': 'application/sparql-query', accept: 'application/sparql-results+json' },
      body: 'ASK { GRAPH ?g { ?s ?p ?o } }', signal: AbortSignal.timeout(5000) }).catch(() => undefined)
    return !!response?.ok && !!(await response.json() as { boolean?: boolean }).boolean &&
      await probe('https://auth.docker/.sai/events', `css-account=${cookie}`) === 200
  }
  async function temporalIdle(quietMs: number, since?: Date): Promise<boolean> {
    return (await upstreamNode(['test/temporal-idle.ts', String(quietMs), ...(since ? [since.toISOString()] : [])])).includes('activity')
  }
  async function seed(log: Log): Promise<void> {
    await waitReady()
    for (let attempt = 1; attempt <= 6; attempt++) {
      await temporalIdle(0)
      const since = new Date()
      const out = await upstreamNode(['packages/repl/cmd.ts', '--', 'seed-env'], log)
      if (!out.includes('Data seeded successfully')) throw new Error('seed-env did not report success')
      if (!(await temporalIdle(1000, since))) return
      log(`workflows started after seed ${attempt}/6; seeding again`)
    }
    throw new Error('the fixture did not settle')
  }
  async function resetWorld(log: Log): Promise<void> {
    await seed(log)
    await compose(['restart', 'auth', 'registry', 'data', 'worker', 'id'], log)
    await waitReady()
    await temporalIdle(1000)
  }
  /**
   * Vite discovers Vuetify dependencies while transforming lazy Vue modules.
   * A cold optimization can reload an OAuth callback after its code was used.
   * Transform the frontend assets before handing the stack to any browser.
   * This performs no application interaction and changes no source or fixture.
   */
  async function warmFrontendAssets(log: Log): Promise<void> {
    for (const { directory, origin } of [...applications, authorizationUi]) {
      const base = join(upstream, directory)
      const assets: string[] = []
      async function walk(path: string): Promise<void> {
        for (const entry of await readdir(path, { withFileTypes: true })) {
          const file = join(path, entry.name)
          if (entry.isDirectory()) await walk(file)
          else if (/\.(vue|ts)$/.test(file) && !file.endsWith('.d.ts')) assets.push(file)
        }
      }
      await walk(join(base, 'src'))
      for (const file of assets.sort()) {
        const path = relative(base, file).split(sep).join('/')
        const response = await get(`${origin}/${path}`, 'application/javascript')
        if (response.status !== 200) throw new Error(`Frontend warming failed: ${origin}/${path} returned ${response.status}`)
      }
      let previous = '', changedAt = Date.now()
      await until(`${origin} dependency optimization`, async () => {
        const metadata = await readFile(join(base, 'node_modules/.vite/deps/_metadata.json'), 'utf8').catch(() => '')
        if (!metadata || metadata !== previous) { previous = metadata; changedAt = Date.now(); return false }
        return Date.now() - changedAt >= 2000
      }, 60_000)
      log(`frontend assets warmed: ${origin}`)
    }
  }
  const hostUser = (): string[] => process.getuid && process.getgid ? ['--user', `${process.getuid()}:${process.getgid()}`] : []
  /**
   * Compose services run as root and write into the bind-mounted checkout
   * (Vite dev-dist, .vite, node_modules). Hand ownership back to the host user
   * so the managed checkout can be deleted. Scoped strictly to `upstream`.
   */
  async function reclaimOwnership(log?: Log): Promise<void> {
    if (!process.getuid || !process.getgid || process.platform === 'win32') return
    await run('docker', ['run', '--rm', '-v', `${upstream}:/sai`, 'node:26-slim',
      'chown', '-R', `${process.getuid()}:${process.getgid()}`, '/sai'], { onLine: log })
  }
  async function setup(log: Log): Promise<void> {
    await mkdir(caroot(), { recursive: true })
    await run('npm', ['ci', '--no-audit', '--no-fund'], { cwd: upstream, onLine: log })
    await run('npx', ['--no-install', 'turbo', 'run', 'build', '--filter=./packages/*'], { cwd: upstream, onLine: log })
    for (const dir of [authorizationUi.directory, ...applications.map(app => app.directory), 'services/id']) {
      // Run as the host user so the bind-mounted checkout is not root-owned on native Linux.
      await run('docker', ['run', '--rm', ...hostUser(), '-e', 'HUSKY=0', '-e', 'HOME=/tmp', '-e', 'npm_config_cache=/tmp/npm-cache',
        '-v', `${upstream}:/sai`, '-w', `/sai/${dir}`,
        'node:26-slim', 'npm', 'ci', '--no-audit', '--no-fund', '--loglevel=error'], { onLine: log })
    }
    const domains = readFileSync(join(upstream, '.env'), 'utf8').match(/^TLS_DOMAINS="?([^"\n]+)"?$/m)?.[1]?.split(/\s+/)
    if (!domains?.length) throw new Error('TLS_DOMAINS missing in upstream .env')
    const certs = join(upstream, 'environments/dev/traefik/certs')
    await mkdir(certs, { recursive: true })
    await run('mkcert', ['-key-file', join(certs, 'key.pem'), '-cert-file', certificate, ...domains], { onLine: log })
  }
  return { run, compose, upstreamNode, checkSetup, traefikSpki, probe, fetchText, waitReady,
    stackRunning, isSeeded, temporalIdle, seed, resetWorld, setup, warmFrontendAssets, composeFiles, reclaimOwnership }
}
