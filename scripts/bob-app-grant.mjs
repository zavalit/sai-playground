import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { access, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspectRun, revisions, verifyComparison } from './regression.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const job = join(root, 'jobs/bob-app-grant')
const mesh = join(job, 'bob-app-grant.mesh.yaml')
const [mode, ...args] = process.argv.slice(2)
const values = new Map()
for (let i = 0; i < args.length; i++) {
  const key = args[i]
  if (['--validate', '--verify-only'].includes(key)) values.set(key, true)
  else if (['--revision', '--output'].includes(key) && args[i + 1]) values.set(key, args[++i])
  else throw new Error(`Unknown or incomplete argument: ${key}`)
}
if (!['run', 'compare', 'matrix'].includes(mode)) throw new Error('Use pnpm check:bob or pnpm regression:bob')
if (Number(process.versions.node.split('.')[0]) < 26) throw new Error('Node 26 is required; run nvm use')
let interrupted = false
async function command(arguments_, env = process.env) {
  if (interrupted) throw new Error('Interrupted')
  const child = spawn(process.execPath, arguments_, { cwd: root, env, stdio: 'inherit' })
  const interrupt = signal => { interrupted = true; child.kill(signal) }
  const sigint = () => interrupt('SIGINT'), sigterm = () => interrupt('SIGTERM')
  process.on('SIGINT', sigint); process.on('SIGTERM', sigterm)
  try { return await new Promise((accept, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => accept(code ?? (signal ? 130 : 1)))
  }) } finally { process.off('SIGINT', sigint); process.off('SIGTERM', sigterm) }
}
const compile = await command(['node_modules/typescript/bin/tsc', '-p', 'journey-mesh/vendor-sai/tsconfig.json'])
if (compile !== 0) process.exit(compile)
const cast = JSON.parse(await readFile(join(root, 'actors.json'), 'utf8'))
const fingerprint = createHash('sha256')
for (const path of ['pnpm-lock.yaml', 'compose.override.yaml', 'jobs/bob-app-grant/bob-app-grant.mesh.yaml', 'jobs/bob-app-grant/bob-app-grant.ujg.yamlld', ...(await readdir(join(job, 'model'), { recursive: true })).filter(name => name.endsWith('.ujg.yamlld')).sort().map(name => `jobs/bob-app-grant/model/${name}`),
  ...['runtime', 'stack', 'evidence', 'web'].map(name => `journey-mesh/vendor-sai/src/${name}.ts`)]) fingerprint.update(await readFile(join(root, path)))
const fingerprintValue = fingerprint.digest('hex')

async function execute(sha, output) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('--revision must be a full 40-character commit SHA')
  const privateDir = join(root, '.runtime/bob', randomUUID())
  const env = { ...process.env, SAI_UPSTREAM_SHA: sha, SAI_RUN_DIR: privateDir,
    SAI_HTTP_DIR: join(privateDir, 'http'), SAI_BOB_EMAIL: cast.actors.bob.email, SAI_BOB_PASSWORD: cast.password }
  const cli = ['--import', 'tsx', 'node_modules/journey-mesh/bin/journey-mesh.mjs']
  if (values.has('--validate')) return command([...cli, 'validate', mesh], env)
  // Never reuse a previous record after a bootstrap/preflight failure.
  try { await access(output); throw new Error(`Output already exists: ${output}; choose a fresh --output directory`) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  try {
    return await command([...cli, 'test', mesh, '--output', output], env)
  } finally {
    const held = await access(join(root, '.runtime/sai.lock')).then(() => true, () => false)
    if (!held) await rm(privateDir, { recursive: true, force: true })
  }
}

if (mode === 'matrix') {
  const revision = revisions.find(item => item.id === values.get('--revision'))
  if (!revision || !values.has('--output')) throw new Error('matrix requires --revision <id> and --output <directory>')
  const directory = resolve(values.get('--output'))
  await mkdir(directory, { recursive: true })
  const output = join(directory, revision.id)
  const status = { sourceSha: revision.sha, fingerprint: fingerprintValue, exitCode: 1 }
  try {
    status.exitCode = await execute(revision.sha, output)
    Object.assign(status, await inspectRun(output, revision, status.exitCode))
    process.exitCode = status.exitCode
  } catch (error) {
    console.error(error)
    status.error = error.message
    status.errors = (error.errors ?? []).map(String)
    process.exitCode = 1
  }
  await writeFile(join(directory, `${revision.id}.status.json`), JSON.stringify(status, null, 2))
} else if (mode === 'run') {
  
  const sha = values.get('--revision') ?? revisions.find(r => r.id === 'fixed').sha
  const output = resolve(values.get('--output') ?? join(job, 'out', sha.slice(0, 8), randomUUID()))
  process.exitCode = await execute(sha, output)
} else {
  if (values.has('--revision') || values.has('--validate')) throw new Error('Comparison accepts only --output and --verify-only')
  if (values.has('--verify-only') && !values.has('--output')) throw new Error('--verify-only requires --output containing the three revision directories')
  const directory = resolve(values.get('--output') ?? join(job, 'out', `regression-${Date.now()}`))
  await mkdir(directory, { recursive: true })
  const results = []
  for (const revision of [...revisions].reverse()) {
    if (interrupted) break
    const output = join(directory, revision.id)
    const statusPath = join(directory, `${revision.id}.status.json`)
    try {
      let status
      if (values.has('--verify-only')) status = JSON.parse(await readFile(statusPath, 'utf8'))
      else {
        status = { sourceSha: revision.sha, fingerprint: fingerprintValue, exitCode: await execute(revision.sha, output) }
        await writeFile(statusPath, JSON.stringify(status, null, 2))
      }
      if (status.sourceSha !== revision.sha || status.fingerprint !== fingerprintValue) throw new Error('Invocation identity or configuration differs')
      results.push({ ...await inspectRun(output, revision, status.exitCode), fingerprint: status.fingerprint, directory: relative(directory, output) })
    } catch (error) {
      results.push({ revision: revision.id, sourceSha: revision.sha, expectedVerified: false, error: error.message })
    }
  }
  let summary
  try { summary = verifyComparison(results) }
  catch (error) { summary = { expectedTransitionVerified: false, error: error.message, revisions: results } }
  await writeFile(join(directory, 'regression.json'), JSON.stringify(summary, null, 2))
  if (summary.expectedTransitionVerified) {
    const { compareRuns } = await import('@journey-mesh/reporter')
    for (const revision of revisions.filter(revision => !revision.expected)) await compareRuns({
      baseline: join(directory, revision.id), candidate: join(directory, 'fixed'),
      outputDir: join(directory, `${revision.id}-vs-fixed`), title: `Bob's grant: ${revision.id} → fixed`,
    })
  }
  console.log(`Regression summary: ${join(directory, 'regression.json')}`)
  process.exitCode = interrupted ? 130 : summary.expectedTransitionVerified ? 0 : 1
}
