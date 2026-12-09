import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createSaiRuntime } from '@sai-playground/vendor-sai/runtime'
import { ROOT, UPSTREAM, actor } from './actors.ts'

export const HOST_IP = process.env.SAI_HOST_IP ?? '127.0.0.1'
export const runtime = createSaiRuntime({ root: ROOT, upstream: UPSTREAM, hostIp: HOST_IP })
export const { run, compose, upstreamNode, traefikSpki, probe, fetchText, waitReady, stackRunning, temporalIdle } = runtime
export function checkSetup(): void {
  if (existsSync(join(ROOT, '.runtime/sai.lock'))) throw new Error('A managed regression owns the SAI stack; finish that run first')
  runtime.checkSetup()
}
export const isSeeded = () => runtime.isSeeded(actor('alice').cookie)
