#!/usr/bin/env node
// Verifies that a Journey Mesh regression demonstrates the expected transition between revisions.
// It runs nothing: it reads native run records, native evidence and a small declarative config.
//
//   verify-regression.mjs matrix <regression.yaml>                       JSON matrix for CI
//   verify-regression.mjs fingerprint <regression.yaml>                  configuration fingerprint
//   verify-regression.mjs verify <regression.yaml> <dir>                 verify <dir>/<subject>{,.exit,.fingerprint}
//   verify-regression.mjs accept-comparison <dir> <comparison> <exit>    accept the native comparison
import { createHash } from 'node:crypto'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

const root = fileURLToPath(new URL('../', import.meta.url))
const must = (fact, message) => { if (!fact) throw new Error(message) }

export function loadConfig(text) {
  const config = parse(text)
  must(config?.repository && config.test && config.inputMode && config.reachedState && config.http?.registration && config.http?.grant, 'Invalid regression configuration')
  const subjects = Object.entries(config.subjects ?? {})
  must(subjects.length >= 2, 'At least two subjects are required')
  for (const [id, subject] of subjects) {
    must(/^[a-f0-9]{40}$/.test(subject.revision), `${id}: revision must be a full commit SHA`)
    must(['passed', 'failed'].includes(subject.expectedOutcome), `${id}: expectedOutcome must be passed or failed`)
    must(Number.isInteger(subject.grantStatus), `${id}: grantStatus is required`)
    must(subject.expectedOutcome === 'passed' ? subject.successfulFinalState : subject.expectedFailedState, `${id}: missing expected state`)
  }
  return config
}

/** The evidence of one subject must match its declared expectation, for the declared reason. */
export function assessSubject(config, id, run, traffic, exitCode) {
  const subject = config.subjects[id]
  const passed = subject.expectedOutcome === 'passed'
  must(run.target?.sourceSha === subject.revision && run.target?.repository === config.repository, `${id}: source identity mismatch`)
  must(run.errors.length === 0 && run.tests.length === 1 && run.selectedTests.length === 1, `${id}: incomplete run or infrastructure error`)
  const test = run.tests[0]
  must(test.id === config.test && test.observerErrors.length === 0 && !(test.result.observerErrors?.length), `${id}: unexpected test or observer error`)
  must(test.result.resourceDisposition.kind === 'released', `${id}: resource disposal was not confirmed`)
  must(test.result.executions.length === 1 && test.result.executions[0].inputModeId === config.inputMode &&
    test.result.assessments.length === 1 && test.result.assessments[0].kind === 'applicable', `${id}: missing ${config.inputMode} execution`)
  // Only the genuine verdicts of the native CLI count: 0 passed, 1 failed. 2 (configuration) and 3 (report) never do.
  must(exitCode === (passed ? 0 : 1), `${id}: unexpected journey exit code ${exitCode}`)
  must(run.ok === passed && test.ok === passed && test.result.ok === passed, `${id}: run record disagrees with the expected outcome`)
  const observations = test.result.evidence.executions[0]?.operations ?? []
  const stateOf = operationId => test.plan.operations.find(item => item.id === operationId)?.state?.id
  const states = observations.filter(item => item.outcome.kind === 'passed').map(item => stateOf(item.operationId))
  must(states.includes(config.reachedState), `${id}: did not reach ${config.reachedState}`)
  const { registration, grant } = config.http
  const same = (request, expected) => request.method === expected.method && request.url === expected.url && request.authenticated === expected.authenticated
  const first = traffic.findIndex(request => same(request, registration) && request.status === registration.status)
  must(first >= 0, `${id}: no authenticated registration ${registration.method} ${registration.status}`)
  const grants = traffic.slice(first + 1).filter(request => same(request, grant))
  const others = new Set(Object.values(config.subjects).map(item => item.grantStatus).filter(status => status !== subject.grantStatus))
  must(grants.some(request => request.status === subject.grantStatus) && !grants.some(request => others.has(request.status)), `${id}: grant evidence is not ${subject.grantStatus}`)
  if (passed) must(states.includes(subject.successfulFinalState), `${id}: final state ${subject.successfulFinalState} was not reached`)
  else {
    const failures = observations.filter(item => item.outcome.kind === 'failed')
    must(failures.length === 1 && stateOf(failures[0].operationId) === subject.expectedFailedState, `${id}: failed outside ${subject.expectedFailedState}`)
  }
  return { id, revision: subject.revision, journeyPassed: run.ok }
}

export function verifyAll(config, results) {
  const ids = Object.keys(config.subjects)
  must(results.length === ids.length && ids.every(id => results.filter(result => result.id === id).length === 1), 'Subject set is incomplete or duplicated')
  must(new Set(results.map(result => result.planHash)).size === 1, 'Compared journeys or input modes differ')
  must(new Set(results.map(result => result.fingerprint)).size === 1, 'Tooling or deployment configuration changed between runs')
}

