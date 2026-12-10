import { randomUUID } from 'node:crypto'
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { connect, createServer } from 'node:net'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { defineServicePlugin, knownOptions, requiredString, sourceCheckoutContract,
  sourceIdentityContract, type JourneyPluginContext, type ManagedService, type SourceCheckout } from '@journey-mesh/plugin'
import { releaseOnce } from '@journey-mesh/plugin/node'
import { composeStackContract, type ComposeStack } from '@journey-mesh/service-docker/compose'
import { composeLifecycle } from '@journey-mesh/service-docker/observations'
import { normalizeHar } from './evidence.js'
import { authorizationUi, createSaiRuntime, services, vuejectron, type Frontend } from '@sai-playground/sai-runtime'

/**
 * `fixtures: none` (default) starts SAI and leaves the data alone.
 * `fixtures: seed` explicitly resets the world with the SAI development seed.
 */
type Settings = { root: string; directory: string; httpDirectory?: string; fixtures: 'none' | 'seed'; applications: Frontend[] }
export function validateRuntimeDirectories(settings: Pick<Settings, 'root' | 'directory' | 'httpDirectory'>): void {
  for (const path of [settings.directory, ...(settings.httpDirectory ? [settings.httpDirectory] : [])]) {
    const child = relative(join(settings.root, '.runtime'), path)
    if (!child || child.startsWith('..') || isAbsolute(child)) throw new Error('Managed SAI directories must be children of the playground .runtime directory')
  }
}
/** The owned workspace may never contain the Git service's checkout cache. */
export function assertSourceNotOwned(settings: Pick<Settings, 'directory' | 'httpDirectory'>, source: string): void {
  for (const owned of [settings.directory, ...(settings.httpDirectory ? [settings.httpDirectory] : [])]) {
    const path = relative(owned, source)
    if (!path || (!path.startsWith('..') && !isAbsolute(path))) throw new Error('The managed SAI workspace must not contain the source checkout')
  }
}

/** One managed deployment at a time: the lock protects fixed container names and host ports. */
export async function acquireRuntimeLock(runtimeDirectory: string, owner: object): Promise<() => Promise<void>> {
  await mkdir(runtimeDirectory, { recursive: true })
  const lock = join(runtimeDirectory, 'sai.lock')
  try { await mkdir(lock) } catch (error) {
    throw new Error('A managed SAI run owns .runtime/sai.lock; finish or inspect that run before starting another', { cause: error })
  }
  try { await writeFile(join(lock, 'owner.json'), JSON.stringify(owner)) } catch (error) { await rm(lock, { recursive: true }); throw error }
  return () => rm(lock, { recursive: true })
}

const fixedNames = [...services, 'dnsmasq']
const ports = [80, 443, 3030, 5432, 7233, 3900, 3901, 3902, 3903, 9229, 9230, 9231, 9235, 9236]

export async function assertPortsAvailable(checkedPorts = ports): Promise<void> {
  // Binding privileged host ports itself is forbidden on some macOS setups;
  // Docker's privileged port helper publishes them. Probe listeners instead.
  for (const port of checkedPorts) await new Promise<void>((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port, timeout: 2000 })
    socket.once('connect', () => { socket.destroy(); reject(new Error(`SAI port ${port} is occupied; stop the conflicting stack first`)) })
    socket.once('timeout', () => { socket.destroy(); reject(new Error(`Cannot establish whether SAI port ${port} is free`)) })
    socket.once('error', error => (error as NodeJS.ErrnoException).code === 'ECONNREFUSED' ? resolve() : reject(error))
  })
  // Docker publishes on 0.0.0.0; a listener bound elsewhere is invisible to the loopback probe.
  for (const port of checkedPorts) await new Promise<void>((resolve, reject) => {
    const server = createServer()
    server.once('error', error => {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EADDRINUSE') reject(new Error(`SAI port ${port} is already bound on 0.0.0.0; stop the conflicting service first`))
      else resolve() // EACCES etc.: privileged binding is not testable here; the loopback probe stands
    })
    // 80/443 are published on loopback only (see compose.override.yaml)
    server.listen({ host: [80, 443].includes(port) ? '127.0.0.1' : '0.0.0.0', port, exclusive: true }, () => server.close(() => resolve()))
  })
}

