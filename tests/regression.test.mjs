import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { parse } from 'yaml'
import { normalizeHar } from '../journey-mesh/vendor-sai/src/evidence.ts'
import { assertPortsAvailable, cleanupManaged, validateRuntimeDirectories } from '../journey-mesh/vendor-sai/src/stack.ts'
import { saiWebClient } from '../journey-mesh/vendor-sai/src/web.ts'
import { assessRevision, revisions, repository, verifyComparison } from '../scripts/regression.mjs'

const traffic = status => [
  { method: 'GET', url: 'https://reg.docker/bob/p9xnub', status: 200, authenticated: true },
  { method: 'GET', url: 'https://reg.docker/bob/a7t2kq', status, authenticated: true },
]
function run(revision) {
  const passed = revision.expected
  const ids = ['consent', 'returned', ...(passed ? ['projects'] : [])]
  const operations = ids.map(id => ({ id, kind: 'state', state: { id: `urn:sai:state:${id}` } }))
  const observed = ids.map(id => ({ operationId: id, operationKind: 'state', outcome: { kind: !passed && id === 'returned' ? 'failed' : 'passed' } }))
  return { target: { repository, sourceSha: revision.sha }, ok: passed, errors: [], selectedTests: ['bob-app-grant'], tests: [{
    id: 'bob-app-grant', ok: passed, observerErrors: [], plan: { operations }, result: {
      ok: passed, resourceDisposition: { kind: 'released' }, assessments: [{ kind: 'applicable' }],
      executions: [{ inputModeId: 'pointer' }], evidence: { executions: [{ operations: observed }] },
    },
  }] }
}
test('historical denials and fixed success retain their genuine journey verdicts', () => {
  for (const revision of revisions) assert.equal(assessRevision(run(revision), traffic(revision.expected ? 200 : 403), revision, revision.expected ? 0 : 1).journeyPassed, revision.expected)
})
test('an unrelated UI failure is never accepted as a reproduced permissions bug', () => {
  const record = run(revisions[0]); record.tests[0].plan.operations[1].state.id = 'urn:sai:state:login'
  assert.throws(() => assessRevision(record, traffic(403), revisions[0], 1), /outside/)
})
test('denial must follow a successful authenticated registration read in that browser', () => {
  assert.throws(() => assessRevision(run(revisions[0]), traffic(403).reverse(), revisions[0], 1), /Missing historical/)
  assert.throws(() => assessRevision(run(revisions[0]), traffic(403).map(r => ({ ...r, authenticated: false })), revisions[0], 1), /registration/)
})
test('source mismatch, report exit error, observer errors and unknown cleanup cannot count as success', () => {
  const revision = revisions[2]
  assert.throws(() => assessRevision(run(revision), traffic(200), revision, 3), /did not pass/)
  for (const alter of [r => r.target.sourceSha = 'a'.repeat(40), r => r.tests[0].observerErrors.push({}),
    r => r.tests[0].result.resourceDisposition.kind = 'unknown', r => r.errors.push({})]) {
    const record = run(revision); alter(record)
    assert.throws(() => assessRevision(record, traffic(200), revision, 0))
  }
})
test('comparison rejects missing revisions and differences in plan or tool configuration', () => {
  const results = revisions.map(r => ({ sourceSha: r.sha, expectedVerified: true, planHash: 'a', fingerprint: 'b' }))
  assert.equal(verifyComparison(results).expectedTransitionVerified, true)
  assert.throws(() => verifyComparison(results.slice(1)), /incomplete/)
  assert.throws(() => verifyComparison(results.map((r, i) => ({ ...r, planHash: i ? 'a' : 'c' }))), /journeys/)
  assert.throws(() => verifyComparison(results.map((r, i) => ({ ...r, fingerprint: i ? 'b' : 'c' }))), /configuration/)
})
test('HAR evidence keeps statuses and credential presence while discarding secret data', () => {
  const raw = { log: { entries: [{ startedDateTime: '2026-12-09T12:00:00Z',
    request: { method: 'GET', url: 'https://reg.docker/bob/a7t2kq?token=SECRET',
      headers: [{ name: 'Authorization', value: 'Bearer SECRET' }], cookies: ['SECRET'], postData: 'SECRET' },
    response: { status: 403, content: 'SECRET', headers: [{ name: 'Set-Cookie', value: 'SECRET' }] },
  }] } }
  const evidence = normalizeHar(raw)
  assert.equal(evidence[0].authenticated, true)
  assert.equal(evidence[0].status, 403)
  assert.equal(evidence[0].url, 'https://reg.docker/bob/a7t2kq')
  assert.ok(!JSON.stringify(evidence).includes('SECRET'))
  assert.throws(() => normalizeHar({}), /Invalid HAR/)
})
test('a diagnostic failure still disposes resources and a cleanup failure is surfaced', async () => {
  let stopped = 0
  await assert.rejects(cleanupManaged(async () => { throw new Error('bad HAR') }, async () => { stopped++ }), AggregateError)
  assert.equal(stopped, 1)
  await assert.rejects(cleanupManaged(async () => {}, async () => { throw new Error('down failed') }), AggregateError)
})
test('managed directories cannot address the repository or external files', () => {
  assert.throws(() => validateRuntimeDirectories({ root: '/example', directory: '/example', httpDirectory: '/example/.runtime/http' }), /children/)
  assert.throws(() => validateRuntimeDirectories({ root: '/example', directory: '/tmp/borrowed', httpDirectory: '/example/.runtime/http' }), /children/)
  validateRuntimeDirectories({ root: '/example', directory: '/example/.runtime/run/stack', httpDirectory: '/example/.runtime/run/http' })
})
test('the web client binds Bob and the entry without a browser session', () => {
  const client = saiWebClient({ touchpoints: { web: { baseURL: 'https://vuejectron.docker' } },
    users: { bob: { username: 'bob@yoyodyne.example', password: 'password' } }, entries: { app: '/' },
    transitionValues: { email: { source: 'user.username' }, password: { source: 'user.password' } } })
  const operation = { id: 'open', actorId: 'bob', touchpointId: 'web', opensEntry: true,
    entry: { id: 'entry' }, entryBinding: { id: 'binding', value: 'app' } }
  assert.equal(client.resolveEntry(operation).url, 'https://vuejectron.docker/')
  assert.equal(client.resolveTransitionValue({ ...operation, transition: { id: 'email' } }), 'bob@yoyodyne.example')
  assert.equal(client.resolveTransitionValue({ ...operation, transition: { id: 'password' } }), 'password')
  assert.throws(() => client.resolveEntry({ ...operation, actorId: 'alice' }), /No SAI user/)
})
test('the port guard refuses an existing service without closing it', async () => {
  const server = createServer(socket => socket.end()).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  try { await assert.rejects(assertPortsAvailable([port]), /occupied/); assert.ok(server.listening) }
  finally { await new Promise(resolve => server.close(resolve)) }
  await assertPortsAvailable([port])
})
test('the final UJG checkpoint conjunctively requires both project names', async () => {
  const document = parse(await readFile(new URL('../jobs/bob-app-grant/bob-app-grant.ujg.yamlld', import.meta.url), 'utf8'))
  const binding = document.nodes.find(node => node.id === 'urn:sai:observation:projects')
  assert.equal(binding.locators.length, 2)
  const selectors = binding.locators.map(id => document.nodes.find(node => node.id === id).extensions['urn:openuji:playwright:css'].selector)
  assert.deepEqual(selectors, ['main:has(a:text-is("Neon"))', 'main:has(a:text-is("Glitch"))'])
})
