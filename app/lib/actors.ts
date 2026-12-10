import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = fileURLToPath(new URL('../..', import.meta.url))
// Overrides support isolated smoke checks without changing the saved playground.
export const UPSTREAM = process.env.SAI_UPSTREAM_DIR ? resolve(process.env.SAI_UPSTREAM_DIR) : join(ROOT, 'upstream/sai-js')
export const PROFILES = process.env.SAI_PROFILES_DIR ? resolve(process.env.SAI_PROFILES_DIR) : join(ROOT, '.profiles')

export interface Actor {
  id: string
  label: string
  role: string
  color: string
  email: string
  webid: string
  cookie: string
  pods: Array<string>
  peers: Array<string>
  vuejectron: boolean
  note: string
}

interface Cast {
  password: string
  actors: Record<string, Omit<Actor, 'id'>>
  urls: {
    app: string
    auth: string
    authServer: string
  }
}

const cast = JSON.parse(readFileSync(join(ROOT, 'actors.json'), 'utf8')) as Cast

export const PASSWORD = cast.password
export const URLS = cast.urls
export const ACTORS: Record<string, Actor> = Object.fromEntries(
  Object.entries(cast.actors).map(([id, actor]) => [id, { id, ...actor }])
)

export function actor(id: string): Actor {
  const found = ACTORS[id]
  if (!found) {
    throw new Error(`unknown role "${id}" (known: ${Object.keys(ACTORS).join(', ')})`)
  }
  return found
}

/** "alice,bob" → [alice, bob], validated and de-duplicated. */
export function parseRoles(list: string): Array<Actor> {
  const ids = [...new Set(list.split(',').map((id) => id.trim()).filter(Boolean))]
  if (ids.length === 0) {
    throw new Error('no roles given (ROLES=alice,bob)')
  }
  return ids.map(actor)
}
