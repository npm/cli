const { readFile } = require('node:fs/promises')
const { resolve } = require('node:path')
const t = require('tap')
const Arborist = require('../..')
const Node = require('../../lib/node.js')
const Link = require('../../lib/link.js')
const { bundledRoundtrip, carrier, leaf } = require('../fixtures/bundled-roundtrip.js')

const options = ({ path, registry }) => ({
  path: resolve(path, 'install'),
  cache: resolve(path, 'cache'),
  registry,
  ignoreScripts: true,
  audit: false,
  fetchRetries: 0,
})

t.test('reify restores a supplemental dependency without replacing embedded payload', async t => {
  const fx = await bundledRoundtrip(t, { hoisted: true, metadataNoise: true, engineWarning: true })
  const warnings = []
  const onLog = (level, code) => {
    if (level === 'warn' && code === 'EBADENGINE') {
      warnings.push(code)
    }
  }
  process.on('log', onLog)
  t.teardown(() => process.removeListener('log', onLog))
  const arb = new Arborist(options(fx))
  const tree = await arb.reify()
  t.same(warnings, ['EBADENGINE'], 'reports an embedded engine mismatch without rejecting the install')
  const bundle = tree.children.get(carrier)
  t.equal(bundle.children.get(leaf).version, '2.0.0', 'leaves the embedded leaf in place')
  t.equal(fx.loadedLeaf('install'), '1.0.0:1.0.0', 'installs the consumer and sibling requirements')
  const lockfile = resolve(fx.path, 'install/package-lock.json')
  const lock = JSON.parse(await readFile(lockfile, 'utf8'))
  const pinned = Object.entries(lock.packages).find(([location, info]) =>
    location.endsWith('/' + leaf) && info.version === '1.0.0')
  t.ok(pinned?.[1].integrity, 'locks the separately fetched version by integrity')
})

for (const optional of [true, false]) {
  t.test(`reify handles a missing ${optional ? 'optional' : 'required'} bundle`, async t => {
    const fx = await bundledRoundtrip(t, { unavailable: true, optional })
    const arb = new Arborist(options(fx))
    if (optional) {
      const tree = await arb.reify()
      t.notOk(tree.children.has(carrier), 'skips the unavailable optional package')
    } else {
      await t.rejects(arb.reify(), { code: 'E404' }, 'reports the missing required package')
    }
  })
}

// Model the archive's loadActual step without fetching packages. The tree
// before the transplant is planned, not necessarily what the archive contains.
const loadBundles = Symbol.for('loadBundlesAndUpdateTrees')
const reifyNode = Symbol.for('reifyNode')
const diffTrees = Symbol.for('diffTrees')
const pkg = (name, version = '1.0.0', dependencies = {}) => ({ name, version, dependencies })
const changes = [
  ['the archive retains the planned package', null],
  ['the archive removed the parent', ({ parent }) => {
    parent.parent = null
  }],
  ['the archive changed the parent version', ({ parent }) => {
    parent.package = { ...parent.package, version: '2.0.0' }
  }],
  ['the archive already supplied a package in this slot', ({ parent }) =>
    new Node({ parent, pkg: pkg('supplement', '2.0.0') })],
  ['the requester was removed', ({ requester }) => {
    requester.parent = null
  }],
  ['the requester was replaced', ({ requester }) => {
    requester.package = { ...requester.package, version: '2.0.0' }
  }],
  ['the requester no longer declares the dependency', ({ requester }) => {
    requester.package = { ...requester.package, dependencies: {} }
  }],
  ['the requester now requires another version', ({ requester }) => {
    requester.package = { ...requester.package, dependencies: { supplement: '2.0.0' } }
  }],
]

for (const [name, change] of changes) {
  const description = change ? `reify does not restore a planned dependency when ${name}`
    : 'reify keeps the planned package when the archive does not replace it'
  t.test(description, async t => {
    const path = t.testdir()
    const root = new Node({ path, pkg: pkg('root', '1.0.0', { archive: '1.0.0' }) })
    const bundle = new Node({
      parent: root,
      pkg: { ...pkg('archive', '1.0.0', { container: '1.0.0' }), bundleDependencies: ['container'] },
    })
    const parent = new Node({ parent: bundle, pkg: pkg('container', '1.0.0', { requester: '1.0.0' }) })
    const requester = new Node({ parent, pkg: pkg('requester', '1.0.0', { supplement: '1.0.0' }) })
    const planned = new Node({
      parent,
      pkg: pkg('supplement'),
      resolved: 'https://registry.example.invalid/supplement/-/supplement-1.0.0.tgz',
      integrity: 'sha512-AAA=',
    })
    const target = new Node({ path: resolve(path, 'local'), pkg: pkg('local') })
    new Link({ parent: bundle, name: 'local', target })
    t.equal(requester.edgesOut.get('supplement').to, planned, 'requester initially resolves the plan')

    let replacement
    class BundleFixture extends Arborist {
      async [reifyNode] (node) {
        return node
      }

      async loadActual () {
        if (change) {
          planned.parent = null
          replacement = change({ parent, requester })
        }
      }

      [diffTrees] () {}
    }
    const arb = new BundleFixture({ path, idealTree: root })
    arb.diff = { ideal: root, children: [{ ideal: bundle, children: [] }] }
    await arb[loadBundles]()
    t.equal(planned.parent, change ? null : parent, 'keeps the plan only if the archive retains it')
    if (replacement) {
      t.equal(parent.children.get('supplement'), replacement, 'preserves the archive package')
    }
  })
}