/** Capture errors never skip disposal; cleanup uses its own cancellation budget. */
export async function cleanupManaged(capture: () => Promise<void>, stop: () => Promise<void>): Promise<void> {
  const errors: unknown[] = []
  try { await capture() } catch (error) { errors.push(error) }
  try { await stop() } catch (error) { errors.push(error) }
  if (errors.length) {
    for (const error of errors) console.error('[sai] cleanup error:', error)
    throw new AggregateError(errors, 'SAI diagnostics or cleanup failed')
  }
}

export function saiStack(settings: Settings, source: SourceCheckout, context: JourneyPluginContext): ManagedService {
  validateRuntimeDirectories(settings)
  return { name: '@sai-playground/vendor-sai/stack', async acquire({ signal }) {
    if (Number(process.versions.node.split('.')[0]) < 26) throw new Error('SAI requires Node 26')
    const upstream = join(settings.directory, 'checkout')
    const caroot = join(settings.directory, 'ca')
    const envFile = join(settings.directory, 'stack.env')
    const project = `sai-mesh-${randomUUID()}`
    const runtime = createSaiRuntime({ root: settings.root, upstream, caroot, project, envFile, signal, applications: settings.applications })
    let unlock: (() => Promise<void>) | undefined
    const lines: string[] = []
    const log = (line: string) => { lines.push(line); if (lines.length > 2000) lines.shift() }
    const stage = (line: string) => { log(line); console.log(`[sai] ${line}`) }
    let locked = false
    let allocated = false
    let ownedDirectory = false
    let engine = ''
    const stack: ComposeStack = { project, composeFiles: runtime.composeFiles, envFile, services }
    const resource = { ...stack, id: project, directory: upstream, environment: { CAROOT: caroot } }
    const release = releaseOnce(async () => {
      const cleanupRuntime = createSaiRuntime({ root: settings.root, upstream, caroot, project, envFile,
        signal: AbortSignal.timeout(120_000), applications: settings.applications })
      await cleanupManaged(async () => {
        if (settings.httpDirectory) {
          const files = await readdir(settings.httpDirectory).catch(() => [] as string[])
          for (const file of files.filter(file => /^traffic\.[a-f0-9]+\.har$/.test(file)).sort()) {
            const data = normalizeHar(JSON.parse(await readFile(join(settings.httpDirectory, file), 'utf8')))
            await context.artifacts.write({ name: file.replace(/\.har$/, '.http.json'), data: JSON.stringify(data),
              contentType: 'application/json', format: 'sai-playground/http/v1' })
          }
        }
        if (allocated) await context.observations.publish(composeLifecycle, { phase: 'before-release', resource })
        await context.artifacts.write({ name: 'bootstrap.log', data: lines.join('\n'), contentType: 'text/plain' })
      }, async () => {
        if (allocated) {
          const current = (await cleanupRuntime.run('docker', ['info', '--format', '{{.ID}}'])).trim()
          if (current !== engine) throw new Error('Docker engine changed; refusing to dispose unverified resources')
          await cleanupRuntime.compose(['down', '--volumes', '--remove-orphans'], log)
        }
        try {
          if (ownedDirectory) {
            await cleanupRuntime.reclaimOwnership(log)
            await rm(settings.directory, { recursive: true, force: true })
          }
        } finally {
          // Raw HAR files hold credentials; only the sanitized projection survives.
          if (ownedDirectory && settings.httpDirectory) await rm(settings.httpDirectory, { recursive: true, force: true })
          if (locked) { await unlock?.(); locked = false }
        }
      })
    })
    try {
      assertSourceNotOwned(settings, source.directory)
      unlock = await acquireRuntimeLock(join(settings.root, '.runtime'), { project, pid: process.pid })
      locked = true
      const containers = (await runtime.run('docker', ['ps', '-a', '--format', '{{.Names}}'])).split('\n')
      const conflicts = containers.filter(name => fixedNames.includes(name))
      if (conflicts.length) throw new Error(`SAI containers already exist: ${conflicts.join(', ')}; the interactive stack will not be changed`)
      await assertPortsAvailable()
      await mkdir(dirname(settings.directory), { recursive: true })
      await mkdir(settings.directory)
      ownedDirectory = true
      if (settings.httpDirectory) await mkdir(settings.httpDirectory, { recursive: true })
      stage(`building ${source.identity.sourceSha}`)
      await cp(source.directory, upstream, { recursive: true, filter: path => !['.git', 'node_modules', '.profiles', '.turbo'].includes(basename(path)) })
      const sha = (await runtime.run('git', ['rev-parse', 'HEAD'], { cwd: source.directory })).trim()
      if (sha !== source.identity.sourceSha) throw new Error('Source checkout identity changed')
      await runtime.setup(log)
      await writeFile(envFile, `${await readFile(join(upstream, '.env'), 'utf8')}\nCAROOT=${caroot}\nCOMPOSE_PROJECT_NAME=${project}\n`, { mode: 0o600 })
      engine = (await runtime.run('docker', ['info', '--format', '{{.ID}}'])).trim()
      if (!engine) throw new Error('Cannot identify the Docker engine')
      allocated = true
      stage('starting the managed SAI stack')
      await context.observations.publish(composeLifecycle, { phase: 'allocated', resource })
      await assertPortsAvailable() // re-check: the build above is long
      await runtime.compose(['up', '-d', '--remove-orphans'], log)
      stage('waiting, seeding and draining Temporal')
      await runtime.waitReady()
      if (settings.fixtures === 'seed') await runtime.resetWorld(log)
      stage('warming frontend modules before OAuth navigation')
      await runtime.warmFrontendAssets(log)
      stage('ready')
      return { outputs: { stack, identity: source.identity }, provenance: { ...source.identity },
        access: [authorizationUi.origin, ...settings.applications.map(app => app.origin)], release }
    } catch (error) {
      if (locked) {
        try { await release() } catch (cleanup) { throw new AggregateError([error, cleanup], 'SAI startup and cleanup failed') }
      }
      throw error
    }
  } }
}

