import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { OwnedProcessError, lineReader, runOwnedProcess } from '../src/process.ts'

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

test('runOwnedProcess: successful execution and stdoutOnly', async () => {
  const combined = await runOwnedProcess(process.execPath, [
    '-e',
    'process.stdout.write("out\\n"); process.stderr.write("err\\n");',
  ])
  assert.match(combined, /out/)
  assert.match(combined, /err/)

  const stdoutOnly = await runOwnedProcess(
    process.execPath,
    ['-e', 'process.stdout.write("only-out\\n"); process.stderr.write("ignored-err\\n");'],
    { stdoutOnly: true },
  )
  assert.equal(stdoutOnly, 'only-out')
})

test('runOwnedProcess: non-zero exit throws OwnedProcessError with output', async () => {
  await assert.rejects(
    () =>
      runOwnedProcess(process.execPath, [
        '-e',
        'console.log("stdout-line"); console.error("stderr-line"); process.exit(7);',
      ]),
    (error: unknown) => {
      assert.ok(error instanceof OwnedProcessError)
      assert.equal(error.command, process.execPath)
      assert.equal(error.exitCode, 7)
      assert.match(error.message, /exited with 7/)
      assert.match(error.output, /stdout-line/)
      assert.match(error.output, /stderr-line/)
      return true
    },
  )
})

test('runOwnedProcess: missing executable rejects with ENOENT', async () => {
  await assert.rejects(
    () => runOwnedProcess('definitely-missing-sai-binary-xyz', []),
    (error: unknown) => {
      assert.equal((error as NodeJS.ErrnoException).code, 'ENOENT')
      return true
    },
  )
})

test('runOwnedProcess: environment propagation and cwd handling', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sai-proc-cwd-')))
  try {
    const out = await runOwnedProcess(
      process.execPath,
      ['-e', 'console.log(JSON.stringify({ cwd: process.cwd(), val: process.env.SAI_TEST_VAR }))'],
      { cwd: dir, env: { ...process.env, SAI_TEST_VAR: 'hello-sai' } },
    )
    assert.deepEqual(JSON.parse(out), { cwd: dir, val: 'hello-sai' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runOwnedProcess: incremental output processing', async () => {
  const chunks: string[] = []
  const out = await runOwnedProcess(
    process.execPath,
    [
      '-e',
      'process.stdout.write("one\\n"); setTimeout(() => { process.stdout.write("two\\n"); }, 30);',
    ],
    { onOutput: (chunk) => chunks.push(chunk) },
  )
  assert.equal(out, 'one\ntwo')
  assert.ok(chunks.join('').includes('one'))
  assert.ok(chunks.join('').includes('two'))
})

test('lineReader: buffers across chunks, strips ANSI, skips blanks, and flushes partial line', () => {
  const lines: string[] = []
  const reader = lineReader((line) => lines.push(line))

  reader.write('hel')
  assert.deepEqual(lines, [])
  reader.write('lo\r\n\u001b[32mworld\u001b[0m\r   \npartial')
  assert.deepEqual(lines, ['hello', 'world'])

  reader.flush()
  assert.deepEqual(lines, ['hello', 'world', 'partial'])

  reader.flush()
  assert.deepEqual(lines, ['hello', 'world', 'partial'])
})

test('runOwnedProcess: timeout handling terminates process', async () => {
  await assert.rejects(
    () =>
      runOwnedProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        timeoutMs: 100,
        graceMs: 200,
        killWaitMs: 200,
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /timed out/)
      return true
    },
  )
})

test('runOwnedProcess: cancellation before process creation', async () => {
  const controller = new AbortController()
  controller.abort(new Error('already aborted'))
  await assert.rejects(
    () => runOwnedProcess(process.execPath, ['-e', 'console.log("should not run")'], { signal: controller.signal }),
    (error: unknown) => error instanceof Error && error.message === 'already aborted',
  )
})

test('runOwnedProcess: cancellation during execution and owned child-process-tree termination', async () => {
  const controller = new AbortController()
  let grandchildPid = 0
  const lines = lineReader((line) => {
    const match = /^CHILD_PID=(\d+)$/.exec(line)
    if (match) {
      grandchildPid = Number(match[1])
      controller.abort(new Error('cancelled by test'))
    }
  })

  await assert.rejects(
    () =>
      runOwnedProcess(
        process.execPath,
        [
          '-e',
          [
            'const { spawn } = require("node:child_process");',
            'const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });',
            'console.log("CHILD_PID=" + child.pid);',
            'process.on("SIGTERM", () => {});',
            'setInterval(() => {}, 1000);',
          ].join(' '),
        ],
        {
          signal: controller.signal,
          graceMs: 150,
          killWaitMs: 500,
          onOutput: (chunk) => lines.write(chunk),
        },
      ),
    (error: unknown) => error instanceof Error && error.message === 'cancelled by test',
  )
  lines.flush()

  assert.ok(grandchildPid > 0, 'expected grandchild PID to be reported')
  assert.equal(isAlive(grandchildPid), false, 'expected grandchild process to be terminated')
})

test('runOwnedProcess: cleans up AbortSignal listeners after success and failure', async () => {
  const controller = new AbortController()
  let activeListeners = 0
  const origAdd = controller.signal.addEventListener.bind(controller.signal)
  const origRemove = controller.signal.removeEventListener.bind(controller.signal)
  controller.signal.addEventListener = ((...args: Parameters<AbortSignal['addEventListener']>) => {
    activeListeners += 1
    return origAdd(...args)
  }) as AbortSignal['addEventListener']
  controller.signal.removeEventListener = ((...args: Parameters<AbortSignal['removeEventListener']>) => {
    activeListeners -= 1
    return origRemove(...args)
  }) as AbortSignal['removeEventListener']

  await runOwnedProcess(process.execPath, ['-e', 'process.exit(0)'], { signal: controller.signal })
  assert.equal(activeListeners, 0)

  await assert.rejects(() =>
    runOwnedProcess(process.execPath, ['-e', 'process.exit(1)'], { signal: controller.signal }),
  )
  assert.equal(activeListeners, 0)
})