export async function fingerprint(configPath, env = process.env) {
  const config = parse(await readFile(configPath, 'utf8'))
  delete config.subjects // intentional subject differences are not configuration drift
  const hash = createHash('sha256')
  const add = async path => hash.update(`${relative(root, path)}\0`).update(await readFile(path))
  const walk = async directory => {
    for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(directory, entry.name)
      if (entry.isDirectory() && entry.name !== 'out') await walk(path)
      else if (entry.isFile() && path !== resolve(configPath)) await add(path)
    }
  }
  for (const file of [
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'compose.override.yaml',
    'scripts/mesh.sh',
    'packages/sai-runtime/package.json',
    'packages/sai-runtime/tsconfig.json',
    'journey-mesh/vendor-sai/package.json',
    'journey-mesh/vendor-sai/tsconfig.json',
  ]) await add(join(root, file))
  await walk(dirname(resolve(configPath)))
  await walk(join(root, 'packages/sai-runtime/src'))
  await walk(join(root, 'journey-mesh/vendor-sai/src'))
  // Effective non-secret configuration. Credentials and the subject revision are deliberately absent.
  hash.update(JSON.stringify({ regression: config, node: process.versions.node.split('.')[0], headless: env.HEADLESS ?? 'true' }))
  return hash.digest('hex')
}

export async function checkReport(directory, run, id = 'run') {
  const report = JSON.parse(await readFile(join(directory, 'report/report.json'), 'utf8'))
  must(report.ok === run.ok && Array.isArray(report.errors) && report.errors.length === 0, `${id}: report missing, inconsistent, or failed to build`)
}

async function inspect(config, id, directory) {
  const { readRunRecord, runReader } = await import('@journey-mesh/run-record/node')
  const output = join(directory, id)
  const exitCode = Number((await readFile(`${output}.exit`, 'utf8')).trim())
  must(Number.isInteger(exitCode), `${id}: invalid exit code record`)
  const run = await readRunRecord(output)
  const files = run.files.filter(file => file.format === 'sai-playground/http/v1')
  must(files.length === 1, `${id}: expected one browser context HTTP evidence file`)
  const traffic = JSON.parse(new TextDecoder().decode(await runReader(output)(files[0].href)))
  const result = assessSubject(config, id, run, traffic, exitCode)
  await checkReport(output, run, id)
  const plan = { plan: run.tests[0].plan, views: run.tests[0].views }
  return { ...result, exitCode, planHash: createHash('sha256').update(JSON.stringify(plan)).digest('hex'),
    fingerprint: (await readFile(`${output}.fingerprint`, 'utf8')).trim() }
}

export async function verify(config, directory) {
  const results = []
  for (const id of Object.keys(config.subjects)) {
    try { results.push(await inspect(config, id, directory)) }
    catch (error) { results.push({ id, error: error.message }) }
  }
  let error = results.find(result => result.error)?.error
  if (!error) try { verifyAll(config, results) } catch (cause) { error = cause.message }
  const summary = { expectedTransitionVerified: !error, ...(error ? { error } : {}), subjects: results }
  const lines = [`## Regression verification: ${error ? '❌ failed' : '✅ expected transition verified'}`, '',
    ...(error ? [`**${error}**`, ''] : []), '| Subject | Revision | Exit code | Journey |', '|---|---|---|---|',
    ...results.map(r => `| ${r.id} | \`${(r.revision ?? config.subjects[r.id].revision).slice(0, 8)}\` | ${r.exitCode ?? '–'} | ${r.error ? `⚠️ ${r.error}` : r.journeyPassed ? 'passed' : 'failed as expected'} |`), '']
  await writeFile(join(directory, 'regression.json'), JSON.stringify(summary, null, 2))
  await writeFile(join(directory, 'regression.md'), lines.join('\n'))
  return summary
}

/** The native comparison is accepted only after an independent verification and with a fresh, valid report. */
export async function acceptComparison(directory, comparison, exitCode) {
  must(exitCode === 0 || exitCode === 1, `Native comparison failed with exit code ${exitCode}`)
  const verified = join(directory, 'regression.json')
  must(JSON.parse(await readFile(verified, 'utf8')).expectedTransitionVerified === true, 'The expected regression was not verified')
  const report = join(comparison, 'report/report.json')
  must(typeof JSON.parse(await readFile(report, 'utf8')) === 'object', 'Invalid comparison report')
  must((await stat(report)).mtimeMs >= (await stat(verified)).mtimeMs, 'Stale comparison report')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2)
  try {
    if (command === 'matrix') {
      const { subjects } = loadConfig(await readFile(args[0], 'utf8'))
      console.log(JSON.stringify(Object.entries(subjects).map(([id, { revision }]) => ({ id, revision }))))
    } else if (command === 'fingerprint') {
      loadConfig(await readFile(args[0], 'utf8'))
      console.log(await fingerprint(args[0]))
    } else if (command === 'verify') {
      const summary = await verify(loadConfig(await readFile(args[0], 'utf8')), args[1])
      console.log(summary.expectedTransitionVerified ? 'Expected regression verified' : `Regression NOT verified: ${summary.error}`)
      process.exitCode = summary.expectedTransitionVerified ? 0 : 1
    } else if (command === 'accept-comparison') {
      await acceptComparison(args[0], args[1], Number(args[2]))
      console.log('Native comparison accepted')
    } else throw new Error('Usage: verify-regression.mjs matrix|fingerprint|verify|accept-comparison …')
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