function parseApplications(value: unknown): Frontend[] {
  if (!Array.isArray(value)) throw new Error('applications must be a list of { origin, directory }')
  return value.map((item, index) => {
    const origin = new URL(requiredString(item?.origin, `applications[${index}].origin`))
    const directory = requiredString(item?.directory, `applications[${index}].directory`)
    if (origin.protocol !== 'https:' || isAbsolute(directory) || directory.split('/').includes('..')) throw new Error(`Invalid applications[${index}]`)
    return { origin: origin.origin, directory }
  })
}

export const journeyMeshPlugin = defineServicePlugin({
  kind: 'service', inputs: { source: sourceCheckoutContract }, outputs: { stack: composeStackContract, identity: sourceIdentityContract },
  parse(options, context): Settings {
    knownOptions(options, ['root', 'directory', 'httpDirectory', 'fixtures', 'applications'])
    const fixtures = options.fixtures ?? 'none'
    if (fixtures !== 'none' && fixtures !== 'seed') throw new Error('fixtures must be none or seed')
    const mode: Settings['fixtures'] = fixtures
    const applications = options.applications === undefined ? [vuejectron] : parseApplications(options.applications)
    const settings = { root: context.resolvePath(requiredString(options.root, 'root')),
      directory: context.resolvePath(requiredString(options.directory, 'directory')),
      ...(options.httpDirectory === undefined ? {} : { httpDirectory: context.resolvePath(requiredString(options.httpDirectory, 'httpDirectory')) }),
      fixtures: mode, applications }
    validateRuntimeDirectories(settings)
    return settings
  },
  create: (settings, context, { inputs }) => saiStack(settings, inputs.source, context),
})
