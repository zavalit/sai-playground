import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readRunRecord, runReader } from '@journey-mesh/run-record/node'

export const revisions = [
  { id: 'original', sha: '58e3b1668bc0cd781c7281c1279f19d83b580ce6', expected: false },
  { id: 'before-fix', sha: 'ba8915e4d0e97f6464e576d78546ea369dc77d88', expected: false },
  { id: 'fixed', sha: 'ca60ecc19fb1bb89a4dc5056735c8a8e1de9b5c2', expected: true },
]
export const repository = 'https://github.com/hackers4peace/sai-js.git'
const requireFact = (fact, message) => { if (!fact) throw new Error(message) }

/** Expected failures must be the modeled post-consent failure, with causal HTTP evidence. */
export function assessRevision(run, traffic, revision, exitCode) {
  requireFact(run.target?.sourceSha === revision.sha && run.target?.repository === repository, 'Source identity mismatch')
  requireFact(run.errors.length === 0 && run.tests.length === 1 && run.selectedTests.length === 1, 'Incomplete run or infrastructure error')
  const test = run.tests[0]
  requireFact(test.id === 'bob-app-grant' && test.observerErrors.length === 0 &&
    !(test.result.observerErrors?.length), 'Unexpected test or observer error')
  requireFact(test.result.resourceDisposition.kind === 'released', 'Resource disposal was not confirmed')
  requireFact(test.result.executions.length === 1 && test.result.executions[0].inputModeId === 'pointer' &&
    test.result.assessments.length === 1 && test.result.assessments[0].kind === 'applicable', 'Missing pointer execution')
  const observations = test.result.evidence.executions[0]?.operations ?? []
  const operation = id => test.plan.operations.find(item => item.id === id)
  const states = observations.filter(item => item.outcome.kind === 'passed').map(item => operation(item.operationId)?.state?.id)
  requireFact(states.includes('urn:sai:state:consent'), 'Bob did not reach application consent')
  const registration = traffic.findIndex(r => r.method === 'GET' && r.url === 'https://reg.docker/bob/p9xnub' && r.status === 200 && r.authenticated)
  requireFact(registration >= 0, 'No authenticated registration GET 200')
  const grants = traffic.slice(registration + 1).filter(r => r.method === 'GET' && r.url === 'https://reg.docker/bob/a7t2kq' && r.authenticated)
  if (revision.expected) {
    requireFact(exitCode === 0 && run.ok && test.ok && test.result.ok, 'Fixed revision did not pass')
    requireFact(states.includes('urn:sai:state:projects'), 'The checkpoint requiring both project links must pass')
    requireFact(grants.some(r => r.status === 200) && !grants.some(r => r.status === 403), 'Fixed grant did not return 200 without a denial')
  } else {
    requireFact(exitCode === 1 && !run.ok && !test.ok && !test.result.ok, 'Historical journey must remain failed')
    const failures = observations.filter(item => item.outcome.kind === 'failed')
    requireFact(failures.length === 1 && operation(failures[0].operationId)?.state?.id === 'urn:sai:state:returned', 'Journey failed outside the expected post-consent state')
    requireFact(grants.some(r => r.status === 403) && !grants.some(r => r.status === 200), 'Missing historical grant GET 403')
  }
  return { revision: revision.id, sourceSha: revision.sha, journeyPassed: run.ok, expectedVerified: true }
}

export async function inspectRun(directory, revision, exitCode) {
  const run = await readRunRecord(directory)
  const files = run.files.filter(file => file.format === 'sai-playground/http/v1')
  requireFact(files.length === 1, 'Expected one browser context HTTP evidence file')
  const traffic = JSON.parse(new TextDecoder().decode(await runReader(directory)(files[0].href)))
  const result = assessRevision(run, traffic, revision, exitCode)
  const report = JSON.parse(await readFile(join(directory, 'report/report.json'), 'utf8'))
  requireFact(report.ok === run.ok && report.errors.length === 0, 'Report missing, inconsistent, or failed to build')
  return { ...result, planHash: createHash('sha256').update(JSON.stringify(testPlan(run))).digest('hex') }
}
function testPlan(run) { return { plan: run.tests[0].plan, views: run.tests[0].views } }

export function verifyComparison(results) {
  requireFact(results.length === revisions.length && results.every(result => result.expectedVerified), 'Revision comparison is incomplete')
  for (const revision of revisions) requireFact(results.filter(result => result.sourceSha === revision.sha).length === 1, `Missing or duplicate ${revision.id}`)
  requireFact(new Set(results.map(result => result.planHash)).size === 1, 'Compared journeys or input modes differ')
  requireFact(new Set(results.map(result => result.fingerprint)).size === 1, 'Tooling or source configuration changed between runs')
  return { expectedTransitionVerified: true, revisions: results }
}
