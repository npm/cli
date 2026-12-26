const t = require('tap')
const { createHash } = require('node:crypto')
const Arborist = require('../lib/arborist')
const restorePath = '../lib/restore-registry-integrity.js'
const name = 'fixture'
const version = '1.0.0'
const registry = 'https://registry.fixture.invalid/npm/'
const tarball = registry + 'fixture/-/fixture-1.0.0.tgz'
const digest = 'sha512-' + createHash('sha512').update('fixture').digest('base64')

const options = {
  restoreMissingLockfileIntegrity: true,
  usePackageLock: true,
  registry,
}
const manifest = {
  name,
  version,
  dist: { tarball, integrity: digest },
}

const nodeFor = async (t, fields = {}, deps = { fixture: version }, pkg = {}) => {
  const root = { name: 'project', version: '1.0.0', dependencies: deps }
  const path = t.testdir({
    'package.json': JSON.stringify(root),
    'package-lock.json': JSON.stringify({
      ...root,
      lockfileVersion: 3,
      packages: {
        '': root,
        'node_modules/fixture': { version, resolved: tarball, ...pkg, ...fields },
      },
    }),
  })
  const arb = new Arborist({ path, registry })
  const tree = await arb.loadVirtual()
  return tree.inventory.get('node_modules/fixture')
}

t.test('valid registry metadata from exact locked version', async t => {
  const node = await nodeFor(t)
  let calls = 0
  const restore = t.mock(restorePath, {
    pacote: {
      manifest: async (spec, opts) => {
        calls++
        t.equal(spec.name, name)
        t.equal(spec.fetchSpec, version)
        t.equal(spec.type, 'version')
        t.equal(opts.registry, registry)
        t.equal(opts.integrity, null)
        t.equal(opts.resolved, null)
        t.same(opts.retry, { retries: 0 })
        t.equal(opts.timeout, 10000)
        t.equal(opts.offline, true)
        return manifest
      },
    },
  })
  t.same(await restore(node, tarball, { ...options, offline: true }), {
    integrity: digest,
    resolved: tarball,
  })
  t.equal(calls, 1)
  t.equal(node.integrity, null, 'helper itself does not mutate node')
  t.equal(node.resolved, tarball, 'existing resolved is not replaced')
})

t.test('missing resolved can be proposed from registry metadata', async t => {
  const node = await nodeFor(t, { resolved: undefined })
  const restore = t.mock(restorePath, { pacote: { manifest: async () => manifest } })
  t.same(await restore(node, null, options), { integrity: digest, resolved: tarball })
  t.equal(node.resolved, null)
})

t.test('no metadata lookup when operation or source is ineligible', async t => {
  const node = await nodeFor(t)
  let calls = 0
  const restore = t.mock(restorePath, {
    pacote: { manifest: async () => {
      calls++; return manifest
    } },
  })
  for (const extra of [
    { restoreMissingLockfileIntegrity: false },
    { usePackageLock: false },
    { save: false },
    { global: true },
    { dryRun: true },
    { packageLockOnly: true },
    { installStrategy: 'linked' },
  ]) {
    t.equal(await restore(node, tarball, { ...options, ...extra }), null, JSON.stringify(extra))
  }
  t.equal(await restore(node, 'https://other.invalid/fixture.tgz', options), null, 'unrelated origin')
  t.equal(await restore(node, registry.replace('/npm/', '/npm-other/') + 'fixture.tgz', options), null, 'unrelated registry path')
  t.equal(await restore(node, tarball + '?token=secret', options), null, 'credential-bearing query')
  node.integrity = digest
  t.equal(await restore(node, tarball, options), null, 'existing pin')
  node.integrity = null
  node.root.meta.hiddenLockfile = true
  t.equal(await restore(node, tarball, options), null, 'hidden lockfile')
  node.root.meta.hiddenLockfile = false
  node.root.meta.originalLockfileVersion = 1
  t.equal(await restore(node, tarball, options), null, 'legacy lockfile')
  t.equal(calls, 0)
})

