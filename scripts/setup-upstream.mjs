import { fileURLToPath } from 'node:url'
import { createSaiRuntime } from '@sai-playground/vendor-sai/runtime'

const root = fileURLToPath(new URL('../', import.meta.url))
const upstream = process.argv[2]
if (!upstream) throw new Error('Usage: node scripts/setup-upstream.mjs <upstream-directory>')
await createSaiRuntime({ root, upstream }).setup(console.log)
