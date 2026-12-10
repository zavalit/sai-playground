import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

const root = fileURLToPath(new URL('../', import.meta.url))

function collectFiles(directory, extensions) {
  const files = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name)
    if (entry.isDirectory()) {
      files.push(...collectFiles(fullPath, extensions))
    } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
      files.push(fullPath)
    }
  }
  return files
}

function readJson(relativePath) {
  return JSON.parse(readFileSync(join(root, relativePath), 'utf8'))
}

function extractSpecifiers(source) {
  const specifiers = []
  const staticOrDynamic = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g
  for (const match of source.matchAll(staticOrDynamic)) {
    specifiers.push(match[1])
  }
  return specifiers
}

const forbiddenForStandalone = (specifier) =>
  specifier === 'journey-mesh' ||
  specifier.startsWith('@journey-mesh/') ||
  specifier === '@sai-playground/vendor-sai' ||
  specifier.startsWith('@sai-playground/vendor-sai/')

test('independent runtime source files do not import Journey Mesh or vendor-sai', () => {
  const files = collectFiles(join(root, 'packages/sai-runtime/src'), ['.ts', '.js', '.mjs'])
  assert.ok(files.length > 0)
  for (const file of files) {
    const specifiers = extractSpecifiers(readFileSync(file, 'utf8'))
    const violations = specifiers.filter(forbiddenForStandalone)
    assert.deepEqual(violations, [], `${relative(root, file)} has forbidden imports: ${violations.join(', ')}`)
  }
})

test('standalone application sources do not import vendor-sai or Journey Mesh', () => {
  const files = [
    ...collectFiles(join(root, 'app'), ['.ts', '.js', '.mjs']),
    join(root, 'scripts/setup-upstream.mjs'),
  ]
  for (const file of files) {
    assert.ok(statSync(file).isFile())
    const specifiers = extractSpecifiers(readFileSync(file, 'utf8'))
    const violations = specifiers.filter(forbiddenForStandalone)
    assert.deepEqual(violations, [], `${relative(root, file)} has forbidden imports: ${violations.join(', ')}`)
  }
})

test('package manifests enforce dependency direction', () => {
  const rootPkg = readJson('package.json')
  const runtimePkg = readJson('packages/sai-runtime/package.json')
  const vendorPkg = readJson('journey-mesh/vendor-sai/package.json')

  assert.equal(rootPkg.dependencies['@sai-playground/sai-runtime'], 'workspace:*')
  assert.equal(rootPkg.dependencies['@sai-playground/vendor-sai'], undefined)
  assert.equal(rootPkg.devDependencies['@sai-playground/vendor-sai'], 'workspace:*')

  for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    const deps = Object.keys(runtimePkg[field] ?? {})
    const violations = deps.filter(forbiddenForStandalone)
    assert.deepEqual(violations, [], `packages/sai-runtime ${field} has forbidden deps: ${violations.join(', ')}`)
  }

  assert.equal(vendorPkg.dependencies['@sai-playground/sai-runtime'], 'workspace:*')
  assert.equal(vendorPkg.exports['./runtime'], undefined)
})

test('resolved standalone dependency graph in pnpm-lock.yaml excludes Journey Mesh and vendor-sai', () => {
  const lock = parse(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8'))
  const importers = lock.importers ?? {}
  const snapshots = lock.snapshots ?? {}

  const queue = []
  for (const importerKey of ['.', 'packages/sai-runtime']) {
    const deps = importers[importerKey]?.dependencies ?? {}
    for (const [name, entry] of Object.entries(deps)) {
      assert.equal(forbiddenForStandalone(name), false, `Importer ${importerKey} depends on forbidden package ${name}`)
      if (typeof entry.version === 'string' && !entry.version.startsWith('link:')) {
        queue.push(`${name}@${entry.version}`)
      }
    }
  }

  const visited = new Set()
  while (queue.length > 0) {
    const key = queue.pop()
    if (visited.has(key)) continue
    visited.add(key)

    const pkgName = key.startsWith('@') ? key.slice(0, key.indexOf('@', 1)) : key.slice(0, key.indexOf('@'))
    assert.equal(forbiddenForStandalone(pkgName), false, `Transitive standalone dependency is forbidden: ${key}`)

    const snapshot = snapshots[key]
    if (!snapshot) continue
    for (const group of [snapshot.dependencies, snapshot.optionalDependencies]) {
      for (const [depName, depVersion] of Object.entries(group ?? {})) {
        queue.push(`${depName}@${depVersion}`)
      }
    }
  }

  assert.ok(visited.size > 0, 'Expected resolved standalone dependency graph to be non-empty')
})