t.test('registry metadata with missing, malformed, weak or mismatched values is ignored', async t => {
  const node = await nodeFor(t)
  let returned
  const restore = t.mock(restorePath, {
    pacote: { manifest: async () => {
      if (returned instanceof Error) {
        throw returned
      }
      return returned
    } },
  })
  for (const [label, candidate] of [
    ['missing integrity', { ...manifest, dist: { tarball } }],
    ['wrong name', { ...manifest, name: 'other' }],
    ['wrong version', { ...manifest, version: '2.0.0' }],
    ['weak', { ...manifest, dist: { tarball, integrity: 'sha1-' + Buffer.alloc(20).toString('base64') } }],
    ['short', { ...manifest, dist: { tarball, integrity: 'sha512-YQ==' } }],
    ['multiple', { ...manifest, dist: { tarball, integrity: digest + ' ' + digest } }],
    ['different URL', { ...manifest, dist: { tarball: registry + 'other.tgz', integrity: digest } }],
    ['other origin', { ...manifest, dist: { tarball: 'https://other.invalid/fixture.tgz', integrity: digest } }],
    ['wrong path', { ...manifest, dist: { tarball: 'https://registry.fixture.invalid/other/fixture.tgz', integrity: digest } }],
    ['metadata error', new Error('test fixture unavailable')],
  ]) {
    returned = candidate
    t.equal(await restore(node, tarball, options), null, label)
  }
  t.equal(node.integrity, null, 'no fabricated pin')
})

t.test('non-registry dependency cannot be rebound to a registry tarball', async t => {
  const node = await nodeFor(t, { resolved: 'https://elsewhere.invalid/fixture.tgz' },
    { fixture: 'https://elsewhere.invalid/fixture.tgz' })
  let calls = 0
  const restore = t.mock(restorePath, {
    pacote: { manifest: async () => {
      calls++; return manifest
    } },
  })
  t.equal(await restore(node, node.resolved, options), null)
  t.equal(calls, 0)
})

t.test('explicit lockfile-only caller may request a prospective pin', async t => {
  const node = await nodeFor(t)
  const restore = t.mock(restorePath, { pacote: { manifest: async () => manifest } })
  t.same(await restore(node, tarball, { ...options, packageLockOnly: true }, true), {
    integrity: digest,
    resolved: tarball,
  })
  t.equal(node.integrity, null, 'caller remains responsible for recording metadata')
})

t.test('invalid URL is ignored and registry prefix need not end in a slash', async t => {
  const node = await nodeFor(t)
  const restore = t.mock(restorePath, { pacote: { manifest: async () => manifest } })
  t.equal(await restore(node, 'not a URL', options), null)
  t.same(await restore(node, tarball, { ...options, registry: registry.slice(0, -1) }), {
    integrity: digest,
    resolved: tarball,
  })
})

t.test('inconsistent dependency identity never triggers recovery lookup', async t => {
  const node = await nodeFor(t)
  let calls = 0
  for (const names of [null, new Set(['other']), new Set([name, 'other'])]) {
    const restore = t.mock(restorePath, {
      '../lib/registry-package-name.js': { getRegistryPackageNames: () => names },
      pacote: { manifest: async () => {
        calls++; return manifest
      } },
    })
    t.equal(await restore(node, tarball, options), null)
  }
  t.equal(calls, 0)
})

t.test('unexpected parsed spec fails closed before lookup', async t => {
  const node = await nodeFor(t)
  let calls = 0
  const restore = t.mock(restorePath, {
    '../lib/registry-package-name.js': { getRegistryPackageNames: () => new Set([name]) },
    'npm-package-arg': { resolve: () => ({ registry: true, type: 'range' }) },
    pacote: { manifest: async () => {
      calls++; return manifest
    } },
  })
  t.equal(await restore(node, tarball, options), null)
  t.equal(calls, 0)
})

t.test('recovery bounds actual fetch timeout and retry options', async t => {
  const node = await nodeFor(t)
  const retry = { retries: 5, minTimeout: 2000 }
  for (const [timeout, expected] of [[250, 250], [60000, 10000], [0, 10000]]) {
    const restore = t.mock(restorePath, {
      pacote: { manifest: async (spec, opts) => {
        t.equal(opts.timeout, expected)
        t.same(opts.retry, { retries: 0 })
        return manifest
      } },
    })
    t.same(await restore(node, tarball, { ...options, retry, timeout }, true), {
      integrity: digest,
      resolved: tarball,
    })
    t.same(retry, { retries: 5, minTimeout: 2000 })
  }
})
