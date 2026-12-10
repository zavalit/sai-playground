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
import { createSaiRuntime, services } from './runtime.js'

type Settings = { root: string; directory: string; httpDirectory: string }
export function validateRuntimeDirectories(settings: Settings): void {
  for (const path of [settings.directory, settings.httpDirectory]) {
    const child = relative(join(settings.root, '.runtime'), path)
    if (!child || child.startsWith('..') || isAbsolute(child)) throw new Error('Managed SAI directories must be children of the playground .runtime directory')
  }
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
    const runtime = createSaiRuntime({ root: settings.root, upstream, caroot, project, envFile, signal })
    const lock = join(settings.root, '.runtime/sai.lock')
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
        signal: AbortSignal.timeout(120_000) })
      await cleanupManaged(async () => {
        const files = await readdir(settings.httpDirectory).catch(() => [] as string[])
        for (const file of files.filter(file => /^traffic\.[a-f0-9]+\.har$/.test(file)).sort()) {
          const data = normalizeHar(JSON.parse(await readFile(join(settings.httpDirectory, file), 'utf8')))
          await context.artifacts.write({ name: file.replace(/\.har$/, '.http.json'), data: JSON.stringify(data),
            contentType: 'application/json', format: 'sai-playground/http/v1' })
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
          if (locked) { await rm(lock, { recursive: true }); locked = false }
        }
      })
    })
    try {
      await mkdir(join(settings.root, '.runtime'), { recursive: true })
      try { await mkdir(lock); locked = true } catch (error) {
        throw new Error('A managed SAI run owns .runtime/sai.lock; finish or inspect that run before starting another', { cause: error })
      }
      await writeFile(join(lock, 'owner.json'), JSON.stringify({ project, pid: process.pid }))
      const containers = (await runtime.run('docker', ['ps', '-a', '--format', '{{.Names}}'])).split('\n')
      const conflicts = containers.filter(name => fixedNames.includes(name))
      if (conflicts.length) throw new Error(`SAI containers already exist: ${conflicts.join(', ')}; the interactive stack will not be changed`)
      await assertPortsAvailable()
      await mkdir(dirname(settings.directory), { recursive: true })
      await mkdir(settings.directory)
      ownedDirectory = true
      await mkdir(settings.httpDirectory, { recursive: true })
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
      await runtime.resetWorld(log)
      stage('warming frontend modules before OAuth navigation')
      await runtime.warmFrontendAssets(log)
      stage('ready')
      return { outputs: { stack, identity: source.identity }, provenance: { ...source.identity },
        access: ['https://vuejectron.docker'], release }
    } catch (error) {
      if (locked) {
        try { await release() } catch (cleanup) { throw new AggregateError([error, cleanup], 'SAI startup and cleanup failed') }
      }
      throw error
    }
  } }
}

export const journeyMeshPlugin = defineServicePlugin({
  kind: 'service', inputs: { source: sourceCheckoutContract }, outputs: { stack: composeStackContract, identity: sourceIdentityContract },
  parse(options, context): Settings {
    knownOptions(options, ['root', 'directory', 'httpDirectory'])
    const settings = { root: context.resolvePath(requiredString(options.root, 'root')),
      directory: context.resolvePath(requiredString(options.directory, 'directory')),
      httpDirectory: context.resolvePath(requiredString(options.httpDirectory, 'httpDirectory')) }
    validateRuntimeDirectories(settings)
    return settings
  },
  create: (settings, context, { inputs }) => saiStack(settings, inputs.source, context),
})
