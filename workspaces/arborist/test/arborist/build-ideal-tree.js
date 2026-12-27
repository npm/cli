// the tree-checking is too abusively slow on Windows, and
// can make the test time out unnecessarily.
if (process.platform === 'win32') {
  process.env.ARBORIST_DEBUG = 0
}

const { once } = require('node:events')
const { join, basename, resolve, relative } = require('node:path')
const { Readable } = require('node:stream')
const pacote = require('pacote')
const { get: getFetcher } = require('pacote/lib/fetcher.js')
const t = require('tap')
const Arborist = require('../..')
const fixtures = resolve(__dirname, '../fixtures')
// load the symbolic links that we depend on
require(fixtures)
const npa = require('npm-package-arg')
const fs = require('node:fs')
const MockRegistry = require('@npmcli/mock-registry')

const createRegistry = (t, mocks = false) => {
  const registry = new MockRegistry({
    strict: true,
    tap: t,
    registry: 'https://registry.npmjs.org',
  })
  if (mocks) {
    registry.mocks({ dir: join(__dirname, '..', 'fixtures') })
  }
  return registry
}

// track the warnings that are emitted.  returns the list of what it saw
const warningTracker = (t) => {
  const warnings = []
  const onlog = (...msg) => msg[0] === 'warn' && warnings.push(msg)
  process.on('log', onlog)
  t.teardown(() => {
    process.removeListener('log', onlog)
  })
  return warnings
}

const {
  normalizePath,
  normalizePaths,
  printTree,
} = require('../fixtures/utils.js')

const oldLockfileWarning = [
  'warn',
  'old lockfile',
  `
The package-lock.json file was created with an old version of npm,
so supplemental metadata must be fetched from the registry.

This is a one-time fix-up, please be patient...
`,
]

const cwd = normalizePath(process.cwd())
t.cleanSnapshot = s => s.split(cwd).join('{CWD}')

const cache = t.testdir()
// give it a very long timeout so CI doesn't crash as easily
const newArb = (path, opt = {}) => new Arborist({ timeout: 30 * 60 * 1000, path, cache, ...opt })
const buildIdeal = (path, opt) => newArb(path, opt).buildIdealTree(opt)
const printIdeal = (path, opt) => buildIdeal(path, opt).then(printTree)

t.test('fail on mismatched engine when engineStrict is set', async t => {
  const path = resolve(fixtures, 'engine-specification')

  await t.rejects(buildIdeal(path, {
    nodeVersion: '12.18.4',
    engineStrict: true,
  }),
  { code: 'EBADENGINE' },
  'should fail with EBADENGINE error'
  )
})

t.test('fail on malformed package.json', async t => {
  const path = resolve(fixtures, 'malformed-json')

  await t.rejects(
    buildIdeal(path),
    { code: 'EJSONPARSE' },
    'should fail with EJSONPARSE error'
  )
})

t.test('ignore mismatched engine for optional dependencies', async () => {
  const path = resolve(fixtures, 'optional-engine-specification')
  await buildIdeal(path, {
    nodeVersion: '12.18.4',
    engineStrict: true,
  })
})

t.test('warn on mismatched engine when engineStrict is false', t => {
  const path = resolve(fixtures, 'engine-specification')
  createRegistry(t, false)
  const warnings = warningTracker(t)
  return buildIdeal(path, {
    nodeVersion: '12.18.4',
    engineStrict: false,
  }).then(() => t.match(warnings, [
    ['warn', 'EBADENGINE'],
  ]))
})

t.test('fail on mismatched platform', async t => {
  const path = resolve(fixtures, 'platform-specification')
  createRegistry(t, true)
  await t.rejects(buildIdeal(path, {
    nodeVersion: '4.0.0',
  }), { code: 'EBADPLATFORM' })
})

t.test('ignore mismatched platform for optional dependencies', async t => {
  const path = resolve(fixtures, 'optional-platform-specification')
  createRegistry(t, true)
  const tree = await buildIdeal(path, {
    nodeVersion: '12.18.4',
    engineStrict: true,
  })
  t.equal(tree.children.get('platform-specifying-test-package').package.version, '1.0.0', 'added the optional dep to the ideal tree')
})

t.test('no options', async t => {
  const arb = new Arborist()
  t.match(
    arb.registry,
    'https://registry.npmjs.org',
    'should use default registry'
  )
})

t.test('a workspace with a conflicted nested duplicated dep', async t => {
  createRegistry(t, true)
  t.matchSnapshot(await printIdeal(resolve(fixtures, 'workspace4')))
})

t.test('a tree with an outdated dep, missing dep, no lockfile', async t => {
  const path = resolve(fixtures, 'outdated-no-lockfile')
  createRegistry(t, true)
  const tree = await buildIdeal(path)
  const expected = {
    once: '1.3.3',
    wrappy: '1.0.1',
  }
  for (const [name, version] of Object.entries(expected)) {
    t.equal(tree.children.get(name).package.version, version, `expect ${name}@${version}`)
  }

  t.matchSnapshot(printTree(tree), 'should not update all')
})

t.test('tarball deps with transitive tarball deps', async t => {
  createRegistry(t, false)
  await t.resolveMatchSnapshot(printIdeal(
    resolve(fixtures, 'tarball-dependencies')))
})

t.test('testing-peer-deps-overlap package', async t => {
  const path = resolve(fixtures, 'testing-peer-deps-overlap')
  createRegistry(t, true)
  const idealTree = await buildIdeal(path)
  const arb = newArb(path, { idealTree })
  const tree2 = await arb.buildIdealTree()
  t.equal(tree2, idealTree)
  t.matchSnapshot(printTree(idealTree), 'build ideal tree with overlapping peer dep ranges')
})

t.test('testing-peer-deps package', async t => {
  const path = resolve(fixtures, 'testing-peer-deps')
  createRegistry(t, true)
  const idealTree = await buildIdeal(path)
  const arb = newArb(path, { idealTree })
  const tree2 = await arb.buildIdealTree()
  t.equal(tree2, idealTree)
  t.matchSnapshot(printTree(idealTree), 'build ideal tree with peer deps')
})

t.test('testing-peer-deps package with symlinked root', async t => {
  const path = resolve(fixtures, 'testing-peer-deps-link')
  createRegistry(t, true)
  const idealTree = await buildIdeal(path)
  t.ok(idealTree.isLink, 'ideal tree is rooted on a Link')
  const arb = newArb(path, { idealTree })
  const tree2 = await arb.buildIdealTree()
  t.equal(tree2, idealTree)
  t.matchSnapshot(printTree(idealTree), 'build ideal tree with peer deps')
})

t.test('testing-peer-deps nested', async t => {
  const path = resolve(fixtures, 'testing-peer-deps-nested')
  createRegistry(t, true)
  await t.resolveMatchSnapshot(printIdeal(path), 'build ideal tree')
  await t.resolveMatchSnapshot(printIdeal(path, {
    // hit the branch where update is just a list of names
    update: ['@isaacs/testing-peer-deps'],
  }), 'can update a peer dep cycle')
})

t.test('tap vs react15', async t => {
  const path = resolve(fixtures, 'tap-react15-collision')
  createRegistry(t, true)
  await t.resolveMatchSnapshot(printIdeal(path), 'build ideal tree with tap collision')
})

t.test('tap vs react15 with legacy lockfile', async t => {
  const path = resolve(fixtures, 'tap-react15-collision-legacy-sw')
  createRegistry(t, true)
  await t.resolveMatchSnapshot(printIdeal(path), 'tap collision with legacy lockfile')
})

t.test('a direct link dep has a dep with optional dependencies', async t => {
  const path = resolve(fixtures, 'link-dep-has-dep-with-optional-dep')
  createRegistry(t, true)
  await t.resolveMatchSnapshot(printIdeal(path), 'should not mark children of the optional dep as extraneous')
})

t.test('cyclical peer deps', async t => {
  const paths = [
    resolve(fixtures, 'peer-dep-cycle'),
    resolve(fixtures, 'peer-dep-cycle-with-sw'),
  ]
  createRegistry(t, true)
  for (const path of paths) {
    await t.test(basename(path), async t => {
      await t.resolveMatchSnapshot(printIdeal(path), 'cyclical peer deps')
      await t.resolveMatchSnapshot(printIdeal(path, {
        // just reload the dep at its current required version
        add: ['@isaacs/peer-dep-cycle-a'],
      }), 'cyclical peer deps - reload a dependency')
      await t.resolveMatchSnapshot(printIdeal(path, {
        add: ['@isaacs/peer-dep-cycle-a@2.x'],
      }), 'cyclical peer deps - upgrade a package')
      await t.rejects(printIdeal(path, {
        // this conflicts with the direct dep on a@1 PEER-> b@1
        add: ['@isaacs/peer-dep-cycle-b@2.x'],
      }))
      // this conflict is ok since we're using legacy peer deps
      await t.resolveMatchSnapshot(printIdeal(path, {
        add: ['@isaacs/peer-dep-cycle-b@2.x'],
        legacyPeerDeps: true,
      }), 'add b@2.x with legacy peer deps')
      await t.resolveMatchSnapshot(printIdeal(path, {
        // use @latest rather than @2.x to exercise the 'explicit tag' path
        add: ['@isaacs/peer-dep-cycle-b@latest'],
        rm: ['@isaacs/peer-dep-cycle-a'],
      }), 'can add b@2 if we remove a@1 dep')
      await t.resolveMatchSnapshot(printIdeal(path, {
        rm: ['@isaacs/peer-dep-cycle-a'],
      }), 'remove the dep, prune everything')
    })
  }
})

t.test('nested cyclical peer deps', async t => {
  const registry = createRegistry(t, true)
  const paths = [
    resolve(fixtures, 'peer-dep-cycle-nested'),
    resolve(fixtures, 'peer-dep-cycle-nested-with-sw'),
  ]

  // if we have a lockfile, then we'll get a collision with the current
  // version already there.  if we don't, then we'll get a peerConflict
  // when we try to put the second one there.
  const ers = {
    [paths[0]]: {
      code: 'ERESOLVE',
    },
    [paths[1]]: {
      code: 'ERESOLVE',
    },
  }

  for (const path of paths) {
    await t.test(basename(path), async t => {
      await t.resolveMatchSnapshot(printIdeal(path), 'nested peer deps cycle')
      await t.resolveMatchSnapshot(printIdeal(path, {
        // just make sure it works if it gets a spec object
        add: [npa('@isaacs/peer-dep-cycle-a@2.x')],
      }), 'upgrade a')
      await t.resolveMatchSnapshot(printIdeal(path, {
        // a dep whose name we don't yet know
        add: [
          '@isaacs/peer-dep-cycle-a@2.x',
          `${registry.origin}/@isaacs/peer-dep-cycle-b/-/peer-dep-cycle-b-2.0.0.tgz`,
        ],
      }), 'upgrade b')
      await t.resolveMatchSnapshot(printIdeal(path, {
        force: true,
        add: ['@isaacs/peer-dep-cycle-c@2.x'],
      }), 'upgrade c, forcibly')
      await t.rejects(printIdeal(path, {
        add: [
          '@isaacs/peer-dep-cycle-a@1.x',
          '@isaacs/peer-dep-cycle-c@2.x',
        ],
      }), ers[path], 'try (and fail) to upgrade c and a incompatibly')
    })
  }
})

t.test('dedupe example - not deduped', async t => {
  createRegistry(t, true)
  const path = resolve(fixtures, 'dedupe-tests')
  await t.resolveMatchSnapshot(printIdeal(path), 'dedupe testing')
})

t.test('dedupe example - deduped because preferDedupe=true', async t => {
  createRegistry(t, true)
  const path = resolve(fixtures, 'dedupe-tests')
  await t.resolveMatchSnapshot(printIdeal(path, { preferDedupe: true }))
})

t.test('dedupe example - nested because legacyBundling=true', async t => {
  const path = resolve(fixtures, 'dedupe-tests')
  createRegistry(t, true)
  await t.resolveMatchSnapshot(printIdeal(path, {
    installStrategy: 'nested',
    preferDedupe: true,
  }))
})

t.test('dedupe example - deduped', async t => {
  const path = resolve(fixtures, 'dedupe-tests-2')
  createRegistry(t, true)
  await t.resolveMatchSnapshot(printIdeal(path), 'dedupe testing')
})

t.test('expose explicitRequest', async t => {
  const path = resolve(fixtures, 'simple')
  createRegistry(t, true)
  const arb = newArb(path)
  await arb.buildIdealTree({ add: ['abbrev'] })
  t.match(arb.explicitRequests, Set, 'exposes the explicit request Set')
  t.strictSame([...arb.explicitRequests].map(e => e.name), ['abbrev'])
})

t.test('bundle deps example 1, empty', async t => {
  // NB: this results in ignoring the bundled deps when building the
  // ideal tree.  When we reify, we'll have to ignore the deps that
  // got placed as part of the bundle.
  const path = resolve(fixtures, 'testing-bundledeps-empty')
  createRegistry(t, true)
  await t.resolveMatchSnapshot(printIdeal(path), 'bundle deps testing')
  await t.resolveMatchSnapshot(printIdeal(path, {
    saveBundle: true,
    add: ['@isaacs/testing-bundledeps'],
  }), 'should have some missing deps in the ideal tree')
})

t.test('bundle deps example 1, full', async t => {
  // In this test, bundle deps show up, because they're present in
  // the actual tree to begin with.
  const path = resolve(fixtures, 'testing-bundledeps')
  createRegistry(t, true)
  await t.resolveMatchSnapshot(printIdeal(path), 'no missing deps')
  await t.resolveMatchSnapshot(printIdeal(path, {
    saveBundle: true,
    add: ['@isaacs/testing-bundledeps'],
  }), 'add stuff, no missing deps')
})

t.test('bundle deps example 1, complete:true', async t => {
  // When complete:true is set, we extract into a temp dir to read
  // the bundled deps, so they ARE included, just like during reify()
  const path = resolve(fixtures, 'testing-bundledeps-empty')
  createRegistry(t, true)

  // wrap pacote.extract in a spy so we can be sure the integrity and resolved
  // options both made it through
  const _extract = pacote.extract
  // restore in a teardown, just in case
  t.teardown(() => {
    pacote.extract = _extract
  })
  pacote.extract = (uri, dir, opts) => {
    t.ok(uri.endsWith('testing-bundledeps-1.0.0.tgz'))
    t.equal(uri, opts.resolved, 'passed resolved')
    t.ok(opts.integrity, 'passed integrity')
    const res = _extract(uri, dir, opts)
    pacote.extract = _extract
    return res
  }

  await t.resolveMatchSnapshot(printIdeal(path, {
    complete: true,
  }), 'no missing deps, because complete: true')
  await t.resolveMatchSnapshot(printIdeal(path, {
    saveBundle: true,
    add: ['@isaacs/testing-bundledeps'],
    complete: true,
  }), 'no missing deps, because complete: true, add dep, save bundled')
})

t.test('complete build allows registry tarballs with allowRemote=none', async t => {
  const path = resolve(fixtures, 'testing-bundledeps-empty')
  createRegistry(t, true)

  await t.resolves(buildIdeal(path, {
    complete: true,
    allowRemote: 'none',
  }))
})

t.test('complete build extracts from a rewritten registry URL', async t => {
  const name = '@isaacs/testing-bundledeps'
  const originalResolved =
    'https://registry.npmjs.org/npm/b/@isaacs/testing-bundledeps/-/testing-bundledeps-1.0.0.tgz'
  const rewrittenResolved =
    'https://mirror.example.com/npm/a/@isaacs/testing-bundledeps/-/testing-bundledeps-1.0.0.tgz'
  const integrity =
    'sha512-P8AF2FoTfHOPGY6W53FHVg9mza6ipzkppAwnbnNNkPaLQIEFTpx3U95ir1AKqmub7nTi115Qi6zHiqJzGe5Cqg=='
  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'root',
      version: '1.0.0',
      dependencies: { [name]: '1.0.0' },
    }),
    'package-lock.json': JSON.stringify({
      name: 'root',
      version: '1.0.0',
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': {
          name: 'root',
          version: '1.0.0',
          dependencies: { [name]: '1.0.0' },
        },
        [`node_modules/${name}`]: {
          version: '1.0.0',
          resolved: originalResolved,
          integrity,
          dependencies: {
            bundled: '1.0.0',
          },
          bundleDependencies: [
            'bundled',
          ],
        },
      },
    }),
  })

  const extract = pacote.extract
  t.teardown(() => {
    pacote.extract = extract
  })
  pacote.extract = (uri, dir, options) => {
    t.equal(uri, rewrittenResolved, 'extracts from the configured mirror')
    t.equal(options.resolved, rewrittenResolved, 'passes the rewritten resolved option')
    pacote.extract = extract
    fs.mkdirSync(resolve(dir, 'node_modules/bundled'), { recursive: true })
    fs.writeFileSync(resolve(dir, 'package.json'), JSON.stringify({
      name,
      version: '1.0.0',
      dependencies: { bundled: '1.0.0' },
      bundleDependencies: ['bundled'],
    }))
    fs.writeFileSync(resolve(dir, 'node_modules/bundled/package.json'), JSON.stringify({
      name: 'bundled',
      version: '1.0.0',
    }))
  }

  await t.resolves(buildIdeal(path, {
    complete: true,
    allowRemote: 'none',
    registry: 'https://mirror.example.com/npm/a',
    replaceRegistryHost: 'https://registry.npmjs.org/npm/b',
  }))
})

t.test('complete build does not exempt remote tarballs', async t => {
  const name = 'remote-bundle'
  const resolved = 'https://remote.example.com/remote-bundle-1.0.0.tgz'
  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'root',
      version: '1.0.0',
      dependencies: { [name]: '1.0.0' },
    }),
    'package-lock.json': JSON.stringify({
      name: 'root',
      version: '1.0.0',
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': {
          name: 'root',
          version: '1.0.0',
          dependencies: { [name]: '1.0.0' },
        },
        [`node_modules/${name}`]: {
          version: '1.0.0',
          resolved,
          integrity: 'sha512-test',
          dependencies: { bundled: '1.0.0' },
          bundleDependencies: ['bundled'],
        },
      },
    }),
  })

  const extract = pacote.extract
  t.teardown(() => {
    pacote.extract = extract
  })
  pacote.extract = (uri, dir, options) => {
    t.equal(uri, resolved, 'keeps remote tarball URL unchanged')
    t.equal(options.allowRemote, 'none', 'does not grant registry exemption')
    pacote.extract = extract
    fs.mkdirSync(resolve(dir, 'node_modules/bundled'), { recursive: true })
    fs.writeFileSync(resolve(dir, 'package.json'), JSON.stringify({
      name,
      version: '1.0.0',
      dependencies: { bundled: '1.0.0' },
      bundleDependencies: ['bundled'],
    }))
    fs.writeFileSync(resolve(dir, 'node_modules/bundled/package.json'), JSON.stringify({
      name: 'bundled',
      version: '1.0.0',
    }))
  }

  await t.resolves(buildIdeal(path, {
    complete: true,
    allowRemote: 'none',
  }))
})

t.test('complete builds preserve source and registry policy boundaries', async t => {
  const privateRegistry = {
    registry: 'https://default.example.com/',
    '@private:registry': 'https://private.example.com/',
    replaceRegistryHost: 'never',
    allowRemote: 'none',
  }
  const file = `file:${resolve(__dirname, 'local-bundle.tgz')}`
  const git = 'git+https://git.example.com/local-bundle.git#0123456789012345678901234567890123456789'
  const cases = [
    {
      title: 'scoped registry URL is not rewritten again by pacote',
      name: '@scope/pkg',
      spec: '1.0.0',
      resolved: 'https://scope.example.com:8443/pkg-1.0.0.tgz',
      options: {
        registry: 'https://default.example.com/',
        '@scope:registry': 'https://scope.example.com:8443/',
        replaceRegistryHost: 'scope.example.com:8443',
        allowRemote: 'none',
      },
      allowRemote: 'all',
    },
    {
      title: 'scoped alias is allowed from its target registry',
      name: 'alias',
      packageName: '@private/pkg',
      spec: 'npm:@private/pkg@1',
      resolved: 'https://private.example.com/pkg-1.0.0.tgz',
      options: privateRegistry,
      allowRemote: 'all',
    },
    {
      title: 'scoped alias cannot exempt a default-registry URL',
      name: 'alias',
      packageName: '@private/pkg',
      spec: 'npm:@private/pkg@1',
      resolved: 'https://default.example.com/pkg-1.0.0.tgz',
      options: privateRegistry,
      allowRemote: 'none',
      error: 'EALLOWREMOTE',
    },
    ...[
      { title: 'local file source is not rewritten', resolved: file },
      { title: 'Git repository source is not rewritten', resolved: git },
    ].map(source => ({
      ...source,
      name: 'local-bundle',
      spec: source.resolved,
      options: {
        registry: 'https://mirror.example.com/npm/',
        replaceRegistryHost: 'always',
        allowRemote: 'none',
      },
      allowRemote: 'none',
    })),
    {
      title: 'full-URL replacement leaves another port unchanged',
      name: 'pkg',
      spec: '1.0.0',
      resolved: 'https://old.example.com:9443/npm/pkg-1.0.0.tgz',
      options: {
        registry: 'https://mirror.example.com/npm/',
        replaceRegistryHost: 'https://old.example.com:8443/npm',
        allowRemote: 'all',
      },
      allowRemote: 'all',
    },
  ]
  for (const { title, name, packageName = name, spec, resolved, options, allowRemote, error } of cases) {
    await t.test(title, async t => {
      new MockRegistry({ tap: t, registry: options.registry, strict: true })
      const pkg = {
        name: packageName,
        version: '1.0.0',
        dependencies: { bundled: '1.0.0' },
        bundleDependencies: ['bundled'],
      }
      const root = {
        name: 'root',
        version: '1.0.0',
        dependencies: { [name]: spec },
      }
      const path = t.testdir({
        'package.json': JSON.stringify(root),
        'package-lock.json': JSON.stringify({
          name: root.name,
          version: root.version,
          lockfileVersion: 3,
          requires: true,
          packages: {
            '': root,
            [`node_modules/${name}`]: { ...pkg, resolved },
          },
        }),
      })
      const extract = pacote.extract
      t.teardown(() => {
        pacote.extract = extract
      })
      pacote.extract = async (uri, dir, opts) => {
        t.equal(uri, resolved, 'extracts the intended source')
        t.equal(opts.resolved, resolved, 'passes the same resolved URL')
        t.equal(opts.allowRemote, allowRemote, 'preserves the source policy')
        const fetcher = getFetcher(uri, opts)
        if (npa(resolved).type === 'remote') {
          t.equal(fetcher.resolved, resolved, 'pacote fetches the checked URL')
        }
        fs.mkdirSync(resolve(dir, 'node_modules/bundled'), { recursive: true })
        fs.writeFileSync(resolve(dir, 'package.json'), JSON.stringify(pkg))
        fs.writeFileSync(resolve(dir, 'node_modules/bundled/package.json'), JSON.stringify({
          name: 'bundled',
          version: '1.0.0',
        }))
      }
      const build = buildIdeal(path, { complete: true, ...options })
      if (error) {
        await t.rejects(build, { code: error })
      } else {
        await t.resolves(build)
      }
    })
  }
})

t.test('bundle deps example 2', async t => {
  // bundled deps at the root level are NOT ignored when building ideal trees
  const path = resolve(fixtures, 'testing-bundledeps-2')
  createRegistry(t, true)
  await t.resolveMatchSnapshot(printIdeal(path), 'bundle deps testing')
  await t.resolveMatchSnapshot(printIdeal(path, {
    saveBundle: true,
    add: ['@isaacs/testing-bundledeps-c'],
  }), 'add new bundled dep c')
  await t.resolveMatchSnapshot(printIdeal(path, {
    rm: ['@isaacs/testing-bundledeps-a'],
  }), 'remove bundled dependency a')
})

t.test('bundle deps example 2, link', async t => {
  // bundled deps at the root level are NOT ignored when building ideal trees
  const path = resolve(fixtures, 'testing-bundledeps-link')
  createRegistry(t, true)
  await t.resolveMatchSnapshot(printIdeal(path), 'bundle deps testing')
  await t.resolveMatchSnapshot(printIdeal(path, {
    saveBundle: true,
    add: ['@isaacs/testing-bundledeps-c'],
  }), 'add new bundled dep c')
  await t.resolveMatchSnapshot(printIdeal(path, {
    rm: ['@isaacs/testing-bundledeps-a'],
  }), 'remove bundled dependency a')
})

t.test('unresolvable peer deps', async t => {
  const path = resolve(fixtures, 'testing-peer-deps-unresolvable')
  createRegistry(t, true)

  await t.rejects(printIdeal(path, { strictPeerDeps: true }), {
    message: 'unable to resolve dependency tree',
    code: 'ERESOLVE',
  }, 'unacceptable')
})

t.test('deduped transitive deps with asymmetrical bin declaration', async t => {
  const path = resolve(fixtures, 'testing-asymmetrical-bin-no-lock')
  createRegistry(t, true)
  await t.resolveMatchSnapshot(printIdeal(path), 'with no lockfile')
})

t.test('deduped transitive deps with asymmetrical bin declaration', async t => {
  const path = resolve(fixtures, 'testing-asymmetrical-bin-with-lock')
  createRegistry(t, false)
  await t.resolveMatchSnapshot(printIdeal(path), 'with lockfile')
})

t.test('update', async t => {
  await t.test('flow outdated', async t => {
    createRegistry(t, true)
    const flowOutdated = resolve(fixtures, 'flow-outdated')
    await t.resolveMatchSnapshot(printIdeal(flowOutdated, {
      update: {
        names: ['flow-parser'],
      },
    }), 'update flow parser')
    await t.resolveMatchSnapshot(printIdeal(flowOutdated, {
      update: true,
    }), 'update everything')
  })

  await t.test('tap and flow', async t => {
    createRegistry(t, true)
    const tapAndFlow = resolve(fixtures, 'tap-and-flow')
    await t.resolveMatchSnapshot(printIdeal(tapAndFlow, {
      update: {
        all: true,
      },
    }), 'update everything')
    await t.resolveMatchSnapshot(printIdeal(tapAndFlow, {
      update: {
        names: ['ink'],
      },
    }), 'update ink')
  })
})

t.test('link meta deps', async t => {
  createRegistry(t, true)
  await t.resolveMatchSnapshot(printIdeal(
    resolve(fixtures, 'link-meta-deps-empty')))
})

t.test('respect the yarn.lock file', async t => {
  createRegistry(t, true)
  await t.resolveMatchSnapshot(printIdeal(
    resolve(fixtures, 'yarn-lock-mkdirp')))
})

t.test('respect the yarn.lock file version, if lacking resolved', async t => {
  createRegistry(t, true)
  await t.resolveMatchSnapshot(printIdeal(
    resolve(fixtures, 'yarn-lock-mkdirp-no-resolved')))
})

t.test('optional dependency failures', async t => {
  const cases = [
    'optional-ok',
    'optional-dep-enotarget',
    'optional-dep-missing',
    'optional-metadep-enotarget',
    'optional-metadep-missing',
  ]
  createRegistry(t, true)
  for (const c of cases) {
    const tree = await printIdeal(resolve(fixtures, c))
    t.matchSnapshot(tree, c)
  }
})

t.test('prod dependency failures', async t => {
  const cases = [
    'prod-dep-enotarget',
    'prod-dep-missing',
  ]
  createRegistry(t, true)
  for (const c of cases) {
    await t.rejects(printIdeal(resolve(fixtures, c)), c)
  }
})

t.test('link dep with a link dep', async t => {
  const path = resolve(fixtures, 'cli-750')
  createRegistry(t, false)
  await Promise.all([
    t.resolveMatchSnapshot(printIdeal(path), 'link metadeps with lockfile'),
    t.resolveMatchSnapshot(printIdeal(path, { update: true }), 'link metadeps without lockfile'),
  ])
})

t.test('link dep within node_modules and outside root', async t => {
  const path = resolve(fixtures, 'external-link-dep')
  createRegistry(t, true)
  await Promise.all([
    t.resolveMatchSnapshot(printIdeal(path), 'linky deps with lockfile'),
    t.resolveMatchSnapshot(printIdeal(path, { update: true }), 'linky deps without lockfile'),
    t.resolveMatchSnapshot(printIdeal(path, { follow: true }), 'linky deps followed'),
    t.resolveMatchSnapshot(printIdeal(path, { update: true, follow: true }), 'linky deps followed without lockfile'),
  ])
})

t.test('global style', async t => {
  createRegistry(t, true)
  await t.resolveMatchSnapshot(printIdeal(t.testdir(), {
    installStrategy: 'shallow',
    add: ['rimraf'],
  }))
})

t.test('global', async t => {
  createRegistry(t, true)
  await t.resolveMatchSnapshot(printIdeal(t.testdir(), {
    global: true,
    add: ['rimraf'],
  }))
})

t.test('global has to add or remove', async t => {
  createRegistry(t, false)
  await t.rejects(printIdeal(t.testdir(), {
    global: true,
  }))
})

// // somewhat copy-pasta from the test/arborist/audit.js to exercise
// // the buildIdealTree code paths
t.test('update mkdirp to non-minimist-using version', async t => {
  const path = resolve(fixtures, 'deprecated-dep')
  const registry = createRegistry(t, true)
  registry.audit({ convert: true, results: require('../fixtures/audit-nyc-mkdirp/audit.json') })

  const arb = newArb(path)

  await arb.audit()
  t.matchSnapshot(printTree(await arb.buildIdealTree()))
})

t.test('force a new nyc (and update mkdirp nicely)', async t => {
  const path = resolve(fixtures, 'audit-nyc-mkdirp')
  const registry = createRegistry(t, true)
  // TODO why does this infinite loop if no results?
  registry.audit({ convert: true, results: require('../fixtures/audit-nyc-mkdirp/audit.json') })

  const arb = newArb(path, { force: true })
  await arb.audit()
  t.matchSnapshot(printTree(await arb.buildIdealTree()))
  t.equal(arb.idealTree.children.get('mkdirp').package.version, '0.5.5')
  t.equal(arb.idealTree.children.get('nyc').package.version, '15.1.0')
})

t.test('audit fix warns when min-release-age blocks a fix', async t => {
  const path = resolve(fixtures, 'audit-nyc-mkdirp')
  const registry = createRegistry(t, true)
  registry.audit({ convert: true, results: require('../fixtures/audit-nyc-mkdirp/audit.json') })
  const warnings = warningTracker(t)

  // mkdirp's fix (0.5.5) was published after this cutoff, so audit fix can't
  // install it and should warn that the package is left vulnerable.
  const arb = newArb(path, { before: new Date('2020-01-01') })
  await arb.audit()
  await arb.buildIdealTree()

  t.not(arb.idealTree.children.get('mkdirp').package.version, '0.5.5',
    'mkdirp was not upgraded to the release-age-blocked fix')
  t.ok(
    warnings.some(w => w[1] === 'audit' &&
      /A fix for mkdirp is available \(mkdirp@0\.5\.5\) but was published after/.test(w[2])),
    'warned that the mkdirp fix is blocked by the release-age window'
  )
})

t.test('force a new mkdirp (but not semver major)', async t => {
  const path = resolve(fixtures, 'mkdirp-pinned')
  const registry = createRegistry(t, true)
  registry.audit({ convert: true, results: require('../fixtures/audit-nyc-mkdirp/audit.json') })

  const arb = newArb(path, { force: true })

  await arb.audit()
  t.matchSnapshot(printTree(await arb.buildIdealTree()))
  t.equal(arb.idealTree.children.get('mkdirp').package.version, '0.5.5')
  t.equal(arb.idealTree.children.get('minimist').package.version, '1.2.5')
})

t.test('empty update should not trigger old lockfile', async t => {
  createRegistry(t, false)
  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'empty-update',
      version: '1.0.0',
    }),
    'package-lock.json': JSON.stringify({
      name: 'empty-update',
      version: '1.0.0',
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': {
          name: 'empty-update',
          version: '1.0.0',
        },
      },
    }),
  })
  const warnings = warningTracker(t)

  const arb = newArb(path)
  await arb.reify({ update: true })

  t.strictSame(warnings, [])
})

t.test('update v3 doesnt downgrade lockfile', async t => {
  createRegistry(t, false)
  const fixt = t.testdir({
    'package-lock.json': JSON.stringify({
      name: 'empty-update-v3',
      version: '1.0.0',
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': {
          name: 'empty-update-v3',
          version: '1.0.0',
        },
      },
    }),
    'package.json': JSON.stringify({
      name: 'empty-update-v3',
      version: '1.0.0',
    }),
  })

  const arb = newArb(fixt)
  await arb.reify({ update: true })

  const { lockfileVersion } = require(resolve(fixt, 'package-lock.json'))

  t.strictSame(lockfileVersion, 3)
})

t.test('no fix available', async t => {
  const path = resolve(fixtures, 'audit-mkdirp/mkdirp-unfixable')
  const warnings = warningTracker(t)
  const registry = createRegistry(t, true)
  registry.audit({ convert: true, results: require(resolve(path, 'audit.json')) })

  const arb = newArb(path, { force: true })

  await arb.audit()
  t.matchSnapshot(printTree(await arb.buildIdealTree()))
  t.equal(arb.idealTree.children.get('mkdirp').package.version, '0.5.1')
  t.match(warnings, [
    oldLockfileWarning,
    ['warn', 'audit', 'No fix available for mkdirp@*'],
  ])
})

t.test('no fix available, linked top package', async t => {
  const path = resolve(fixtures, 'audit-mkdirp')
  const warnings = warningTracker(t)
  const registry = createRegistry(t, true)
  registry.audit({ convert: true, results: require(resolve(path, 'mkdirp-unfixable', 'audit.json')) })

  const arb = newArb(path, { force: true })

  await arb.audit()
  t.matchSnapshot(printTree(await arb.buildIdealTree()))
  t.strictSame(warnings, [
    oldLockfileWarning,
    ['warn', 'audit',
      'Manual fix required in linked project at ./mkdirp-unfixable for mkdirp@*.\n' +
    "'cd ./mkdirp-unfixable' and run 'npm audit' for details.",
    ]])
})

t.test('workspaces', async t => {
  await t.test('should install a simple example', async t => {
    createRegistry(t, false)
    const path = resolve(__dirname, '../fixtures/workspaces-simple')
    await t.resolveMatchSnapshot(printIdeal(path))
  })

  await t.test('should update a simple example', async t => {
    createRegistry(t, false)
    const path = resolve(__dirname, '../fixtures/workspaces-simple')
    await t.resolveMatchSnapshot(printIdeal(path, { update: { all: true } }))
  })

  await t.test('should install a simple scoped pkg example', async t => {
    createRegistry(t, false)
    const path = resolve(__dirname, '../fixtures/workspaces-scoped-pkg')
    await t.resolveMatchSnapshot(printIdeal(path))
  })

  await t.test('should not work with duplicate names', async t => {
    createRegistry(t, false)
    const path = resolve(__dirname, '../fixtures/workspaces-duplicate')
    await t.rejects(printIdeal(path), { code: 'EDUPLICATEWORKSPACE' }, 'throws EDUPLICATEWORKSPACE error')
  })

  await t.test('should install shared dependencies into root folder', async t => {
    createRegistry(t, true)
    const path = resolve(__dirname, '../fixtures/workspaces-shared-deps')
    await t.resolveMatchSnapshot(printIdeal(path))
  })

  await t.test('should install conflicting dep versions', async t => {
    createRegistry(t, true)
    const path = resolve(__dirname, '../fixtures/workspaces-conflicting-versions')
    await t.resolveMatchSnapshot(printIdeal(path))
  })

  await t.test('should prefer linking nested workspaces', async t => {
    createRegistry(t, false)
    const path = resolve(__dirname, '../fixtures/workspaces-prefer-linking')
    await t.resolveMatchSnapshot(printIdeal(path))
  })

  await t.test('should install from registry on version not satisfied', async t => {
    createRegistry(t, true)
    const path = resolve(__dirname, '../fixtures/workspaces-version-unsatisfied')
    await t.resolveMatchSnapshot(printIdeal(path))
  })

  await t.test('should link top level nested workspaces', async t => {
    createRegistry(t, false)
    const path = resolve(__dirname, '../fixtures/workspaces-top-level-link')
    await t.resolveMatchSnapshot(printIdeal(path))
  })

  await t.test('should install workspace transitive dependencies', async t => {
    createRegistry(t, true)
    const path = resolve(__dirname, '../fixtures/workspaces-transitive-deps')
    await t.resolveMatchSnapshot(printIdeal(path))
  })

  await t.test('should ignore nested node_modules folders', async t => {
    // packages/a/node_modules/nested-workspaces should not be installed
    createRegistry(t, false)
    const path = resolve(__dirname, '../fixtures/workspaces-ignore-nm')
    await t.resolveMatchSnapshot(printIdeal(path))
  })

  await t.test('should work with files spec', async t => {
    createRegistry(t, false)
    const path = resolve(__dirname, '../fixtures/workspaces-with-files-spec')
    await t.resolveMatchSnapshot(printIdeal(path))
  })

  await t.test('should handle conflicting peer deps ranges', async t => {
    createRegistry(t, true)
    const path = resolve(__dirname, '../fixtures/workspaces-peer-ranges')
    await t.rejects(
      printIdeal(path),
      {
        code: 'ERESOLVE',
      },
      'throws ERESOLVE error'
    )
  })

  await t.test('should allow adding a workspace as a dep to a workspace', async t => {
    createRegistry(t, false)

    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        workspaces: ['workspace-a', 'workspace-b'],
      }),
      'workspace-a': {
        'package.json': JSON.stringify({
          name: 'workspace-a',
          version: '1.0.0',
        }),
      },
      'workspace-b': {
        'package.json': JSON.stringify({
          name: 'workspace-b',
          version: '1.0.0',
        }),
      },
    })

    const arb = newArb(path, { workspaces: ['workspace-a'] })

    const tree = arb.buildIdealTree({
      path,
      add: [
        'workspace-b',
      ],
    })

    // just assert that the buildIdealTree call resolves, if there's a
    // problem here it will reject because of nock disabling requests
    await t.resolves(tree)

    t.matchSnapshot(printTree(await tree))
  })

  await t.test('should allow cyclic peer dependencies between workspaces and packages from a repository', async t => {
    const registry = createRegistry(t, false)
    const packument = registry.packument({
      name: 'foo',
      version: '1.0.0',
      peerDependencies: { 'workspace-a': '1.0.0' },
    })
    const manifest = registry.manifest({ name: 'foo', packuments: [packument] })
    await registry.package({ manifest })
    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        dependencies: {
          'workspace-a': '*',
        },
        workspaces: ['workspace-a'],
      }),
      'workspace-a': {
        'package.json': JSON.stringify({
          name: 'workspace-a',
          version: '1.0.0',
          dependencies: {
            foo: '>=1.0.0',
          },
        }),
      },
    })

    const arb = newArb(path, { workspaces: ['workspace-a'] })
    const tree = await arb.buildIdealTree({ path, add: ['foo'] })
    t.matchSnapshot(printTree(tree))
  })

  t.test('workspace nodes are used instead of fetching manifests when they are valid', async t => {
    createRegistry(t, false)
    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        workspaces: ['workspace-a', 'workspace-b'],
      }),
      // the package-lock.json references version 1.0.0 of the workspace deps
      // as it would if a user hand edited their workspace's package.json and
      // now are attempting to reify with a stale package-lock
      'package-lock.json': JSON.stringify({
        name: 'root',
        lockfileVersion: 2,
        requires: true,
        packages: {
          '': {
            name: 'root',
            workspaces: ['workspace-a', 'workspace-b'],
          },
          'node_modules/workspace-a': {
            resolved: 'workspace-a',
            link: true,
          },
          'node_modules/workspace-b': {
            resolved: 'workspace-b',
            link: true,
          },
          'workspace-a': {
            name: 'workspace-a',
            version: '1.0.0',
            dependencies: {
              'workspace-b': '1.0.0',
            },
          },
          'workspace-b': {
            name: 'workspace-b',
            version: '1.0.0',
          },
        },
        dependencies: {
          'workspace-a': {
            version: 'file:workspace-a',
            requires: {
              'workspace-b': '1.0.0',
            },
          },
          'workspace-b': {
            version: 'file:workspace-b',
          },
        },
      }),
      node_modules: {
        'workspace-a': t.fixture('symlink', '../workspace-a'),
        'workspace-b': t.fixture('symlink', '../workspace-b'),
      },
      // the workspaces themselves are at 2.0.0 because they're what was edited
      'workspace-a': {
        'package.json': JSON.stringify({
          name: 'workspace-a',
          version: '2.0.0',
          dependencies: {
            'workspace-b': '2.0.0',
          },
        }),
      },
      'workspace-b': {
        'package.json': JSON.stringify({
          name: 'workspace-b',
          version: '2.0.0',
        }),
      },
    })

    const arb = newArb(path, { workspaces: ['workspace-a', 'workspace-b'] })

    // this will reject if we try to fetch a manifest for some reason
    const tree = await arb.buildIdealTree({
      path,
    })

    const edgeA = tree.edgesOut.get('workspace-a')
    t.ok(edgeA.valid, 'workspace-a should be valid')
    const edgeB = tree.edgesOut.get('workspace-b')
    t.ok(edgeB.valid, 'workspace-b should be valid')
    const nodeA = edgeA.to.target
    t.ok(nodeA.isWorkspace, 'workspace-a is definitely a workspace')
    const nodeB = edgeB.to.target
    t.ok(nodeB.isWorkspace, 'workspace-b is definitely a workspace')
    const nodeBfromA = nodeA.edgesOut.get('workspace-b').to.target
    t.equal(nodeBfromA, nodeB, 'workspace-b edgeOut from workspace-a is the workspace')
  })
})

t.test('adding tarball to global prefix that is a symlink at a different path depth', async t => {
  createRegistry(t, false)
  const fixt = t.testdir({
    'real-root': {},
    'another-path': {
      'global-root': t.fixture('symlink', '../real-root'),
    },
  })
  const path = resolve(fixt, 'another-path/global-root')
  const arb = newArb(path, { global: true })

  const tarballpath = resolve(__dirname, '../fixtures/registry-mocks/content/mkdirp/-/mkdirp-1.0.2.tgz')
  const tree = await arb.buildIdealTree({
    path,
    global: true,
    add: [
      // this will be a relative path to the tarball above
      relative(process.cwd(), tarballpath),
    ],
  })
  t.matchSnapshot(printTree(tree))
})

t.test('add symlink that points to a symlink', t => {
  createRegistry(t, false)
  const fixt = t.testdir({
    'global-prefix': {
      lib: {
        node_modules: {
          a: t.fixture('symlink', '../../../linked-pkg'),
        },
      },
    },
    'linked-pkg': {
      'package.json': JSON.stringify({
        name: 'a',
        version: '1.0.0',
      }),
    },
    'my-project': {
      'package.json': JSON.stringify({}),
    },
  })
  const path = resolve(fixt, 'my-project')
  const arb = newArb(path)
  return arb.buildIdealTree({
    add: [
      // simulates the string used by `npm link <pkg>` when
      // installing a package available in the global space
      `file:${resolve(fixt, 'global-prefix/lib/node_modules/a')}`,
    ],
  }).then(tree =>
    t.matchSnapshot(
      printTree(tree),
      'should follow symlinks to find final realpath destination'
    )
  )
})

t.test('update global space single dep', async t => {
  createRegistry(t, true)
  const fixt = t.testdir({
    'global-prefix': {
      lib: {
        node_modules: {
          abbrev: {
            'package.json': JSON.stringify({
              name: 'abbrev',
              version: '1.0.0',
            }),
          },
        },
      },
    },
  })
  const path = resolve(fixt, 'global-prefix/lib')
  const opts = {
    path,
    global: true,
    update: true,
  }
  const arb = newArb(path, opts)
  const tree = await arb.buildIdealTree(opts)
  t.matchSnapshot(
    printTree(tree),
    'should update global dependencies'
  )
})

// if we get this wrong, it'll spin forever and use up all the memory
t.test('pathologically nested dependency cycle', async t => {
  createRegistry(t, true)
  t.matchSnapshot(await printIdeal(
    resolve(fixtures, 'pathological-dep-nesting-cycle')))
})

t.test('resolve file deps from cwd', async t => {
  const cwd = process.cwd()
  t.teardown(() => process.chdir(cwd))
  createRegistry(t, false)
  const path = t.testdir({
    global: {},
    local: {},
  })
  const fixturedir = resolve(fixtures, 'root-bundler')
  process.chdir(fixturedir)
  const arb = newArb(resolve(path, 'global'), { global: true })
  const tree = await arb.buildIdealTree({
    path: `${path}/local`,
    add: ['child-1.2.3.tgz'],
    global: true,
  })
  const resolved = `file:${resolve(fixturedir, 'child-1.2.3.tgz')}`
  t.equal(normalizePath(tree.children.get('child').resolved), normalizePath(resolved))
})

t.test('resolve links in global mode', async t => {
  const cwd = process.cwd()
  t.teardown(() => process.chdir(cwd))
  createRegistry(t, false)
  const path = t.testdir({
    global: {},
    lib: {
      'my-project': {},
    },
    'linked-dep': {
      'package.json': JSON.stringify({
        name: 'linked-dep',
        version: '1.0.0',
      }),
    },
  })
  const fixturedir = resolve(path, 'lib', 'my-project')
  process.chdir(fixturedir)

  const arb = newArb(resolve(path, 'global'), { global: true })
  const tree = await arb.buildIdealTree({
    add: ['file:../../linked-dep'],
    global: true,
  })
  const resolved = 'file:../../linked-dep'
  t.equal(tree.children.get('linked-dep').resolved, resolved)
})

t.test('do not get confused if root matches duped metadep', async t => {
  createRegistry(t, true)
  const path = resolve(fixtures, 'test-root-matches-metadep')
  const arb = newArb(path, { installStrategy: 'hoisted' })
  const tree = await arb.buildIdealTree()
  t.matchSnapshot(printTree(tree))
})

t.test('inflate an ancient lockfile by hitting the registry', async t => {
  const warnings = warningTracker(t)
  createRegistry(t, true)
  const path = resolve(fixtures, 'sax')
  const arb = newArb(path)
  const tree = await arb.buildIdealTree()
  t.matchSnapshot(printTree(tree))
  t.strictSame(warnings, [
    [
      'warn',
      'ancient lockfile',
      `
The package-lock.json file was created with an old version of npm,
so supplemental metadata must be fetched from the registry.

This is a one-time fix-up, please be patient...
`,
    ],
  ])
})

t.test('inflating a link node in an old lockfile skips registry', async t => {
  const warnings = warningTracker(t)
  const path = resolve(fixtures, 'old-lock-with-link')
  const arb = newArb(path, { registry: 'http://invalid.host' })
  const tree = await arb.buildIdealTree()
  t.matchSnapshot(printTree(tree))
  t.strictSame(warnings, [
    [
      'warn',
      'old lockfile',
      `
The package-lock.json file was created with an old version of npm,
so supplemental metadata must be fetched from the registry.

This is a one-time fix-up, please be patient...
`,
    ],
  ])
})

t.test('warn for ancient lockfile, even if we use v1', async t => {
  const warnings = warningTracker(t)
  const path = resolve(fixtures, 'sax')
  createRegistry(t, true)
  const arb = newArb(path, { lockfileVersion: 1 })
  const tree = await arb.buildIdealTree()
  t.matchSnapshot(printTree(tree))
  t.strictSame(warnings, [
    [
      'warn',
      'ancient lockfile',
      `
The package-lock.json file was created with an old version of npm,
so supplemental metadata must be fetched from the registry.

This is a one-time fix-up, please be patient...
`,
    ],
  ])
})

t.test('no old lockfile warning if we write back v1', async t => {
  const warnings = warningTracker(t)
  const path = resolve(fixtures, 'old-package-lock')
  createRegistry(t, true)
  const arb = newArb(path, { lockfileVersion: 1 })
  const tree = await arb.buildIdealTree()
  t.matchSnapshot(printTree(tree))
  t.strictSame(warnings, [])
})

t.test('inflate an ancient lockfile with a dep gone missing', async t => {
  const warnings = warningTracker(t)
  const path = resolve(fixtures, 'ancient-lockfile-invalid')
  createRegistry(t, true)
  const arb = newArb(path)
  const tree = await arb.buildIdealTree()
  t.matchSnapshot(printTree(tree))
  t.match(warnings, [
    [
      'warn',
      'ancient lockfile',
      `
The package-lock.json file was created with an old version of npm,
so supplemental metadata must be fetched from the registry.

This is a one-time fix-up, please be patient...
`,
    ],
    [
      'warn',
      'ancient lockfile',
      'Could not fetch metadata for @isaacs/this-does-not-exist-at-all@1.2.3',
      { code: 'E404', method: 'GET' },
    ],
  ])
})

t.test('complete build for project with old lockfile', async t => {
  const warnings = warningTracker(t)
  createRegistry(t, false)
  const path = resolve(fixtures, 'link-dep-empty')
  const arb = newArb(path)
  const tree = await arb.buildIdealTree({ complete: true })
  t.matchSnapshot(printTree(tree))
  t.match(warnings, [
    oldLockfileWarning,
  ])
})

t.test('no old lockfile warning with no package-lock', async t => {
  const fixt = t.testdir({
    node_modules: {
      abbrev: {
        'package.json': JSON.stringify({
          name: 'abbrev',
          version: '1.1.1',
        }),
      },
    },
    'package.json': JSON.stringify({
      name: 'no-package-lock',
      dependencies: {
        abbrev: '1',
      },
    }),
  })
  const warnings = warningTracker(t)
  const registry = createRegistry(t, false)
  registry.audit()
  await newArb(fixt).reify()
  t.strictSame(warnings, [])
})

t.test('no old lockfile warning with a conflict package-lock', async t => {
  const fixt = t.testdir({
    node_modules: {
      abbrev: {
        'package.json': JSON.stringify({
          name: 'abbrev',
          version: '1.1.1',
        }),
      },
    },
    'package.json': JSON.stringify({
      name: 'conflict-package-lock',
      dependencies: {
        abbrev: '1',
      },
    }),
    'package-lock.json': fs.readFileSync(
      resolve(fixtures, 'conflict-package-lock/package-lock.json')
    ),
  })
  const warnings = warningTracker(t)
  const registry = createRegistry(t, false)
  registry.audit()
  await newArb(fixt).reify()
  t.strictSame(warnings, [])
})

t.test('override a conflict with the root dep (with force)', async t => {
  const path = resolve(fixtures, 'testing-peer-dep-conflict-chain/override')
  // note: fails because this is the root dep, unless --force used
  await t.rejects(() => buildIdeal(path), {
    code: 'ERESOLVE',
  })
  createRegistry(t, false)
  t.matchSnapshot(await printIdeal(path, { strictPeerDeps: true, force: true }), 'strict and force override')
  t.matchSnapshot(await printIdeal(path, { strictPeerDeps: false, force: true }), 'non-strict and force override')
})

t.test('override a conflict with the root peer dep (with force)', async t => {
  const path = resolve(fixtures, 'testing-peer-dep-conflict-chain/override-peer')
  await t.rejects(() => buildIdeal(path, { strictPeerDeps: true }), {
    code: 'ERESOLVE',
  })
  createRegistry(t, false)
  t.matchSnapshot(await printIdeal(path, { strictPeerDeps: true, force: true }), 'strict and force override')
  t.matchSnapshot(await printIdeal(path, { strictPeerDeps: false, force: true }), 'non-strict and force override')
})

t.test('push conflicted peer deps deeper into the tree to solve', async t => {
  const path = resolve(fixtures, 'testing-peer-dep-conflict-chain/override-dep')
  createRegistry(t, true)
  t.matchSnapshot(await printIdeal(path))
})

t.test('fetching manifests ahead', async t => {
  // Counts what pacote is asked for at the same time, and keeps what it was asked for ahead of time.
  // The package named slow is only delivered once the one named by waitFor was, or has failed.
  // The package named hangs is never delivered.
  const spyManifest = (t, waitFor, delay = 20) => {
    const { manifest } = pacote
    const spy = { active: 0, peak: 0, ahead: [] }
    let done
    const waited = new Promise((resolve, reject) => {
      done = resolve
      setTimeout(() => reject(new Error(`${waitFor} was not asked for`)), 10_000).unref()
    })
    waited.catch(() => {})
    pacote.manifest = async (spec, opts) => {
      spy.peak = Math.max(spy.peak, ++spy.active)
      if (opts.signal) {
        spy.ahead.push(spec.name)
        spy.signal = opts.signal
      }
      try {
        if (spec.name === 'hangs') {
          done()
          await once(opts.signal, 'abort')
          throw new Error('aborted')
        }
        if (spec.name === 'slow') {
          await waited
        }
        return await manifest(spec, opts)
      } finally {
        spy.active--
        if (spec.name === waitFor) {
          // give what follows from it the time to be asked for
          setTimeout(done, delay)
        }
      }
    }
    t.teardown(() => {
      pacote.manifest = manifest
    })
    return spy
  }
  // Every name that is asked for must be mocked, and every mock must be used, or the test fails.
  // The responses stay fresh if maxAge is not 0, so each test needs a cache of its own.
  const mockPackages = (t, packages, registry = createRegistry(t, false), maxAge = 300) => {
    for (const [name, packument] of Object.entries(packages)) {
      const packuments = registry.packuments([].concat(packument), name)
      registry.nock = registry.nock.get(`/${npa(name).escapedName}`)
        .reply(200, registry.manifest({ name, packuments }), { 'cache-control': `public, max-age=${maxAge}` })
    }
    return registry
  }
  const build = (t, pkg, { files, ...opt } = {}) => {
    const path = t.testdir({ cache: {}, 'package.json': JSON.stringify(pkg), ...files })
    return buildIdeal(path, { cache: join(path, 'cache'), ...opt })
  }
  const version = (dependencies = {}, extra = {}) => ({ version: '1.0.0', dependencies, ...extra })

  await t.test('is done for all levels, up to a limit', async t => {
    // one socket is left for the edges, and everything is there before they need it
    for (const [maxSockets, limit] of [[undefined, 11], [15, 14], [5, 4], [1, 1]]) {
      const names = Array.from({ length: 20 }, (_, i) => `dep-${i}`)
      const deps = Object.fromEntries(names.map(name => [name, '1.0.0']))
      mockPackages(t, {
        a: version({ b: '1.0.0' }),
        b: version(deps),
        slow: version(),
        ...Object.fromEntries(names.map(name => [name, version()])),
      })
      const { manifest } = pacote
      const spy = spyManifest(t, maxSockets === 1 ? 'a' : 'dep-19')
      const tree = await build(t, { dependencies: { a: '1.0.0', slow: '1.0.0' } }, { maxSockets })
      pacote.manifest = manifest
      t.equal(tree.children.size, 23, 'everything is placed')
      t.equal(spy.ahead.length, maxSockets === 1 ? 0 : 23)
      if (maxSockets !== 1) {
        t.equal(spy.peak, limit, 'as many at the same time as the limit allows')
      }
    }
  })

  await t.test('does not wait for a slow package', async t => {
    // c is only known from the manifest of b, and nothing is placed before all deps of the root are there
    mockPackages(t, { a: version({ b: '1.0.0' }), b: version({ c: '1.0.0' }), c: version(), slow: version() })
    spyManifest(t, 'c')
    const tree = await build(t, { dependencies: { a: '1.0.0', slow: '1.0.0' } })
    t.strictSame([...tree.children.keys()].sort(), ['a', 'b', 'c', 'slow'])
  })

  await t.test('does not wait for what is not needed', async t => {
    await t.test('when the tree is done', async t => {
      // a would get the newer b, which depends on hangs, but the b of the root is good enough
      mockPackages(t, {
        a: version({ b: '^1.0.0' }),
        b: [{ version: '1.0.0' }, { version: '1.1.0', dependencies: { hangs: '1.0.0' } }],
        slow: version(),
      })
      const spy = spyManifest(t)
      const tree = await build(t, { dependencies: { a: '1.0.0', b: '1.0.0', slow: '1.0.0' } })
      t.strictSame([...tree.children.keys()].sort(), ['a', 'b', 'slow'])
      t.ok(spy.ahead.includes('hangs'), 'it was asked for')
      t.equal(spy.signal.aborted, true, 'and then given up')
    })

    await t.test('when the build has failed', async t => {
      mockPackages(t, {
        a: version({}, { peerDependencies: { b: '2.0.0' } }),
        b: [{ version: '1.0.0' }, { version: '2.0.0' }],
      })
      const spy = spyManifest(t)
      await t.rejects(build(t, { dependencies: { a: '1.0.0', b: '1.0.0', hangs: '1.0.0' } }), { code: 'ERESOLVE' })
      t.equal(spy.signal.aborted, true)
    })

    await t.test('when the caller gives up', async t => {
      mockPackages(t, { a: version() })
      const caller = new AbortController()
      const { manifest } = pacote
      let asked = 0
      // both the request ahead and the one of the edge get a signal here
      pacote.manifest = async (spec, opts) => {
        if (spec.name !== 'hangs') {
          return manifest(spec, opts)
        }
        asked++
        setTimeout(() => caller.abort(), 20)
        await once(opts.signal, 'abort')
        throw new Error('aborted')
      }
      t.teardown(() => {
        pacote.manifest = manifest
      })
      await t.rejects(build(t, { dependencies: { a: '1.0.0', hangs: '1.0.0' } }, { signal: caller.signal }), { message: 'aborted' })
      t.equal(asked, 1)
    })
  })

  const reset = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })
  const retryOnce = { fetchRetries: 1, fetchRetryFactor: 1, fetchRetryMintimeout: 1, fetchRetryMaxtimeout: 1 }

  await t.test('lets the edge ask again when something went wrong', async t => {
    const cutOff = () => new Readable({
      read () {
        this.destroy(reset)
      },
    })
    const faults = {
      'not JSON': nock => nock.reply(200, '<html>'),
      'cut off': nock => nock.reply(200, cutOff),
      'connection lost': nock => nock.replyWithError(reset),
      'not authorized': nock => nock.reply(401),
      'not found': nock => nock.reply(404),
      'server error': nock => nock.reply(503),
      'too many requests': nock => nock.reply(429, {}, { 'retry-after': '60' }),
    }
    for (const [name, fault] of Object.entries(faults)) {
      await t.test(name, async t => {
        const registry = createRegistry(t, false)
        registry.nock = fault(registry.nock.get('/c'))
        mockPackages(t, { a: version({}, { optionalDependencies: { c: '1.0.0' } }), c: version({ d: '1.0.0' }), d: version() }, registry)
        const tree = await build(t, { dependencies: { a: '1.0.0' } })
        t.strictSame([...tree.children.keys()].sort(), ['a', 'c', 'd'])
      })
    }

    await t.test('before a dep of the project needed it', async t => {
      const registry = createRegistry(t, false)
      registry.nock = registry.nock.get('/c').reply(503)
      mockPackages(t, { slow: version(), c: version() }, registry)
      const spy = spyManifest(t, 'c')
      const tree = await build(t, { dependencies: { slow: '1.0.0', c: '1.0.0' } })
      t.strictSame([...tree.children.keys()].sort(), ['c', 'slow'])
      t.strictSame(spy.ahead, ['slow', 'c'])
    })
  })

  await t.test('has all the retries of the edge that waits for it', async t => {
    const registry = createRegistry(t, false)
    registry.nock = registry.nock.get('/a').times(2).reply(503)
    const spy = spyManifest(t)
    await t.rejects(build(t, { dependencies: { a: '1.0.0' } }, retryOnce), { code: 'E503' })
    t.strictSame(spy.ahead, ['a'])
    t.equal(spy.peak, 1, 'and the edge does not start all over again')
  })

  await t.test('does not use an old answer from the cache', async t => {
    await t.test('when the first try goes wrong', async t => {
      const path = t.testdir({ cache: {}, 'package.json': JSON.stringify({ dependencies: { a: '^1.0.0' } }) })
      const cache = join(path, 'cache')
      const registry = mockPackages(t, { a: version({ b: '^1.0.0' }), b: version() }, undefined, 0)
      await buildIdeal(path, { cache })
      for (const name of ['a', 'b']) {
        registry.nock = registry.nock.get(`/${name}`).replyWithError(reset)
      }
      const versions = deps => [version(deps), { ...version(deps), version: '1.1.0' }]
      mockPackages(t, { a: versions({ b: '^1.0.0' }), b: versions() }, registry)
      const tree = await buildIdeal(path, { cache, ...retryOnce })
      t.equal(tree.children.get('a').version, '1.1.0')
      t.equal(tree.children.get('b').version, '1.1.0')
    })

    await t.test('when it is given up', async t => {
      // as above, unneeded is only a dependency of the b that is not used
      const packages = {
        a: version({ b: '^1.0.0' }),
        b: [{ version: '1.0.0' }, { version: '1.1.0', dependencies: { unneeded: '1.0.0' } }],
        slow: version(),
      }
      const path = t.testdir({ cache: {}, 'package.json': JSON.stringify({ dependencies: { unneeded: '1.0.0' } }) })
      const cache = join(path, 'cache')
      const registry = mockPackages(t, { unneeded: version() }, undefined, 0)
      await buildIdeal(path, { cache })
      registry.nock = registry.nock.get('/unneeded').delay(2000).reply(503)
      mockPackages(t, packages, registry)
      fs.writeFileSync(join(path, 'package.json'), JSON.stringify({ dependencies: { a: '1.0.0', b: '1.0.0', slow: '1.0.0' } }))

      spyManifest(t, 'b')
      const { manifest } = pacote
      let givenUp
      pacote.manifest = (spec, opts) => {
        const request = manifest(spec, opts)
        if (spec.name === 'unneeded') {
          givenUp = request
        }
        return request
      }
      const packumentCache = new Map()
      const tree = await buildIdeal(path, { cache, packumentCache })
      t.strictSame([...tree.children.keys()].sort(), ['a', 'b', 'slow'])
      await t.rejects(givenUp, { name: 'AbortError' })
      t.strictSame([...packumentCache.keys()].map(key => basename(key)).sort(), ['a', 'b', 'slow'])
    })
  })

  await t.test('asks for nothing else ahead when the registry gets too many requests', async t => {
    const registry = createRegistry(t, false)
    registry.nock = registry.nock.get('/limited').reply(429)
    mockPackages(t, { limited: version(), slow: version({ b: '1.0.0' }), b: version({ c: '1.0.0' }), c: version() }, registry)
    const spy = spyManifest(t, 'limited')
    const tree = await build(t, { dependencies: { limited: '1.0.0', slow: '1.0.0' } })
    t.equal(tree.children.size, 4)
    t.strictSame(spy.ahead.sort(), ['limited', 'slow'])
  })

  await t.test('does not try another range of a package that failed', async t => {
    // each range could wait for as long as a request may take
    const registry = createRegistry(t, false)
    registry.nock = registry.nock.get('/c').reply(503)
    mockPackages(t, { a: version({ c: '^1.0.0' }), b: version({ c: '1.0.0' }), c: version(), slow: version() }, registry)
    // the edges are free to ask for each range
    mockPackages(t, { c: version() }, registry)
    const spy = spyManifest(t, 'b')
    await build(t, { dependencies: { a: '1.0.0', b: '1.0.0', slow: '1.0.0' } })
    t.equal(spy.ahead.filter(name => name === 'c').length, 1)
  })

  await t.test('can do with odd metadata', async t => {
    mockPackages(t, {
      a: version({ b: '1.0.0' }, { peerDependencies: null, peerDependenciesMeta: null }),
      b: version({ c: '1.0.0' }, { peerDependencies: { c: '1.0.0' }, peerDependenciesMeta: null }),
      c: version(null, { optionalDependencies: null }),
      slow: version(),
    })
    const spy = spyManifest(t, 'c')
    const tree = await build(t, { dependencies: { a: '1.0.0', slow: '1.0.0' } })
    t.equal(tree.children.size, 4)
    t.strictSame(spy.ahead.sort(), ['a', 'b', 'c', 'slow'])
  })

  await t.test('does not ask for names that the project provides', async t => {
    const packages = {
      a: version({ b: '^1.0.0' }),
      b: version({ c: '^1.0.0', private: '^1.0.0' }),
      c: version(),
    }
    const private_ = { 'package.json': JSON.stringify({ name: 'private', version: '1.0.0' }) }

    await t.test('as a local dependency', async t => {
      // the slow package keeps the local one from being placed before b is there
      mockPackages(t, { ...packages, slow: version() })
      spyManifest(t, 'b')
      const tree = await build(t, {
        dependencies: { a: '^1.0.0', private: 'file:./private', slow: '^1.0.0' },
      }, { files: { private: private_ } })
      t.equal(tree.children.get('private').isLink, true)
    })

    await t.test('as a workspace', async t => {
      mockPackages(t, { ...packages, slow: version() })
      spyManifest(t, 'b')
      const tree = await build(t, {
        workspaces: ['private'],
        dependencies: { a: '^1.0.0', slow: '^1.0.0' },
      }, { files: { private: private_ } })
      t.equal(tree.children.get('private').isLink, true)
    })

    await t.test('as an override', async t => {
      mockPackages(t, packages)
      const tree = await build(t, {
        dependencies: { a: '^1.0.0' },
        overrides: { b: { private: 'file:./private' } },
      }, { files: { private: private_ } })
      t.equal(tree.children.get('private').isLink, true)
    })

    for (const [type, pkg] of [
      ['local dependency', { dependencies: { other: 'file:./other' } }],
      ['workspace', { workspaces: ['other'] }],
    ]) {
      await t.test(`as a local dependency of a ${type}`, async t => {
        mockPackages(t, { ...packages, slow: version() })
        spyManifest(t, 'b')
        const dependencies = { a: '^1.0.0', private: 'file:../private', slow: '^1.0.0' }
        const other = { 'package.json': JSON.stringify({ name: 'other', version: '1.0.0', dependencies }) }
        const tree = await build(t, pkg, { files: { private: private_, other } })
        t.equal([...tree.inventory.query('name', 'b')][0].edgesOut.get('private').to.isLink, true)
      })
    }

    await t.test('for a version that is not used', async t => {
      // the newer b is only seen ahead of time, and the workspace is resolved after everything else
      mockPackages(t, {
        a: version({ b: '^1.0.0' }),
        b: [{ version: '1.0.0' }, { version: '1.1.0', dependencies: { private: '^1.0.0', c: '1.0.0' } }],
        c: version(),
        slow: version(),
      })
      spyManifest(t, 'c')
      const other = { 'package.json': JSON.stringify({ name: 'other', version: '1.0.0', dependencies: { private: 'file:../private' } }) }
      const tree = await build(t, {
        workspaces: ['other'],
        dependencies: { a: '1.0.0', b: '1.0.0', slow: '1.0.0' },
      }, { files: { private: private_, other } })
      t.equal(tree.children.get('b').version, '1.0.0')
    })

    await t.test('as an alias', async t => {
      mockPackages(t, { ...packages, '@private/pkg': version(), slow: version() })
      spyManifest(t, 'b')
      const tree = await build(t, { dependencies: { a: '^1.0.0', private: 'npm:@private/pkg@^1.0.0', slow: '^1.0.0' } })
      t.equal(tree.children.get('private').packageName, '@private/pkg')
    })
  })

  await t.test('does not ask for what is not needed', async t => {
    // none of the packages that are left out here are mocked
    mockPackages(t, {
      a: version({ bundled: '1.0.0', locked: '^1.0.0', alias: 'npm:target@^1.0.0' }, {
        bundleDependencies: ['bundled'],
        peerDependencies: { b: '1.0.0', 'optional-peer': '1.0.0' },
        peerDependenciesMeta: { 'optional-peer': { optional: true } },
      }),
      b: version(),
      slow: version(),
    })
    spyManifest(t, 'b')
    const tree = await build(t, { dependencies: { locked: '^1.0.0' } }, {
      files: {
        'package-lock.json': JSON.stringify({
          lockfileVersion: 3,
          requires: true,
          packages: {
            '': { dependencies: { locked: '^1.0.0' } },
            'node_modules/alias': { name: 'target', version: '1.0.0', resolved: 'https://registry.npmjs.org/target/-/target-1.0.0.tgz' },
            'node_modules/locked': {
              version: '1.0.0',
              resolved: 'https://registry.npmjs.org/locked/-/locked-1.0.0.tgz',
              dependencies: { alias: 'npm:target@^1.0.0' },
            },
          },
        }),
      },
      add: ['a@1.0.0', 'slow@1.0.0'],
    })
    t.strictSame([...tree.children.keys()].sort(), ['a', 'alias', 'b', 'locked', 'slow'])
  })

  await t.test('asks for what only has the name of something in the tree', async t => {
    // alias is installed as an alias of target, so neither of the two is what m depends on
    for (const name of ['alias', 'target']) {
      await t.test(name, async t => {
        mockPackages(t, {
          a: version({ m: '1.0.0' }),
          m: version({ alias: '^2.0.0', target: '^1.0.0' }),
          alias: { version: '2.0.0' },
          target: version(),
          slow: version(),
        })
        // m is not placed before this one is there
        spyManifest(t, name)
        const tree = await build(t, { dependencies: { locked: '^1.0.0' } }, {
          files: {
            'package-lock.json': JSON.stringify({
              lockfileVersion: 3,
              requires: true,
              packages: {
                '': { dependencies: { locked: '^1.0.0' } },
                'node_modules/alias': { name: 'target', version: '1.0.0', resolved: 'https://registry.npmjs.org/target/-/target-1.0.0.tgz' },
                'node_modules/locked': {
                  version: '1.0.0',
                  resolved: 'https://registry.npmjs.org/locked/-/locked-1.0.0.tgz',
                  dependencies: { alias: 'npm:target@^1.0.0' },
                },
              },
            }),
          },
          add: ['a@1.0.0', 'slow@1.0.0'],
        })
        t.strictSame([...tree.children.keys()].sort(), ['a', 'alias', 'locked', 'm', 'slow', 'target'])
      })
    }
  })

  await t.test('does not ask for what an extension takes away', async t => {
    await t.test('packageExtensions', async t => {
      mockPackages(t, { a: version({ b: '1.0.0' }, { peerDependencies: { unwanted: '1.0.0' } }), b: version(), slow: version() })
      const spy = spyManifest(t, 'a')
      const tree = await build(t, {
        dependencies: { a: '1.0.0', slow: '1.0.0' },
        packageExtensions: { a: { peerDependenciesMeta: { unwanted: { optional: true } } } },
      })
      t.strictSame([...tree.children.keys()].sort(), ['a', 'b', 'slow'])
      t.strictSame(spy.ahead, ['a', 'slow', 'b'], 'b is still asked for ahead once a is placed')
    })

    await t.test('npm-extension', async t => {
      mockPackages(t, { a: version({ unwanted: '1.0.0' }), slow: version() })
      spyManifest(t, 'a')
      const tree = await build(t, { dependencies: { a: '1.0.0', slow: '1.0.0' } }, {
        files: {
          '.npm-extension.cjs': `module.exports.transformManifest = pkg => {
            delete pkg.dependencies.unwanted
            return pkg
          }`,
        },
      })
      t.strictSame([...tree.children.keys()].sort(), ['a', 'slow'])
    })
  })

  await t.test('does not ask for an optional peer that a package in the tree can meet', async t => {
    // s@1 is placed first and does not suit z, but the s@2 of b does
    mockPackages(t, {
      a: version({ s: '^1.0.0' }),
      b: version({ s: '^2.0.0' }),
      s: ['1.0.0', '2.0.0', '3.0.0'],
      z: version({}, { peerDependencies: { s: '^2.0.0 || ^3.0.0' }, peerDependenciesMeta: { s: { optional: true } } }),
    })
    const spy = spyManifest(t)
    const tree = await build(t, { dependencies: { a: '1.0.0', b: '1.0.0', z: '1.0.0' } })
    t.equal(tree.children.get('s').version, '2.0.0')
    t.equal(spy.ahead.filter(name => name === 's').length, 2)
  })

  await t.test('does not ask for peers with legacyPeerDeps', async t => {
    mockPackages(t, { a: version({}, { peerDependencies: { b: '1.0.0' } }), slow: version() })
    spyManifest(t, 'a')
    const tree = await build(t, { dependencies: { a: '1.0.0', slow: '1.0.0' } }, { legacyPeerDeps: true })
    t.strictSame([...tree.children.keys()].sort(), ['a', 'slow'])
  })

  await t.test('asks for a package once, also with several ranges and aliases', async t => {
    mockPackages(t, {
      a: version({ c: '^1.0.0', 'c-alias': 'npm:c@1.0.0' }),
      b: version({ c: '1.0.0' }),
      c: [{ version: '1.0.0' }, { version: '1.1.0' }],
    })
    const tree = await build(t, { dependencies: { a: '1.0.0', b: '1.0.0' } })
    t.equal(tree.children.get('c-alias').version, '1.0.0')
  })

  await t.test('believes the registry when it does not have a package', async t => {
    const registry = mockPackages(t, { a: version() })
    registry.nock = registry.nock.get('/missing').reply(404)
    await t.rejects(build(t, { dependencies: { a: '1.0.0', missing: '1.0.0' } }), { code: 'E404' })
  })

  await t.test('leaves it to the edge when not all of them may use the registry', async t => {
    mockPackages(t, { a: version() })
    const spy = spyManifest(t)
    const tree = await build(t, { dependencies: { a: '1.0.0' } }, { allowRegistry: 'root' })
    t.strictSame([...tree.children.keys()], ['a'])
    t.strictSame(spy.ahead, [])
  })

  await t.test('leaves an invalid spec to the edge', async t => {
    mockPackages(t, { a: version({ b: 'not@a@spec' }) })
    await t.rejects(build(t, { dependencies: { a: '1.0.0' } }), { code: 'EINVALIDTAGNAME' })
  })

  await t.test('takes ranges that are one version in yarn.lock from one manifest', async t => {
    mockPackages(t, { a: version({ c: '^1.0.0' }), b: version({ c: '1.x' }), c: [{ version: '1.0.0' }, { version: '1.1.0' }] })
    const { manifest } = pacote
    t.teardown(() => {
      pacote.manifest = manifest
    })
    const asked = []
    pacote.manifest = (spec, ...args) => {
      asked.push(spec.raw)
      return manifest(spec, ...args)
    }
    const tree = await build(t, { dependencies: { a: '1.0.0', b: '1.0.0' } }, {
      files: {
        'yarn.lock': 'c@1.x, c@^1.0.0:\n  version "1.0.0"\n  resolved "https://registry.npmjs.org/c/-/c-1.0.0.tgz"\n',
      },
    })
    t.equal(tree.children.get('c').version, '1.0.0')
    t.strictSame(asked.sort(), ['a@1.0.0', 'b@1.0.0', 'c@1.0.0'])
  })

  await t.test('leaves what yarn.lock takes from somewhere else to the edge', async t => {
    // allowed for the root only, so a request that does not say that it is for the root would fail with EALLOWREMOTE
    const registry = createRegistry(t, false)
    registry.nock = registry.nock.get('/remote.tgz').reply(404)
    const spy = spyManifest(t)
    await t.rejects(build(t, { dependencies: { a: '^1.0.0' } }, {
      files: {
        'yarn.lock': 'a@^1.0.0:\n  version "1.0.0"\n  resolved "https://registry.npmjs.org/remote.tgz"\n',
      },
      allowRemote: 'root',
    }), { code: 'E404' })
    t.strictSame(spy.ahead, [])
  })
})

t.test('does not ask the registry for a workspace that satisfies a dep', async t => {
  // a now wants the newer b, which is the workspace, but still has an old copy in the lockfile
  const { manifest } = pacote
  t.teardown(() => {
    pacote.manifest = manifest
  })
  pacote.manifest = async spec => t.fail(`${spec} was asked for`)
  const path = t.testdir({
    'package.json': JSON.stringify({ workspaces: ['packages/*'] }),
    'package-lock.json': JSON.stringify({
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': { workspaces: ['packages/*'] },
        'node_modules/a': { resolved: 'packages/a', link: true },
        'node_modules/b': { resolved: 'packages/b', link: true },
        'packages/a': { name: 'a', version: '1.0.0', dependencies: { b: '^1.0.0' } },
        'packages/a/node_modules/b': {
          version: '1.0.0',
          resolved: 'https://registry.npmjs.org/b/-/b-1.0.0.tgz',
        },
        'packages/b': { name: 'b', version: '2.0.0' },
      },
    }),
    packages: {
      a: {
        'package.json': JSON.stringify({ name: 'a', version: '1.0.0', dependencies: { b: '^2.0.0' } }),
      },
      b: {
        'package.json': JSON.stringify({ name: 'b', version: '2.0.0' }),
      },
    },
  })

  // disable treeCheck since it fails while the old copy is replaced, with or without a request
  const ArboristNoTreeCheck = t.mock('../../lib/arborist', {
    '../../lib/tree-check.js': tree => tree,
  })
  const tree = await new ArboristNoTreeCheck({ path, cache }).buildIdealTree()
  t.notOk(tree.inventory.get('packages/a/node_modules/b'), 'the old copy is gone')
  t.ok(tree.inventory.get('packages/b'), 'the workspace is used')
})

t.test('do not continually re-resolve deps that failed to load', async t => {
  const path = t.testdir({
    node_modules: {
      '@isaacs': {
        'this-does-not-exist-actually': {
          'package.json': JSON.stringify({
            name: '@isaacs/this-does-not-exist-actually',
            version: '1.0.0',
          }),
        },
        'depends-on-load-failer': {
          'package.json': JSON.stringify({
            name: '@isaacs/depends-on-load-failer',
            version: '1.0.0',
            dependencies: {
              '@isaacs/this-does-not-exist-actually': '1.x',
            },
          }),
        },
      },
    },
    'package.json': JSON.stringify({
      name: 'my-project',
      version: '1.2.3',
      dependencies: {
        '@isaacs/depends-on-load-failer': '1.x',
        '@isaacs/this-does-not-exist-actually': '1.x',
      },
    }),
  })
  createRegistry(t, true)
  const arb = newArb(path)
  await t.rejects(() => arb.buildIdealTree({
    add: ['@isaacs/this-does-not-exist-actually@2.x'],
  }), { code: 'E404' })
})

t.test('update a node if it is bundled by the root project', async t => {
  const path = t.testdir({
    node_modules: {
      abbrev: {
        'package.json': JSON.stringify({
          name: 'abbrev',
          version: '1.0.0',
        }),
      },
    },
    'package.json': JSON.stringify({
      bundleDependencies: ['abbrev'],
      dependencies: {
        abbrev: '1',
      },
    }),
  })
  createRegistry(t, true)
  const arb = newArb(path)
  await arb.buildIdealTree({ update: ['abbrev'] })
  t.equal(arb.idealTree.children.get('abbrev').version, '1.1.1')
})

t.test('more peer dep conflicts', async t => {
  // each of these is installed and should pass in force mode,
  // fail in strictPeerDeps mode, and pass/fail based on the
  // 'error' field in non-strict/non-forced mode.
  const cases = Object.entries({
    'this is fine': {
      pkg: {
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-x': '3',
        },
      },
      error: false,
      resolvable: true,
    },

    'prod dep directly on conflicted peer, newer': {
      pkg: {
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-a': '1',
          '@isaacs/testing-peer-dep-conflict-chain-b': '2',
        },
      },
      error: true,
    },

    'prod dep directly on conflicted peer, older': {
      pkg: {
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-a': '2',
          '@isaacs/testing-peer-dep-conflict-chain-b': '1',
        },
      },
      error: true,
    },

    'prod dep directly on conflicted peer, full peer set, newer': {
      pkg: {
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-a': '1',
          '@isaacs/testing-peer-dep-conflict-chain-b': '2',
          '@isaacs/testing-peer-dep-conflict-chain-c': '2',
          '@isaacs/testing-peer-dep-conflict-chain-d': '2',
          '@isaacs/testing-peer-dep-conflict-chain-e': '2',
        },
      },
      error: true,
    },

    'prod dep directly on conflicted peer, full peer set, older': {
      pkg: {
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-a': '2',
          '@isaacs/testing-peer-dep-conflict-chain-b': '1',
          '@isaacs/testing-peer-dep-conflict-chain-c': '1',
          '@isaacs/testing-peer-dep-conflict-chain-d': '1',
          '@isaacs/testing-peer-dep-conflict-chain-e': '1',
        },
      },
      error: true,
    },

    'prod dep directly on conflicted peer, meta peer set, older': {
      pkg: {
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-e': '2',
          '@isaacs/testing-peer-dep-conflict-chain-m': '2',
          '@isaacs/testing-peer-dep-conflict-chain-b': '1',
          '@isaacs/testing-peer-dep-conflict-chain-l': '1',
        },
      },
      error: true,
    },

    'dep indirectly on conflicted peer': {
      pkg: {
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-a': '1',
          '@isaacs/testing-peer-dep-conflict-chain-w': '2',
        },
      },
      error: true,
    },

    'collision forcing duplication, order 1': {
      pkg: {
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-j': '1',
          '@isaacs/testing-peer-dep-conflict-chain-v': '2',
        },
      },
      error: false,
      resolvable: true,
    },

    'collision forcing duplication, order 2': {
      pkg: {
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-a': '2',
          '@isaacs/testing-peer-dep-conflict-chain-j': '1',
        },
      },
      error: false,
      resolvable: true,
    },

    'collision forcing duplication via add, order 1': {
      pkg: {
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-j': '1',
        },
      },
      add: ['@isaacs/testing-peer-dep-conflict-chain-a@2'],
      error: false,
      resolvable: true,
    },

    'collision forcing duplication via add, order 2': {
      pkg: {
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-j': '1',
        },
      },
      add: ['@isaacs/testing-peer-dep-conflict-chain-v@2'],
      error: false,
      resolvable: true,
    },

    'collision forcing metadep duplication, order 1': {
      pkg: {
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-ii': '1',
          '@isaacs/testing-peer-dep-conflict-chain-j': '2',
        },
      },
      error: false,
      resolvable: true,
    },

    'collision forcing metadep duplication, order 2': {
      pkg: {
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-i': '1',
          '@isaacs/testing-peer-dep-conflict-chain-jj': '2',
        },
      },
      error: false,
      resolvable: true,
    },

    'direct collision forcing metadep duplication, order 1': {
      pkg: {
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-jj': '1',
          '@isaacs/testing-peer-dep-conflict-chain-j': '2',
        },
      },
      error: false,
      resolvable: true,
    },

    'direct collision forcing metadep duplication, order 2': {
      pkg: {
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-j': '1',
          '@isaacs/testing-peer-dep-conflict-chain-jj': '2',
        },
      },
      error: false,
      resolvable: true,
    },

    'dep with conflicting peers': {
      pkg: {
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-p': '1',
        },
      },
      // XXX should this be false?  it's not OUR fault, after all?
      // but it is a conflict in a peerSet that the root is sourcing.
      error: true,
    },

    'metadeps with conflicting peers': {
      pkg: {
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-p': '2',
        },
      },
      error: false,
    },

    'metadep conflict that warns because source is target': {
      pkg: {
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-i': '1',
          '@isaacs/testing-peer-dep-conflict-chain-p': '2',
        },
      },
      error: false,
      resolvable: false,
    },

    'metadep conflict triggering the peerConflict code path': {
      pkg: {
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-v': '1',
          '@isaacs/testing-peer-dep-conflict-chain-y': '2',
        },
      },
      error: true,
      resolvable: false,
    },

    'metadep conflict triggering the peerConflict code path, order 2': {
      pkg: {
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-v': '2',
          '@isaacs/testing-peer-dep-conflict-chain-y': '1',
        },
      },
      error: true,
      resolvable: false,
    },

    'conflict on root edge, order 1': {
      pkg: {
        name: '@isaacs/testing-peer-dep-conflict-chain-a',
        version: '2.3.4',
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-a': 'file:.',
          '@isaacs/testing-peer-dep-conflict-chain-d': '1',
        },
      },
      error: true,
      resolvable: false,
    },
    'conflict on root edge, order 2': {
      pkg: {
        name: '@isaacs/testing-peer-dep-conflict-chain-d',
        version: '2.3.4',
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-a': '1',
          '@isaacs/testing-peer-dep-conflict-chain-d': 'file:.',
        },
      },
      error: true,
      resolvable: false,
    },

    'metadep without conflicts, partly overlapping peerSets, resolvable': {
      pkg: {
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-v': '4',
          '@isaacs/testing-peer-dep-conflict-chain-y': '1',
        },
      },
      error: false,
      resolvable: true,
    },
    'metadep without conflicts, partly overlapping peerSets, resolvable order 2': {
      pkg: {
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-v': '1',
          '@isaacs/testing-peer-dep-conflict-chain-y': '4',
        },
      },
      error: false,
      resolvable: true,
    },
    'peerDep replacement of top level dep with different version resulting detached top level dep': {
      pkg: {
        description: 'a@ -> (PeerOptional(b, c, dep, dep))  b -> ( Peer(a) ) c -> ( Peer(a) )',
        devDependencies: {
          '@test/a': '^1.1.0',
          '@test/b': '1.1.0',
        },
      },
      error: false,
      resolvable: true },
  })

  createRegistry(t, true)
  for (const [name, { pkg, error, resolvable, add }] of cases) {
    await t.test(name, { buffer: true }, async t => {
      const path = t.testdir({
        'package.json': JSON.stringify(pkg),
      })
      const warnings = []
      const log = {
        silly: () => {},
        http: () => {},
        info: () => {},
        notice: () => {},
        error: () => {},
        warn: (...msg) => warnings.push(normalizePaths(msg)),
      }
      const strict = newArb(path, { strictPeerDeps: true })
      const force = newArb(path, { force: true })
      const def = newArb(path, { log })

      // cannot do this in parallel on Windows machines, or it
      // crashes in CI with an EBUSY error when it tries to read
      // from the registry mock contents.
      const results = process.platform !== 'win32' ? await Promise.all([
        strict.buildIdealTree({ add }).catch(er => er),
        force.buildIdealTree({ add }).catch(er => er),
        def.buildIdealTree({ add }).catch(er => er),
      ]) : [
        await strict.buildIdealTree({ add }).catch(er => er),
        await force.buildIdealTree({ add }).catch(er => er),
        await def.buildIdealTree({ add }).catch(er => er),
      ]

      const [strictRes, forceRes, defRes] = results

      if (!resolvable) {
        if (!(strictRes instanceof Error)) {
          console.error(printTree(strictRes))
        }
        t.match(strictRes, { code: 'ERESOLVE' })
      } else if (strictRes instanceof Error) {
        t.fail('should not get error in strict mode', { error: strictRes })
      } else {
        t.matchSnapshot(printTree(strictRes), 'strict result')
      }

      if (forceRes instanceof Error) {
        t.fail('should not get error when forced', { error: forceRes })
      } else {
        t.matchSnapshot(printTree(forceRes), 'force result')
      }

      if (error) {
        if (!(defRes instanceof Error)) {
          console.error(printTree(defRes))
        }
        t.match(defRes, { code: 'ERESOLVE' })
      } else if (defRes instanceof Error) {
        t.fail('should not get error in default mode', { error: defRes })
      } else {
        if (resolvable) {
          t.strictSame(warnings, [])
        } else {
          t.matchSnapshot(warnings, 'warnings')
        }
        warnings.length = 0
        t.matchSnapshot(printTree(defRes), 'default result')
      }
    })
  }
})

t.test('cases requiring peer sets to be nested', async t => {
  const cases = [
    'multi',
    'simple',
  ]
  for (const c of cases) {
    await t.test(c, async t => {
      createRegistry(t, true)
      const path = resolve(`${fixtures}/testing-peer-dep-nesting/${c}`)
      t.matchSnapshot(await printIdeal(path))
    })
  }
})

t.test('make sure yargs works', async t => {
  // While I generally find it's best to use reduced unit tests, to run
  // tests faster and force us to fully understand a problem, yargs has
  // been a bountiful source of complicated eslint peerDep issues.
  const yargs = resolve(fixtures, 'yargs')
  createRegistry(t, true)
  t.matchSnapshot(await printIdeal(yargs), 'yargs should build fine')
})

t.test('allow updating when peer outside of explicit update set', async t => {
  // see https://github.com/npm/cli/issues/2000
  await t.test('valid, no force required', async t => {
    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'x',
        version: '1.0.0',
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-a': '1',
          '@isaacs/testing-peer-dep-conflict-chain-single-a': '^1.0.1',
          '@isaacs/testing-peer-dep-conflict-chain-single-b': '^1.0.1',
        },
      }),
      'package-lock.json': JSON.stringify({
        name: 'x',
        version: '1.0.0',
        lockfileVersion: 2,
        requires: true,
        packages: {
          '': {
            dependencies: {
              '@isaacs/testing-peer-dep-conflict-chain-a': '1',
              '@isaacs/testing-peer-dep-conflict-chain-single-a': '^1.0.1',
              '@isaacs/testing-peer-dep-conflict-chain-single-b': '^1.0.1',
            },
          },
          'node_modules/@isaacs/testing-peer-dep-conflict-chain-a': {
            version: '1.0.0',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-a/-/testing-peer-dep-conflict-chain-a-1.0.0.tgz',
            integrity: 'sha512-yUUG0Sem+AzNZ0uPXmEZN/GHHMmAg3kbM/zrijnd+tAAKVV5PhWXVUuLKJ3Q6wSAxz3WuYG08OaJl3lpV4UFOA==',
            peerDependencies: {
              '@isaacs/testing-peer-dep-conflict-chain-b': '1',
            },
          },
          'node_modules/@isaacs/testing-peer-dep-conflict-chain-b': {
            version: '1.0.0',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-b/-/testing-peer-dep-conflict-chain-b-1.0.0.tgz',
            integrity: 'sha512-tbsZ8No4L7h5YiIqDwGlJ14dg44oG4ZstF/wx7eZKUlnZax392thEeac5MNGFsv1T0Uqtiby9+SdpIRpejrHSw==',
            peer: true,
            peerDependencies: {
              '@isaacs/testing-peer-dep-conflict-chain-c': '1',
            },
          },
          'node_modules/@isaacs/testing-peer-dep-conflict-chain-c': {
            version: '1.0.0',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-c/-/testing-peer-dep-conflict-chain-c-1.0.0.tgz',
            integrity: 'sha512-173OUwUJK8QN4CGTF+oPHwoOHbUzgxjC3tzg2kBVLE/eak02ZXJrW9l4LmW03vqcToADVhsVMcFLIaAb6yd1mQ==',
            peer: true,
            peerDependencies: {
              '@isaacs/testing-peer-dep-conflict-chain-d': '1',
            },
          },
          'node_modules/@isaacs/testing-peer-dep-conflict-chain-d': {
            version: '1.0.0',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-d/-/testing-peer-dep-conflict-chain-d-1.0.0.tgz',
            integrity: 'sha512-zOtmaure/xJHmz7yGU7T33hjV6MZpo8Y6v1GuxDBx0PbqGoCxxCMacNtTUsEL5Sj8T19r5UShGZQmirNqPuhww==',
            peer: true,
            peerDependencies: {
              '@isaacs/testing-peer-dep-conflict-chain-e': '1',
            },
          },
          'node_modules/@isaacs/testing-peer-dep-conflict-chain-e': {
            version: '1.0.0',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-e/-/testing-peer-dep-conflict-chain-e-1.0.0.tgz',
            integrity: 'sha512-EDuAVgd6DBGe2tKQKdQt7Z6RoptSWQem4W++F+bqC31E0JuRVJHu44sENtIviUGsi0jVJS5xD75cL6kvvbaw/Q==',
            peer: true,
            peerDependencies: {
              '@isaacs/testing-peer-dep-conflict-chain-a': '1',
            },
          },
          'node_modules/@isaacs/testing-peer-dep-conflict-chain-single-a': {
            version: '1.0.1',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-single-a/-/testing-peer-dep-conflict-chain-single-a-1.0.1.tgz',
            integrity: 'sha512-NLHsR3z4e5I7+IXbe8l0SXDSdsghDtbsCMAG3deh21djZAH4dawx0bR/V/knYDrd0OZWdr0jDhivmVm42SmB1w==',
            peerDependencies: {
              '@isaacs/testing-peer-dep-conflict-chain-a': '1',
            },
          },
          'node_modules/@isaacs/testing-peer-dep-conflict-chain-single-b': {
            version: '1.0.1',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-single-b/-/testing-peer-dep-conflict-chain-single-b-1.0.1.tgz',
            integrity: 'sha512-cyXyBAMPJWv28bHI0cJrer64eqQsM59CR+/ideNwthD5X5hZVyvVMTpuai7noDA34jllf9Xgb+jcPgt2xmvR6A==',
            peerDependencies: {
              '@isaacs/testing-peer-dep-conflict-chain-a': '1',
              '@isaacs/testing-peer-dep-conflict-chain-single-a': '1',
            },
          },
        },
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-a': {
            version: '1.0.0',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-a/-/testing-peer-dep-conflict-chain-a-1.0.0.tgz',
            integrity: 'sha512-yUUG0Sem+AzNZ0uPXmEZN/GHHMmAg3kbM/zrijnd+tAAKVV5PhWXVUuLKJ3Q6wSAxz3WuYG08OaJl3lpV4UFOA==',
            requires: {},
          },
          '@isaacs/testing-peer-dep-conflict-chain-b': {
            version: '1.0.0',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-b/-/testing-peer-dep-conflict-chain-b-1.0.0.tgz',
            integrity: 'sha512-tbsZ8No4L7h5YiIqDwGlJ14dg44oG4ZstF/wx7eZKUlnZax392thEeac5MNGFsv1T0Uqtiby9+SdpIRpejrHSw==',
            peer: true,
            requires: {},
          },
          '@isaacs/testing-peer-dep-conflict-chain-c': {
            version: '1.0.0',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-c/-/testing-peer-dep-conflict-chain-c-1.0.0.tgz',
            integrity: 'sha512-173OUwUJK8QN4CGTF+oPHwoOHbUzgxjC3tzg2kBVLE/eak02ZXJrW9l4LmW03vqcToADVhsVMcFLIaAb6yd1mQ==',
            peer: true,
            requires: {},
          },
          '@isaacs/testing-peer-dep-conflict-chain-d': {
            version: '1.0.0',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-d/-/testing-peer-dep-conflict-chain-d-1.0.0.tgz',
            integrity: 'sha512-zOtmaure/xJHmz7yGU7T33hjV6MZpo8Y6v1GuxDBx0PbqGoCxxCMacNtTUsEL5Sj8T19r5UShGZQmirNqPuhww==',
            peer: true,
            requires: {},
          },
          '@isaacs/testing-peer-dep-conflict-chain-e': {
            version: '1.0.0',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-e/-/testing-peer-dep-conflict-chain-e-1.0.0.tgz',
            integrity: 'sha512-EDuAVgd6DBGe2tKQKdQt7Z6RoptSWQem4W++F+bqC31E0JuRVJHu44sENtIviUGsi0jVJS5xD75cL6kvvbaw/Q==',
            peer: true,
            requires: {},
          },
          '@isaacs/testing-peer-dep-conflict-chain-single-a': {
            version: '1.0.1',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-single-a/-/testing-peer-dep-conflict-chain-single-a-1.0.1.tgz',
            integrity: 'sha512-NLHsR3z4e5I7+IXbe8l0SXDSdsghDtbsCMAG3deh21djZAH4dawx0bR/V/knYDrd0OZWdr0jDhivmVm42SmB1w==',
            requires: {},
          },
          '@isaacs/testing-peer-dep-conflict-chain-single-b': {
            version: '1.0.1',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-single-b/-/testing-peer-dep-conflict-chain-single-b-1.0.1.tgz',
            integrity: 'sha512-cyXyBAMPJWv28bHI0cJrer64eqQsM59CR+/ideNwthD5X5hZVyvVMTpuai7noDA34jllf9Xgb+jcPgt2xmvR6A==',
            requires: {},
          },
        },
      }),
    })
    createRegistry(t, true)
    t.matchSnapshot(await printIdeal(path, {
      add: [
        '@isaacs/testing-peer-dep-conflict-chain-single-a@2',
        '@isaacs/testing-peer-dep-conflict-chain-single-b@2',
      ],
    }))
  })

  await t.test('conflict, but resolves appropriately with --force', async t => {
    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'x',
        version: '1.0.0',
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-a': '2',
          '@isaacs/testing-peer-dep-conflict-chain-single-a': '^1.0.1',
          '@isaacs/testing-peer-dep-conflict-chain-single-b': '^1.0.1',
        },
      }),
      'package-lock.json': JSON.stringify({
        name: 'x',
        lockfileVersion: 2,
        requires: true,
        packages: {
          '': {
            dependencies: {
              '@isaacs/testing-peer-dep-conflict-chain-a': '2',
              '@isaacs/testing-peer-dep-conflict-chain-single-a': '^1.0.1',
              '@isaacs/testing-peer-dep-conflict-chain-single-b': '^1.0.1',
            },
          },
          'node_modules/@isaacs/testing-peer-dep-conflict-chain-a': {
            version: '2.0.0',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-a/-/testing-peer-dep-conflict-chain-a-2.0.0.tgz',
            integrity: 'sha512-B1L3NDBf8/nZSDM+E0AmotxaSGi5e/EUPRpoGLS0nAqulv3itMULe7s4VREyuS195j4JlhJEaz9C8idB9mA8Bw==',
            peerDependencies: {
              '@isaacs/testing-peer-dep-conflict-chain-b': '2',
            },
          },
          'node_modules/@isaacs/testing-peer-dep-conflict-chain-b': {
            version: '2.0.0',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-b/-/testing-peer-dep-conflict-chain-b-2.0.0.tgz',
            integrity: 'sha512-6Lh4Gj5Nl5i+IhYxCjBmD5acTRkSni5m/wjXZCVaj0xJUVaNO+MprVlktUc0w1WN8E6CM4yhrkVdFTMDxBIZ0Q==',
            peer: true,
            peerDependencies: {
              '@isaacs/testing-peer-dep-conflict-chain-c': '2',
            },
          },
          'node_modules/@isaacs/testing-peer-dep-conflict-chain-c': {
            version: '2.0.0',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-c/-/testing-peer-dep-conflict-chain-c-2.0.0.tgz',
            integrity: 'sha512-iRawfr15PBTW8PHYySyCF/DvgNuEy8hCZQfWkLrdfiQvJfbMWsbSLAdX2HBT2hh0pefc0v+vBKpuhPi/jy6pvQ==',
            peer: true,
            peerDependencies: {
              '@isaacs/testing-peer-dep-conflict-chain-d': '2',
            },
          },
          'node_modules/@isaacs/testing-peer-dep-conflict-chain-d': {
            version: '2.0.0',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-d/-/testing-peer-dep-conflict-chain-d-2.0.0.tgz',
            integrity: 'sha512-zDS6IzO10KmLdtrG1m8M5wZ8wzmHPWaUBc4QaqptvI/nhLrgcH8OZB0hoMmK8tQg4MalbOyam4EdKOg7u9kGGg==',
            peer: true,
            peerDependencies: {
              '@isaacs/testing-peer-dep-conflict-chain-e': '2',
            },
          },
          'node_modules/@isaacs/testing-peer-dep-conflict-chain-e': {
            version: '2.0.0',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-e/-/testing-peer-dep-conflict-chain-e-2.0.0.tgz',
            integrity: 'sha512-HEcKq/WWndty//qXYNL9TxDve0FAJqSPAAFU7t6Hm5AtluOGmIPiGUf7Ei9HGe60iBrrfmnzSxfFRG7j0SbW9Q==',
            peer: true,
            peerDependencies: {
              '@isaacs/testing-peer-dep-conflict-chain-a': '2',
            },
          },
          'node_modules/@isaacs/testing-peer-dep-conflict-chain-single-a': {
            version: '1.0.1',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-single-a/-/testing-peer-dep-conflict-chain-single-a-1.0.1.tgz',
            integrity: 'sha512-NLHsR3z4e5I7+IXbe8l0SXDSdsghDtbsCMAG3deh21djZAH4dawx0bR/V/knYDrd0OZWdr0jDhivmVm42SmB1w==',
            peerDependencies: {
              '@isaacs/testing-peer-dep-conflict-chain-a': '1',
            },
          },
          'node_modules/@isaacs/testing-peer-dep-conflict-chain-single-b': {
            version: '1.0.1',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-single-b/-/testing-peer-dep-conflict-chain-single-b-1.0.1.tgz',
            integrity: 'sha512-cyXyBAMPJWv28bHI0cJrer64eqQsM59CR+/ideNwthD5X5hZVyvVMTpuai7noDA34jllf9Xgb+jcPgt2xmvR6A==',
            peerDependencies: {
              '@isaacs/testing-peer-dep-conflict-chain-a': '1',
              '@isaacs/testing-peer-dep-conflict-chain-single-a': '1',
            },
          },
        },
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-a': {
            version: '2.0.0',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-a/-/testing-peer-dep-conflict-chain-a-2.0.0.tgz',
            integrity: 'sha512-B1L3NDBf8/nZSDM+E0AmotxaSGi5e/EUPRpoGLS0nAqulv3itMULe7s4VREyuS195j4JlhJEaz9C8idB9mA8Bw==',
            requires: {},
          },
          '@isaacs/testing-peer-dep-conflict-chain-b': {
            version: '2.0.0',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-b/-/testing-peer-dep-conflict-chain-b-2.0.0.tgz',
            integrity: 'sha512-6Lh4Gj5Nl5i+IhYxCjBmD5acTRkSni5m/wjXZCVaj0xJUVaNO+MprVlktUc0w1WN8E6CM4yhrkVdFTMDxBIZ0Q==',
            peer: true,
            requires: {},
          },
          '@isaacs/testing-peer-dep-conflict-chain-c': {
            version: '2.0.0',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-c/-/testing-peer-dep-conflict-chain-c-2.0.0.tgz',
            integrity: 'sha512-iRawfr15PBTW8PHYySyCF/DvgNuEy8hCZQfWkLrdfiQvJfbMWsbSLAdX2HBT2hh0pefc0v+vBKpuhPi/jy6pvQ==',
            peer: true,
            requires: {},
          },
          '@isaacs/testing-peer-dep-conflict-chain-d': {
            version: '2.0.0',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-d/-/testing-peer-dep-conflict-chain-d-2.0.0.tgz',
            integrity: 'sha512-zDS6IzO10KmLdtrG1m8M5wZ8wzmHPWaUBc4QaqptvI/nhLrgcH8OZB0hoMmK8tQg4MalbOyam4EdKOg7u9kGGg==',
            peer: true,
            requires: {},
          },
          '@isaacs/testing-peer-dep-conflict-chain-e': {
            version: '2.0.0',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-e/-/testing-peer-dep-conflict-chain-e-2.0.0.tgz',
            integrity: 'sha512-HEcKq/WWndty//qXYNL9TxDve0FAJqSPAAFU7t6Hm5AtluOGmIPiGUf7Ei9HGe60iBrrfmnzSxfFRG7j0SbW9Q==',
            peer: true,
            requires: {},
          },
          '@isaacs/testing-peer-dep-conflict-chain-single-a': {
            version: '1.0.1',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-single-a/-/testing-peer-dep-conflict-chain-single-a-1.0.1.tgz',
            integrity: 'sha512-NLHsR3z4e5I7+IXbe8l0SXDSdsghDtbsCMAG3deh21djZAH4dawx0bR/V/knYDrd0OZWdr0jDhivmVm42SmB1w==',
            requires: {},
          },
          '@isaacs/testing-peer-dep-conflict-chain-single-b': {
            version: '1.0.1',
            resolved: 'https://registry.npmjs.org/@isaacs/testing-peer-dep-conflict-chain-single-b/-/testing-peer-dep-conflict-chain-single-b-1.0.1.tgz',
            integrity: 'sha512-cyXyBAMPJWv28bHI0cJrer64eqQsM59CR+/ideNwthD5X5hZVyvVMTpuai7noDA34jllf9Xgb+jcPgt2xmvR6A==',
            requires: {},
          },
        },
      }),
    })
    createRegistry(t, true)
    t.matchSnapshot(await printIdeal(path, {
      force: true,
      add: [
        '@isaacs/testing-peer-dep-conflict-chain-single-a@2',
        '@isaacs/testing-peer-dep-conflict-chain-single-b@2',
      ],
    }), 'succeed if force applied')
    await t.rejects(printIdeal(path, {
      add: [
        '@isaacs/testing-peer-dep-conflict-chain-single-a@2',
        '@isaacs/testing-peer-dep-conflict-chain-single-b@2',
      ],
    }), 'fail without force')
  })
})

t.test('carbonium eslint conflicts', async t => {
  const path = resolve(fixtures, 'carbonium')
  createRegistry(t, true)
  t.matchSnapshot(await printIdeal(path, {
    add: [
      '@typescript-eslint/eslint-plugin@4',
      '@typescript-eslint/parser@4',
    ],
  }))
})

t.test('peerOptionals that are devDeps or explicit request', async t => {
  const path = resolve(fixtures, 'peer-optional-installs')
  createRegistry(t, true)
  const arb = newArb(path)
  const tree = await arb.buildIdealTree({ add: ['abbrev'] })
  t.matchSnapshot(printTree(tree), 'should install the abbrev dep')
  t.ok(tree.children.get('abbrev'), 'should install abbrev dep')

  t.matchSnapshot(await printIdeal(path, {
    add: ['wrappy'],
    saveType: 'dev',
  }), 'should install the wrappy dep, and not remove from peerDeps')
})

t.test('weird thing when theres a link to ..', async t => {
  // don't set the fsParent of x to y, that's just not how trees work.
  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'x',
      version: '1.2.3',
    }),
    y: {
      'package.json': JSON.stringify({
        name: 'y',
        version: '1.2.3',
        dependencies: {
          x: 'file:../',
        },
      }),
    },
  }) + '/y'
  createRegistry(t, false)
  const arb = newArb(path)
  const tree = await arb.buildIdealTree()
  t.equal(tree.children.get('x').target.fsParent, null)
})

t.test('always prefer deduping peer deps', async t => {
  // ink 3.8.0 peer depends on react >=16.8.0, and has deps that peerDepend
  // on react 16.x, so we need to ensure that they get deduped up a level.
  const path = t.testdir({
    'package.json': JSON.stringify({
      dependencies: {
        '@pmmmwh/react-refresh-webpack-plugin': '0.4.2',
        ink: '3.0.8',
        'react-reconciler': '0.25.0',
      },
    }),
  })
  createRegistry(t, true)
  t.matchSnapshot(await printIdeal(path))
})

t.test('do not ever nest peer deps underneath their dependent ever', async t => {
  // ink 3.8.0 peer depends on react >=16.8.0, and has deps that peerDepend
  // on react 16.x, so we need to ensure that they fail when they cannot be
  // deduped up a level.  Tests for a bug where react 16 would end up nested
  // underneath ink, even though it is a peerDep.
  const path = t.testdir({
    'package.json': JSON.stringify({
      dependencies: {
        treport: '1.0.2',
        // this peer depends on react 17
        'react-reconciler': '0.26.0',
      },
    }),
  })
  createRegistry(t, true)
  await t.rejects(printIdeal(path), { code: 'ERESOLVE' })
})

t.test('properly fail on conflicted peerOptionals', async t => {
  // react-refresh-webpack-plugin has a peerOptional dep on
  // type-fest 0.13.0, but the root package is stipulating 0.12
  // we would not normally install type-fest, but if we DO install it,
  // it must not be a version that conflicts.
  const path = t.testdir({
    'package.json': JSON.stringify({
      dependencies: {
        '@pmmmwh/react-refresh-webpack-plugin': '0.4.2',
        'type-fest': '^0.12.0',
      },
    }),
  })
  createRegistry(t, true)
  await t.rejects(printIdeal(path), { code: 'ERESOLVE' })
})

t.test('properly assign fsParent when paths have .. in them', async t => {
  const path = resolve(fixtures, 'fs-parent-dots/x/y/z')
  createRegistry(t, false)
  const arb = newArb(path)
  const tree = await arb.buildIdealTree()
  t.matchSnapshot(printTree(tree))
  for (const child of tree.children.values()) {
    t.equal(child.isLink, true, 'all children should be links')
    t.equal(tree.inventory.has(child.target), true, 'target should be known')
  }
  for (const node of tree.inventory.filter(n => n.isLink)) {
    const { target } = node
    if (target.location === '../..') {
      t.equal(target.fsParent, null, '../.. has no fsParent')
    } else {
      t.equal(tree.inventory.has(target.fsParent), true, 'other targets have fsParent')
    }
  }
})

t.test('update global', async t => {
  // global root
  // ├─┬ @isaacs/testing-dev-optional-flags@1.0.0
  // │ ├── own-or@1.0.0
  // │ └── wrappy@1.0.2
  // └─┬ once@1.3.1
  //   └── wrappy@1.0.1

  const path = t.testdir({
    node_modules: {
      '@isaacs': {
        'testing-dev-optional-flags': {
          'package.json': JSON.stringify({
            name: '@isaacs/testing-dev-optional-flags',
            version: '1.0.0',
            dependencies: {
              wrappy: '^1.0.2',
              'own-or': '^1.0.0',
            },
          }),
          node_modules: {
            'own-or': {
              'package.json': JSON.stringify({
                name: 'own-or',
                version: '1.0.0',
              }),
            },
            wrappy: {
              'package.json': JSON.stringify({
                name: 'wrappy',
                version: '1.0.0',
              }),
            },
          },
        },
      },
      once: {
        'package.json': JSON.stringify({
          name: 'once',
          version: '1.3.1',
          dependencies: {
            wrappy: '1',
          },
        }),
        node_modules: {
          wrappy: {
            'package.json': JSON.stringify({
              name: 'wrappy',
              version: '1.0.1',
            }),
          },
        },
      },
    },
  })

  createRegistry(t, true)
  t.matchSnapshot(await printIdeal(path, { global: true, update: ['abbrev'] }),
    'updating missing dep should have no effect, but fix the invalid node')

  t.matchSnapshot(await printIdeal(path, { global: true, update: ['wrappy'] }),
    'updating sub-dep has no effect, but fixes the invalid node')

  const invalidArgs = [
    'once@1.4.0',
    'once@next',
    'once@^1.0.0',
    'once@>=2.0.0',
    'once@2',
  ]
  for (const updateName of invalidArgs) {
    await t.rejects(
      printIdeal(path, { global: true, update: [updateName] }),
      { code: 'EUPDATEARGS' },
      'should throw an error when using semver ranges'
    )
  }

  t.matchSnapshot(await printIdeal(path, { global: true, update: ['once'] }),
    'update a single dep, also fixes the invalid node')
  t.matchSnapshot(await printIdeal(path, { global: true, update: true }),
    'update all the deps')
})

t.test('update global when nothing in global', async t => {
  const path = t.testdir({
    no_nm: {},
    empty_nm: {
      node_modules: {},
    },
  })
  createRegistry(t, false)
  const opts = { global: true, update: true }
  t.matchSnapshot(await printIdeal(path + '/no_nm', opts),
    'update without node_modules')
  t.matchSnapshot(await printIdeal(path + '/empty_nm', opts),
    'update with empty node_modules')
})

t.test('update global ignores hidden node_modules entries', async t => {
  const path = t.testdir({
    node_modules: {
      '.hidden-non-package': {
        node_modules: {},
      },
      '@scope': {
        '.retired-package': {
          node_modules: {},
        },
      },
      once: {
        'package.json': JSON.stringify({
          name: 'once',
          version: '1.3.1',
          dependencies: {
            wrappy: '1',
          },
        }),
        node_modules: {
          wrappy: {
            'package.json': JSON.stringify({
              name: 'wrappy',
              version: '1.0.1',
            }),
          },
        },
      },
    },
  })
  createRegistry(t, true)
  const tree = await buildIdeal(path, { global: true, update: true })
  const deps = tree.target.package.dependencies
  t.notOk(deps['.hidden-non-package'], 'hidden entries are not queued for global update')
  t.notOk(deps['@scope/.retired-package'], 'retired scoped entries are not queued for global update')
  t.equal(deps.once, '*', 'visible global packages are queued for global update')
})

t.test('peer dep that needs to be replaced', async t => {
  // this verifies that the webpack 5 that gets placed by default for
  // the initial dep will be successfully replaced by webpack 4 that
  // webpack-dev-server needs, even though webpack 5 has a dep that
  // peer-depends back on it.
  const path = t.testdir({
    'package.json': JSON.stringify({
      dependencies: {
        '@pmmmwh/react-refresh-webpack-plugin': '^0.4.3',
        'webpack-dev-server': '^3.11.0',
      },
    }),
  })
  createRegistry(t, true)
  t.matchSnapshot(await printIdeal(path))
})

t.test('transitive conflicted peer dependency', async t => {
  // see test/fixtures/testing-transitive-conflicted-peer/README.md
  // for a thorough explanation.
  const path = t.testdir({
    'package.json': JSON.stringify({
      dependencies: {
        '@isaacs/testing-transitive-conflicted-peer-a': '1',
        '@isaacs/testing-transitive-conflicted-peer-b': '2',
      },
    }),
  })
  createRegistry(t, true)
  t.matchSnapshot(await printIdeal(path))
  t.matchSnapshot(await printIdeal(path, { force: true }))
  await t.rejects(printIdeal(path, { strictPeerDeps: true }), { code: 'ERESOLVE' })
})

t.test('remove deps when initializing tree from actual tree', async t => {
  const path = t.testdir({
    node_modules: {
      foo: {
        'package.json': JSON.stringify({
          name: 'foo',
          version: '1.2.3',
        }),
      },
    },
  })

  createRegistry(t, false)
  const arb = newArb(path)
  const tree = await arb.buildIdealTree({ rm: ['foo'] })
  t.equal(tree.children.get('foo'), undefined, 'removed foo child')
})

t.test('remove deps with a version spec', async t => {
  const path = t.testdir({
    node_modules: {
      foo: {
        'package.json': JSON.stringify({
          name: 'foo',
          version: '1.2.3',
        }),
      },
    },
  })

  createRegistry(t, false)
  const invalidArgs = [
    'foo@1.2.3',
    'foo@next',
    'foo@^1.0.0',
    'foo@>=2.0.0',
    'foo@2',
  ]
  for (const rmName of invalidArgs) {
    await t.rejects(
      buildIdeal(path, { rm: [rmName] }),
      { code: 'ERMARGS', message: /npm rm foo/ },
      'should throw an error when the package name has a version'
    )
  }

  await t.rejects(
    buildIdeal(path, { rm: ['@scope/foo@1.2.3'] }),
    { code: 'ERMARGS', message: /npm rm @scope\/foo/ },
    'should throw an error when a scoped package name has a version'
  )

  await t.rejects(
    buildIdeal(path, { rm: ['./foo'] }),
    { code: 'ERMARGS', message: /npm rm <pkg>/ },
    'should throw an error when the package is a path'
  )
})

t.test('detect conflicts in transitive peerOptional deps', async t => {
  const base = resolve(fixtures, 'test-conflicted-optional-peer-dep')

  await t.test('nest when peerOptional conflicts', async t => {
    const path = resolve(base, 'nest-peer-optional')
    createRegistry(t, true)
    const tree = await buildIdeal(path)
    t.matchSnapshot(printTree(tree))
    const peerName = '@isaacs/test-conflicted-optional-peer-dep-peer'
    const requiredHostName = '@isaacs/test-conflicted-optional-peer-dep-has-peer'
    const optionalHostName = '@isaacs/test-conflicted-optional-peer-dep-has-peer-optional'
    const optionalMetaName = '@isaacs/test-conflicted-optional-peer-dep-meta-peer-optional'

    const peers = tree.inventory.query('name', peerName)
    t.equal(peers.size, 2, 'installed the peer dep twice to avoid conflict')

    const rootPeer = tree.children.get(peerName)
    const requiredHost = tree.children.get(requiredHostName)
    const optionalMeta = tree.children.get(optionalMetaName)
    const optionalHost = optionalMeta?.children.get(optionalHostName)
    const nestedPeer = optionalMeta?.children.get(peerName)

    t.equal(rootPeer?.version, '1.0.0', 'required peer retains the root slot')
    t.equal(
      requiredHost?.edgesOut.get(peerName)?.to,
      rootPeer,
      'required peer edge resolves to the root provider'
    )

    t.notOk(
      tree.children.get(optionalHostName),
      'optional peer dependent is not hoisted to the root'
    )
    t.ok(optionalHost, 'optional peer dependent is nested under its branch')
    t.equal(
      nestedPeer?.version,
      '2.0.0',
      'compatible optional peer is nested with its dependent'
    )
    t.equal(
      optionalHost?.edgesOut.get(peerName)?.to,
      nestedPeer,
      'optional peer edge resolves to its nested provider'
    )
  })

  await t.test('omit peerOptionals when not needed for conflicts', async t => {
    const path = resolve(base, 'omit-peer-optional')
    createRegistry(t, true)
    const tree = await buildIdeal(path)
    t.matchSnapshot(printTree(tree))
    const name = '@isaacs/test-conflicted-optional-peer-dep-peer'
    const peers = tree.inventory.query('name', name)
    t.equal(peers.size, 0, 'omit peerOptional, not needed')
  })
})

t.test('do not fail if root peerDep looser than meta peerDep', async t => {
  const path = resolve(fixtures, 'test-peer-looser-than-dev')
  createRegistry(t, true)
  t.matchSnapshot(await printIdeal(path))
})

t.test('adding existing dep with updateable version in package.json', async t => {
  const path = t.testdir({
    node_modules: {
      lodash: {
        'package.json': JSON.stringify({
          version: '3.9.1',
        }),
      },
    },
    'package.json': JSON.stringify({
      devDependencies: {
        lodash: '^3.9.1',
      },
    }),
  })

  createRegistry(t, true)
  t.matchSnapshot(await printIdeal(path, { add: ['lodash'] }))
})

t.test('set the current on ERESOLVE triggered by devDeps', async t => {
  // fixes a bug where the dev deps are not loaded properly in the
  // virtual root, leading to incomprehensible ERESOLVE explanations
  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'root-dev-peer-conflict',
      version: '1.0.0',
      devDependencies: {
        eslint: '^4.19.1',
        'eslint-config-standard': '^11.0.0',
      },
    }),
  })

  createRegistry(t, true)
  const arb = newArb(path)
  await t.rejects(arb.buildIdealTree(), {
    code: 'ERESOLVE',
    current: {
      name: 'eslint',
      version: '4.19.1',
      whileInstalling: {
        name: 'root-dev-peer-conflict',
        version: '1.0.0',
        path: resolve(path),
      },
      location: 'node_modules/eslint',
    },
  })
})

t.test('do not ERESOLVE on peerOptionals that are ignored anyway', async t => {
  // this simulates three cases where a conflict occurs during the peerSet
  // generation phase, but will not manifest in the tree building phase.
  const base = resolve(fixtures, 'peer-optional-eresolve')
  const cases = ['a', 'b', 'c', 'd', 'e', 'f']
  for (const c of cases) {
    await t.test(`case ${c}`, async t => {
      createRegistry(t, true)
      const path = resolve(base, c)
      t.matchSnapshot(await printIdeal(path))
    })
  }
})

t.test('allow ERESOLVE to be forced when not in the source', async t => {
  const types = [
    'peerDependencies',
    'optionalDependencies',
    'devDependencies',
    'dependencies',
  ]

  // in these tests, the deps are both of the same type.  b has a peerOptional
  // dep on peer, and peer is a direct dependency of the root.
  await t.test('both direct and peer of the same type', async t => {
    const pj = type => ({
      name: '@isaacs/conflicted-peer-optional-from-dev-dep',
      version: '1.2.3',
      [type]: {
        '@isaacs/conflicted-peer-optional-from-dev-dep-peer': '1',
        '@isaacs/conflicted-peer-optional-from-dev-dep-b': '',
      },
    })

    for (const type of types) {
      await t.test(type, async t => {
        const path = t.testdir({
          'package.json': JSON.stringify(pj(type)),
        })
        createRegistry(t, true)
        t.matchSnapshot(await printIdeal(path, { force: true }), 'use the force')
        t.rejects(printIdeal(path), { code: 'ERESOLVE' }, 'no force')
      })
    }
  })

  // in these, the peer is a peer dep of the root, and b is a different type
  await t.test('peer is peer, b is some other type', async t => {
    t.plan(types.length - 1)
    const pj = type => ({
      name: '@isaacs/conflicted-peer-optional-from-dev-dep',
      version: '1.2.3',
      peerDependencies: {
        '@isaacs/conflicted-peer-optional-from-dev-dep-b': '',
      },
      [type]: {
        '@isaacs/conflicted-peer-optional-from-dev-dep-peer': '1',
      },
    })
    for (const type of types) {
      if (type === 'peerDependencies') {
        continue
      }
      await t.test(type, async t => {
        const path = t.testdir({
          'package.json': JSON.stringify(pj(type)),
        })
        createRegistry(t, true)
        t.matchSnapshot(await printIdeal(path, { force: true }), 'use the force')
        t.rejects(printIdeal(path), { code: 'ERESOLVE' }, 'no force')
      })
    }
  })

  // in these, b is a peer dep, and peer is some other type
  await t.test('peer is peer, b is some other type', async t => {
    const pj = type => ({
      name: '@isaacs/conflicted-peer-optional-from-dev-dep',
      version: '1.2.3',
      peerDependencies: {
        '@isaacs/conflicted-peer-optional-from-dev-dep-peer': '1',
      },
      [type]: {
        '@isaacs/conflicted-peer-optional-from-dev-dep-b': '',
      },
    })
    for (const type of types) {
      if (type === 'peerDependencies') {
        continue
      }
      await t.test(type, async t => {
        const path = t.testdir({
          'package.json': JSON.stringify(pj(type)),
        })
        createRegistry(t, true)
        t.matchSnapshot(await printIdeal(path, { force: true }), 'use the force')
        t.rejects(printIdeal(path), { code: 'ERESOLVE' }, 'no force')
      })
    }
  })
})

t.test('allow a link dep to satisfy a peer dep', async t => {
  const path = t.testdir({
    v2: {
      'package.json': JSON.stringify({
        name: '@isaacs/testing-peer-dep-conflict-chain-v',
        version: '2.0.0',
      }),
    },
    main: {
      'package.json': JSON.stringify({
        name: 'main',
        version: '1.0.0',
        dependencies: {
          '@isaacs/testing-peer-dep-conflict-chain-v': 'file:../v2',
          '@isaacs/testing-peer-dep-conflict-chain-a': '1',
        },
      }),
      node_modules: {
        '@isaacs': {}, // needed for when we create the link
      },
    },
  })

  createRegistry(t, true)
  const add = ['@isaacs/testing-peer-dep-conflict-chain-vv@2']

  // avoids if the link dep is unmet
  t.matchSnapshot(await printIdeal(path + '/main', { add }), 'unmet link avoids conflict')

  // also avoid the conflict if the link is present
  const link = resolve(path, 'main/node_modules/@isaacs/testing-peer-dep-conflict-chain-v')
  fs.symlinkSync(resolve(path, 'v2'), link, 'junction')

  // avoids if the link dep is unmet
  t.matchSnapshot(await printIdeal(path + '/main', { add }), 'reified link avoids conflict')
})

t.test('replace a link with a matching link when the current one is wrong', async t => {
  const path = t.testdir({
    'package.json': JSON.stringify({
      dependencies: {
        // testing what happens when a user hand-edits the
        // package.json to point to a different target with
        // a matching package.
        x: 'file:correct/x',
        y: 'file:correct/x',
      },
    }),
    correct: {
      x: {
        'package.json': JSON.stringify({
          name: 'x',
          version: '1.2.3',
        }),
      },
    },
    incorrect: {
      x: {
        'package.json': JSON.stringify({
          name: 'x',
          version: '1.2.3',
        }),
      },
    },
    node_modules: {
      x: t.fixture('symlink', '../incorrect/x'),
      y: t.fixture('symlink', '../correct/x'),
    },
    'package-lock.json': JSON.stringify({
      lockfileVersion: 2,
      requires: true,
      packages: {
        '': {
          dependencies: {
            x: 'file:incorrect/x',
            y: 'file:correct/x',
          },
        },
        'incorrect/x': {
          version: '1.2.3',
          name: 'x',
        },
        'node_modules/y': {
          resolved: 'correct/x',
          link: true,
        },
        'correct/x': {
          version: '1.2.3',
          name: 'x',
        },
        'node_modules/x': {
          resolved: 'incorrect/x',
          link: true,
        },
      },
      dependencies: {
        y: {
          version: 'file:correct/x',
        },
        x: {
          version: 'file:incorrect/x',
        },
      },
    }),
  })
  createRegistry(t, false)
  t.matchSnapshot(await printIdeal(path, {
    workspaces: null, // also test that a null workspaces is ignored.
  }), 'replace incorrect with correct')
})

t.test('cannot do workspaces in global mode', async t => {
  createRegistry(t, false)
  t.throws(() => printIdeal(t.testdir(), {
    workspaces: ['a', 'b', 'c'],
    global: true,
  }), { message: 'Cannot operate on workspaces in global mode' })
})

t.test('add packages to workspaces, not root', async t => {
  const path = resolve(__dirname, '../fixtures/workspaces-not-root')

  createRegistry(t, true)
  const addTree = await buildIdeal(path, {
    add: ['wrappy@1.0.1'],
    workspaces: ['a', 'c'],
  })
  t.match(addTree.edgesOut.get('wrappy'), { spec: '1.0.0' })
  const a = addTree.children.get('a').target
  const b = addTree.children.get('b').target
  const c = addTree.children.get('c').target
  t.match(a.edgesOut.get('wrappy'), { spec: '1.0.1' })
  t.equal(b.edgesOut.get('wrappy'), undefined)
  t.match(c.edgesOut.get('wrappy'), { spec: '1.0.1' })
  t.matchSnapshot(printTree(addTree), 'tree with wrappy added to a and c')

  const rmTree = await buildIdeal(path, {
    rm: ['abbrev'],
    workspaces: ['a', 'b'],
  })
  t.match(rmTree.edgesOut.get('abbrev'), { spec: '' })
  t.equal(rmTree.children.get('a').target.edgesOut.get('abbrev'), undefined)
  t.equal(rmTree.children.get('b').target.edgesOut.get('abbrev'), undefined)
  t.match(rmTree.children.get('c').target.edgesOut.get('abbrev'), { spec: '' })
  t.matchSnapshot(printTree(rmTree), 'tree with abbrev removed from a and b')
})

t.test('add one workspace to another', async t => {
  const path = resolve(__dirname, '../fixtures/workspaces-not-root')
  const packageA = resolve(path, 'packages/a')

  createRegistry(t, false)
  const addTree = await buildIdeal(path, {
    add: [packageA],
    workspaces: ['c'],
  })
  const c = addTree.children.get('c').target
  t.match(c.edgesOut.get('a'), { spec: 'file:../a' })
  t.matchSnapshot(printTree(addTree), 'tree with workspace a added to workspace c')
})

t.test('workspace error handling', async t => {
  const path = t.testdir({
    'package.json': JSON.stringify({
      workspaces: ['packages/*'],
      dependencies: {
        wrappy: '1.0.0',
        abbrev: '',
      },
    }),
    packages: {
      a: {
        'package.json': JSON.stringify({
          name: 'a',
          version: '1.2.3',
        }),
      },
      b: {
        'package.json': JSON.stringify({
          name: 'b',
          version: '1.2.3',
          dependencies: {
            abbrev: '',
          },
        }),
      },
      c: {
        'package.json': JSON.stringify({
          name: 'c',
          version: '1.2.3',
          dependencies: {
            abbrev: '',
          },
        }),
      },
    },
  })
  await t.test('set filter, but no workspaces present', async t => {
    const warnings = warningTracker(t)
    createRegistry(t, false)
    await buildIdeal(resolve(path, 'packages/a'), {
      workspaces: ['a'],
    })
    t.strictSame(warnings, [[
      'warn',
      'workspaces',
      'filter set, but no workspaces present',
    ]], 'got warning')
  })
  await t.test('set filter for workspace that is not present', async t => {
    const warnings = warningTracker(t)
    createRegistry(t, true)
    await buildIdeal(path, {
      workspaces: ['not-here'],
    })
    t.strictSame(warnings, [[
      'warn',
      'workspaces',
      'not-here in filter set, but not in workspaces',
    ]], 'got warning')
  })
})

t.test('avoid dedupe when a dep is bundled', async t => {
  const path = t.testdir({
    'package.json': JSON.stringify({
      bundleDependencies: [
        '@isaacs/testing-bundle-dupes-a',
        '@isaacs/testing-bundle-dupes-b',
      ],
      dependencies: {
        '@isaacs/testing-bundle-dupes-a': '2',
        '@isaacs/testing-bundle-dupes-b': '1',
      },
    }),
  })

  createRegistry(t, true)
  // do our install, prior to the publishing of b@2.1.0
  const startTree = await buildIdeal(path, {
    // date between publish times of b@2.0.0 and b@2.1.0
    // so we get a b@2.0.0 nested
    before: new Date('2021-04-23T16:24:00Z'),
  })
  // this causes it to get the package tree:
  // root
  // +-- b@1
  // +-- a@2
  //     +-- b@2.0
  await startTree.meta.save()
  let b200
  await t.test('initial tree state', async t => {
    const a = startTree.children.get('@isaacs/testing-bundle-dupes-a')
    const b = startTree.children.get('@isaacs/testing-bundle-dupes-b')
    const bNested = a.children.get('@isaacs/testing-bundle-dupes-b')
    t.equal(b.version, '1.0.0')
    t.equal(a.version, '2.0.0')
    t.equal(bNested.version, '2.0.0')
    // save this to synthetically create the dupe later, so we can fix it
    b200 = bNested
  })

  // Now ensure that adding b@2 will install b@2.1.0 AND
  // dedupe the nested b@2.0.0 dep.
  const add = ['@isaacs/testing-bundle-dupes-b@2']
  const newTree = await buildIdeal(path, { add })
  await t.test('did not create dupe', async t => {
    const a = newTree.children.get('@isaacs/testing-bundle-dupes-a')
    const b = newTree.children.get('@isaacs/testing-bundle-dupes-b')
    const bNested = a.children.get('@isaacs/testing-bundle-dupes-b')
    t.equal(b.version, '2.1.0')
    t.equal(a.version, '2.0.0')
    t.notOk(bNested, 'should not have a nested b')
  })

  // now, synthetically create the bug we just verified no longer happens,
  // so that we can ensure that we can fix it when encountered.
  b200.parent = newTree.children.get('@isaacs/testing-bundle-dupes-a')
  await newTree.meta.save()
  fs.writeFileSync(`${path}/package.json`, JSON.stringify({
    bundleDependencies: [
      '@isaacs/testing-bundle-dupes-a',
      '@isaacs/testing-bundle-dupes-b',
    ],
    dependencies: {
      '@isaacs/testing-bundle-dupes-a': '2',
      '@isaacs/testing-bundle-dupes-b': '2',
    },
  }))

  // gut check that we have reproduced the error condition
  await t.test('gut check that dupe synthetically created', async t => {
    const a = newTree.children.get('@isaacs/testing-bundle-dupes-a')
    const b = newTree.children.get('@isaacs/testing-bundle-dupes-b')
    const bNested = a.children.get('@isaacs/testing-bundle-dupes-b')
    t.equal(b.version, '2.1.0')
    t.equal(a.version, '2.0.0')
    t.equal(bNested.version, '2.0.0')
    t.end()
  })

  // now we're in the "oh no, a duplicate" mode.  make sure that we can
  // dedupe out of it through any of these reasonable approaches.
  const check = (t, tree) => {
    const a = tree.children.get('@isaacs/testing-bundle-dupes-a')
    const b = tree.children.get('@isaacs/testing-bundle-dupes-b')
    const bNested = a.children.get('@isaacs/testing-bundle-dupes-b')
    t.equal(b.version, '2.1.0')
    t.equal(a.version, '2.0.0')
    t.notOk(bNested, 'should not have a nested b')
  }

  await t.test('dedupe to remove dupe', async t => {
    check(t, await buildIdeal(path, {
      update: ['@isaacs/testing-bundle-dupes-b'],
      preferDedupe: true,
    }))
  })

  await t.test('update b to remove dupe', async t => {
    check(t, await buildIdeal(path, {
      update: ['@isaacs/testing-bundle-dupes-b'],
    }))
  })

  await t.test('update all to remove dupe', async t => {
    check(t, await buildIdeal(path, { update: true }))
  })

  await t.test('reinstall a to remove dupe', async t => {
    check(t, await buildIdeal(path, {
      add: ['@isaacs/testing-bundle-dupes-a@2'],
    }))
  })

  t.test('reinstall b to remove dupe', async t => {
    const tree = await buildIdeal(path, {
      add: ['@isaacs/testing-bundle-dupes-b@2'],
    })
    check(t, tree)
  })
})

t.test('min-release-age-exclude exempts matched packages from the before filter', async t => {
  // The dupes-b fixture publishes 2.0.0 at 16:23:59 and 2.1.0 at 16:25:15.
  // A `before` of 16:24:00 normally filters 2.1.0 out, leaving 2.0.0.
  const before = new Date('2021-04-23T16:24:00Z')
  const pkg = '@isaacs/testing-bundle-dupes-b'
  const mkPath = () => t.testdir({
    'package.json': JSON.stringify({
      dependencies: { [pkg]: '2' },
    }),
  })

  await t.test('without exclude, before filters to the older version', async t => {
    createRegistry(t, true)
    const tree = await buildIdeal(mkPath(), { before })
    t.equal(tree.children.get(pkg).version, '2.0.0', 'before filter applied')
  })

  await t.test('exact name in exclude bypasses the before filter', async t => {
    createRegistry(t, true)
    const tree = await buildIdeal(mkPath(), {
      before,
      minReleaseAgeExclude: [pkg],
    })
    t.equal(tree.children.get(pkg).version, '2.1.0', 'newest version installed')
  })

  await t.test('glob pattern in exclude bypasses the before filter', async t => {
    createRegistry(t, true)
    const tree = await buildIdeal(mkPath(), {
      before,
      minReleaseAgeExclude: ['@isaacs/*'],
    })
    t.equal(tree.children.get(pkg).version, '2.1.0', 'newest version installed')
  })

  await t.test('non-matching exclude leaves the before filter in place', async t => {
    createRegistry(t, true)
    const tree = await buildIdeal(mkPath(), {
      before,
      minReleaseAgeExclude: ['some-other-pkg', '@other/*'],
    })
    t.equal(tree.children.get(pkg).version, '2.0.0', 'before filter still applied')
  })

  await t.test('an npm: alias key cannot bypass the filter for its target', async t => {
    // The exclude must match the resolved registry identity, not the alias key.
    // Here the alias key `dupes` matches the exclude but the fetched package
    // `pkg` does not, so the before filter must still apply.
    createRegistry(t, true)
    const aliasPath = t.testdir({
      'package.json': JSON.stringify({
        dependencies: { dupes: `npm:${pkg}@2` },
      }),
    })
    const tree = await buildIdeal(aliasPath, {
      before,
      minReleaseAgeExclude: ['dupes'],
    })
    t.equal(tree.children.get('dupes').version, '2.0.0',
      'before filter still applied to the aliased package')
  })
})

t.test('upgrade a partly overlapping peer set', async t => {
  const path = t.testdir({
    'package.json': JSON.stringify({
      dependencies: {
        '@isaacs/testing-peer-dep-conflict-chain-b': '2',
        '@isaacs/testing-peer-dep-conflict-chain-m': '2',
      },
    }),
  })
  createRegistry(t, true)
  const tree = await buildIdeal(path)
  await tree.meta.save()
  t.matchSnapshot(await printIdeal(path, {
    add: ['@isaacs/testing-peer-dep-conflict-chain-b@3'],
  }), 'should be able to upgrade dep, nesting the conflict')
})

t.test('fail to upgrade a partly overlapping peer set', async t => {
  const path = t.testdir({
    'package.json': JSON.stringify({
      dependencies: {
        '@isaacs/testing-peer-dep-conflict-chain-v': '2',
        '@isaacs/testing-peer-dep-conflict-chain-y': '2',
        '@isaacs/testing-peer-dep-conflict-chain-m': '2',
      },
    }),
  })
  createRegistry(t, true)
  const tree = await buildIdeal(path)
  await tree.meta.save()
  await t.rejects(printIdeal(path, {
    add: ['@isaacs/testing-peer-dep-conflict-chain-y@3'],
  }), { code: 'ERESOLVE' }, 'should not be able to upgrade dep')
})

t.test('add deps to workspaces', async t => {
  const fixtureDef = {
    'package.json': JSON.stringify({
      workspaces: [
        'packages/*',
      ],
      dependencies: {
        mkdirp: '^1.0.4',
        minimist: '1',
      },
    }),
    packages: {
      a: {
        'package.json': JSON.stringify({
          name: 'a',
          version: '1.2.3',
          dependencies: {
            mkdirp: '^0.5.0',
          },
        }),
      },
      b: {
        'package.json': JSON.stringify({
          name: 'b',
          version: '1.2.3',
        }),
      },
    },
  }
  const path = t.testdir(fixtureDef)

  t.test('no args', async t => {
    createRegistry(t, true)
    const tree = await buildIdeal(path)
    t.equal(tree.children.get('mkdirp').version, '1.0.4')
    t.equal(tree.children.get('a').target.children.get('mkdirp').version, '0.5.5')
    t.equal(tree.children.get('b').target.children.get('mkdirp'), undefined)
    t.matchSnapshot(printTree(tree))
  })

  t.test('add mkdirp 0.5.0 to b', async t => {
    createRegistry(t, true)
    const tree = await buildIdeal(path, { workspaces: ['b'], add: ['mkdirp@0.5.0'] })
    t.equal(tree.children.get('mkdirp').version, '1.0.4')
    t.equal(tree.children.get('a').target.children.get('mkdirp').version, '0.5.5')
    t.equal(tree.children.get('b').target.children.get('mkdirp').version, '0.5.0')
    t.matchSnapshot(printTree(tree))
  })

  t.test('remove mkdirp from a', async t => {
    createRegistry(t, true)
    const tree = await buildIdeal(path, { workspaces: ['a'], rm: ['mkdirp'] })
    t.equal(tree.children.get('mkdirp').version, '1.0.4')
    t.equal(tree.children.get('a').target.children.get('mkdirp'), undefined)
    t.equal(tree.children.get('b').target.children.get('mkdirp'), undefined)
    t.matchSnapshot(printTree(tree))
  })

  t.test('upgrade mkdirp in a, dedupe on root', async t => {
    createRegistry(t, true)
    const tree = await buildIdeal(path, { workspaces: ['a'], add: ['mkdirp@1'] })
    t.equal(tree.children.get('mkdirp').version, '1.0.4')
    t.equal(tree.children.get('a').target.children.get('mkdirp'), undefined)
    t.equal(tree.children.get('a').target.edgesOut.get('mkdirp').spec, '1')
    t.equal(tree.children.get('b').target.children.get('mkdirp'), undefined)
    t.matchSnapshot(printTree(tree))
  })

  t.test('KEEP in the root, prune out unnecessary dupe', async t => {
    const path = t.testdir(fixtureDef)
    const registry = createRegistry(t, true)
    registry.audit()
    const arb = newArb(path)
    // reify first so that the other mkdirp is present in the tree
    await arb.reify()
    const tree = await buildIdeal(path, { workspaces: ['a'], add: ['mkdirp@1'] })
    t.equal(tree.children.get('mkdirp').version, '1.0.4')
    t.equal(tree.children.get('a').target.children.get('mkdirp'), undefined)
    t.equal(tree.children.get('a').target.edgesOut.get('mkdirp').spec, '1')
    t.equal(tree.children.get('b').target.children.get('mkdirp'), undefined)
    t.matchSnapshot(printTree(tree))
  })
})

t.test('add deps and include workspace-root', async t => {
  const fixtureDef = {
    'package.json': JSON.stringify({
      workspaces: [
        'packages/*',
      ],
      dependencies: {
        mkdirp: '^1.0.4',
        minimist: '1',
      },
    }),
    packages: {
      a: {
        'package.json': JSON.stringify({
          name: 'a',
          version: '1.2.3',
          dependencies: {
            mkdirp: '^0.5.0',
          },
        }),
      },
      b: {
        'package.json': JSON.stringify({
          name: 'b',
          version: '1.2.3',
        }),
      },
    },
  }
  const path = t.testdir(fixtureDef)

  t.test('no args', async t => {
    createRegistry(t, true)
    const tree = await buildIdeal(path)
    t.equal(tree.children.get('mkdirp').version, '1.0.4')
    t.equal(tree.children.get('a').target.children.get('mkdirp').version, '0.5.5')
    t.equal(tree.children.get('b').target.children.get('mkdirp'), undefined)
    t.ok(tree.edgesOut.has('mkdirp'))
    t.matchSnapshot(printTree(tree))
  })

  t.test('add mkdirp 0.5.0 to b', async t => {
    createRegistry(t, true)
    const tree = await buildIdeal(path, { workspaces: ['b'], add: ['mkdirp@0.5.0'], includeWorkspaceRoot: true })
    t.equal(tree.children.get('mkdirp').version, '0.5.0')
    t.ok(tree.edgesOut.has('mkdirp'))
    t.matchSnapshot(printTree(tree))
  })
})

t.test('inflates old lockfile with hasInstallScript', async t => {
  const path = t.testdir({
    'package-lock.json': JSON.stringify({
      requires: true,
      lockfileVersion: 1,
      dependencies: {
        esbuild: {
          version: '0.11.10',
          resolved: 'https://registry.npmjs.org/esbuild/-/esbuild-0.11.10.tgz',
          integrity: 'sha512-XvGbf+UreVFA24Tlk6sNOqNcvF2z49XAZt4E7A4H80+yqn944QOLTTxaU0lkdYNtZKFiITNea+VxmtrfjvnLPA==',
        },
      },
    }),
    'package.json': JSON.stringify({
      dependencies: {
        esbuild: '^0.11.10',
      },
    }),
    node_modules: {
      esbuild: {
        'package.json': JSON.stringify({
          name: 'esbuild',
          scripts: {
            postinstall: 'node install.js',
          },
          version: '0.11.10',
        }),
      },
    },
  })
  createRegistry(t, true)

  const tree = await buildIdeal(path, {
    add: ['esbuild@0.11.10'],
  })

  t.equal(tree.children.get('esbuild').hasInstallScript, true)
})

t.test('update a global space that contains a link', async t => {
  const path = t.testdir({
    target: {
      'package.json': JSON.stringify({
        name: 'once',
        version: '1.0.0-foo',
      }),
    },
    node_modules: {
      abbrev: {
        'package.json': JSON.stringify({
          name: 'abbrev',
          version: '1.0.0',
        }),
      },
      once: t.fixture('symlink', '../target'),
    },
  })
  createRegistry(t, true)
  const tree = await buildIdeal(path, { update: true, global: true })
  t.matchSnapshot(printTree(tree))
  t.equal(tree.children.get('once').isLink, true)
})

t.test('peer conflicts between peer sets in transitive deps', async t => {
  // caused an infinite loop in https://github.com/npm/arborist/issues/325,
  // which is the reason for the package name.
  await t.test('y and j@2 at root, x and j@1 underneath a', async t => {
    const path = t.testdir({
      'package.json': '{}',
    })
    createRegistry(t, true)
    const warnings = warningTracker(t)
    const tree = await buildIdeal(path, {
      add: ['@isaacs/peer-dep-conflict-infinite-loop-a@1'],
    })
    t.strictSame(warnings, [])
    const a = tree.children.get('@isaacs/peer-dep-conflict-infinite-loop-a')
    const j = tree.children.get('@isaacs/peer-dep-conflict-infinite-loop-j')
    const x = tree.children.get('@isaacs/peer-dep-conflict-infinite-loop-x')
    const y = tree.children.get('@isaacs/peer-dep-conflict-infinite-loop-y')
    const aj = a.children.get('@isaacs/peer-dep-conflict-infinite-loop-j')
    const ax = a.children.get('@isaacs/peer-dep-conflict-infinite-loop-x')
    const ay = a.children.get('@isaacs/peer-dep-conflict-infinite-loop-y')
    t.equal(a.version, '1.0.0')
    t.equal(y.version, '1.0.0')
    t.equal(j.version, '2.0.0')
    t.notOk(x)
    t.equal(ax.version, '1.0.0')
    t.equal(aj.version, '1.0.0')
    t.notOk(ay)
  })

  await t.test('x and j@1 at root, y and j@2 underneath a', async t => {
    const path = t.testdir({
      'package.json': '{}',
    })
    createRegistry(t, true)
    const warnings = warningTracker(t)
    const tree = await buildIdeal(path, {
      add: ['@isaacs/peer-dep-conflict-infinite-loop-a@2'],
    })
    t.strictSame(warnings, [])
    const a = tree.children.get('@isaacs/peer-dep-conflict-infinite-loop-a')
    const j = tree.children.get('@isaacs/peer-dep-conflict-infinite-loop-j')
    const x = tree.children.get('@isaacs/peer-dep-conflict-infinite-loop-x')
    const y = tree.children.get('@isaacs/peer-dep-conflict-infinite-loop-y')
    const aj = a.children.get('@isaacs/peer-dep-conflict-infinite-loop-j')
    const ax = a.children.get('@isaacs/peer-dep-conflict-infinite-loop-x')
    const ay = a.children.get('@isaacs/peer-dep-conflict-infinite-loop-y')
    t.equal(a.version, '2.0.0')
    t.equal(x.version, '1.0.0')
    t.equal(j.version, '1.0.0')
    t.notOk(y)
    t.equal(ay.version, '1.0.0')
    t.equal(aj.version, '2.0.0')
    t.notOk(ax)
  })

  await t.test('get warning, x and j@1 in root, put y and j@3 in a', async t => {
    const path = t.testdir({
      'package.json': '{}',
    })
    createRegistry(t, true)
    const warnings = warningTracker(t)
    const tree = await buildIdeal(path, {
      add: ['@isaacs/peer-dep-conflict-infinite-loop-a@3'],
    })
    const w = warnings
    t.match(w, [['warn', 'ERESOLVE', 'overriding peer dependency', {
      code: 'ERESOLVE',
    }]], 'warning is an ERESOLVE')
    t.equal(w.length, 1, 'one warning')
    t.matchSnapshot(normalizePaths(w[0][3]), 'ERESOLVE explanation')
    const a = tree.children.get('@isaacs/peer-dep-conflict-infinite-loop-a')
    const j = tree.children.get('@isaacs/peer-dep-conflict-infinite-loop-j')
    const x = tree.children.get('@isaacs/peer-dep-conflict-infinite-loop-x')
    const y = tree.children.get('@isaacs/peer-dep-conflict-infinite-loop-y')
    const aj = a.children.get('@isaacs/peer-dep-conflict-infinite-loop-j')
    const ax = a.children.get('@isaacs/peer-dep-conflict-infinite-loop-x')
    const ay = a.children.get('@isaacs/peer-dep-conflict-infinite-loop-y')
    t.equal(a.version, '3.0.0')
    t.equal(x.version, '1.0.0')
    t.equal(j.version, '1.0.0')
    t.notOk(y)
    t.equal(ay.version, '1.0.0')
    t.equal(aj.version, '3.0.0')
    t.notOk(ax)
  })

  await t.test('x and j@1 at root, y and j@2 underneath a (no a->j dep)', async t => {
    const path = t.testdir({
      'package.json': '{}',
    })
    const warnings = warningTracker(t)
    createRegistry(t, true)
    const tree = await buildIdeal(path, {
      add: ['@isaacs/peer-dep-conflict-infinite-loop-a@4'],
    })
    t.strictSame(warnings, [], 'no warnings')

    const a = tree.children.get('@isaacs/peer-dep-conflict-infinite-loop-a')
    const j = tree.children.get('@isaacs/peer-dep-conflict-infinite-loop-j')
    const x = tree.children.get('@isaacs/peer-dep-conflict-infinite-loop-x')
    const y = tree.children.get('@isaacs/peer-dep-conflict-infinite-loop-y')
    const aj = a.children.get('@isaacs/peer-dep-conflict-infinite-loop-j')
    const ax = a.children.get('@isaacs/peer-dep-conflict-infinite-loop-x')
    const ay = a.children.get('@isaacs/peer-dep-conflict-infinite-loop-y')
    t.equal(a.version, '4.0.0')
    t.equal(x.version, '1.0.0')
    t.equal(j.version, '1.0.0')
    t.notOk(y)
    t.equal(ay.version, '1.0.0')
    t.equal(aj.version, '2.0.0')
    t.notOk(ax)
  })
})

t.test('competing peerSets resolve in both root and workspace', async t => {
  // The following trees caused an infinite loop in a workspace
  // https://github.com/npm/cli/issues/3933

  const rootAndWs = async dependencies => {
    const fixt = t.testdir({
      root: {
        'package.json': JSON.stringify({
          name: 'root',
          version: '1.0.0',
          dependencies,
        }),
      },
      ws: {
        'package.json': JSON.stringify({
          name: 'workspace',
          version: '1.0.0',
          workspaces: ['a'],
        }),
        a: {
          'package.json': JSON.stringify({
            name: 'a',
            version: '1.0.0',
            dependencies,
          }),
        },
      },
    })
    return [
      await buildIdeal(resolve(fixt, 'root')),
      await buildIdeal(resolve(fixt, 'ws')),
    ]
  }

  await t.test('overlapping peerSets do not warn', async t => {
    // This should not cause a warning because replacing `c@2` and `d@2`
    // with `c@1` and `d@1` is still valid.
    //
    // ```
    // project -> (a@1)
    // a@1 -> (b), PEER(c@1||2), PEER(d@1||2)
    // b -> PEER(c@1), PEER(d@1)
    // c -> ()
    // d@1 -> PEER(c@1)
    // d@2 -> PEER(c@2)
    // ```

    createRegistry(t, true)
    const warnings = warningTracker(t)
    const [rootTree, wsTree] = await rootAndWs({
      '@lukekarrys/workspace-peer-dep-infinite-loop-a': '1',
    })

    const rootA = rootTree.children.get('@lukekarrys/workspace-peer-dep-infinite-loop-a')
    const rootB = rootTree.children.get('@lukekarrys/workspace-peer-dep-infinite-loop-b')
    const rootC = rootTree.children.get('@lukekarrys/workspace-peer-dep-infinite-loop-c')
    const rootD = rootTree.children.get('@lukekarrys/workspace-peer-dep-infinite-loop-d')

    const wsA = wsTree.children.get('@lukekarrys/workspace-peer-dep-infinite-loop-a')
    const wsB = wsTree.children.get('@lukekarrys/workspace-peer-dep-infinite-loop-b')
    const wsC = wsTree.children.get('@lukekarrys/workspace-peer-dep-infinite-loop-c')
    const wsD = wsTree.children.get('@lukekarrys/workspace-peer-dep-infinite-loop-d')

    t.equal(rootA.version, '1.0.0', 'root a version')
    t.equal(rootB.version, '1.0.0', 'root b version')
    t.equal(rootC.version, '1.0.0', 'root c version')
    t.equal(rootD.version, '1.0.0', 'root d version')
    t.equal(wsA.version, '1.0.0', 'workspace a version')
    t.equal(wsB.version, '1.0.0', 'workspace b version')
    t.equal(wsC.version, '1.0.0', 'workspace c version')
    t.equal(wsD.version, '1.0.0', 'workspace d version')

    const [rootWarnings = [], wsWarnings = []] = warnings
    // TODO: these warn for now but shouldnt
    // https://github.com/npm/cli/issues/4270
    t.comment('FIXME')
    t.match(rootWarnings, ['warn', 'ERESOLVE', 'overriding peer dependency', {
      code: 'ERESOLVE',
    }], 'root warning is an ERESOLVE')
    t.match(wsWarnings, ['warn', 'ERESOLVE', 'overriding peer dependency', {
      code: 'ERESOLVE',
    }], 'workspace warning is an ERESOLVE')

    t.matchSnapshot(normalizePaths(rootWarnings[3]), 'root warnings')
    t.matchSnapshot(normalizePaths(wsWarnings[3]), 'workspace warnings')
    t.matchSnapshot(printTree(rootTree), 'root tree')
    t.matchSnapshot(printTree(wsTree), 'workspace tree')
  })

  await t.test('conflicting peerSets do warn', async t => {
    // ```
    // project -> (a@2)
    // a@2 -> (b), PEER(c@2), PEER(d@2)
    // b -> PEER(c@1), PEER(d@1)
    // c -> ()
    // d@1 -> PEER(c@1)
    // d@2 -> PEER(c@2)
    // ```

    createRegistry(t, true)
    const warnings = warningTracker(t)
    const [rootTree, wsTree] = await rootAndWs({
      // It's 2.0.1 because I messed up publishing 2.0.0
      '@lukekarrys/workspace-peer-dep-infinite-loop-a': '2.0.1',
    })

    const rootA = rootTree.children.get('@lukekarrys/workspace-peer-dep-infinite-loop-a')
    const rootB = rootTree.children.get('@lukekarrys/workspace-peer-dep-infinite-loop-b')
    const rootC = rootTree.children.get('@lukekarrys/workspace-peer-dep-infinite-loop-c')
    const rootD = rootTree.children.get('@lukekarrys/workspace-peer-dep-infinite-loop-d')

    const wsA = wsTree.children.get('@lukekarrys/workspace-peer-dep-infinite-loop-a')
    const wsB = wsTree.children.get('@lukekarrys/workspace-peer-dep-infinite-loop-b')
    const wsC = wsTree.children.get('@lukekarrys/workspace-peer-dep-infinite-loop-c')
    const wsD = wsTree.children.get('@lukekarrys/workspace-peer-dep-infinite-loop-d')

    const wsTarget = wsTree.children.get('a').target

    const wsTargetC = wsTarget.children.get('@lukekarrys/workspace-peer-dep-infinite-loop-c')
    const wsTargetD = wsTarget.children.get('@lukekarrys/workspace-peer-dep-infinite-loop-d')

    t.equal(rootA.version, '2.0.1', 'root a version')
    t.equal(rootB.version, '1.0.0', 'root b version')
    t.equal(rootC.version, '2.0.0', 'root c version')
    t.equal(rootD.version, '2.0.0', 'root d version')

    t.equal(wsA.version, '2.0.1', 'workspace a version')
    t.equal(wsB.version, '1.0.0', 'workspace b version')

    // TODO: these should be 2.0.0 also?
    t.comment('FIXME')
    t.equal(wsC.version, '1.0.0', 'workspace c version')
    t.equal(wsD.version, '1.0.0', 'workspace d version')

    // TODO: these should not be undefined
    // https://github.com/npm/cli/issues/4269
    t.comment('FIXME')
    t.equal((wsTargetC || {}).version, undefined, 'workspace target c version')
    t.equal((wsTargetD || {}).version, undefined, 'workspace target d version')

    const [rootWarnings, wsWarnings] = warnings
    t.match(rootWarnings, ['warn', 'ERESOLVE', 'overriding peer dependency', {
      code: 'ERESOLVE',
    }], 'root warning is an ERESOLVE')
    t.match(wsWarnings, ['warn', 'ERESOLVE', 'overriding peer dependency', {
      code: 'ERESOLVE',
    }], 'workspace warning is an ERESOLVE')

    t.matchSnapshot(normalizePaths(rootWarnings[3]), 'root warnings')
    t.matchSnapshot(normalizePaths(wsWarnings[3]), 'workspace warnings')
    t.matchSnapshot(printTree(rootTree), 'root tree')
    t.matchSnapshot(printTree(wsTree), 'workspace tree')
  })
})

t.test('overrides', async t => {
  await t.test('throws when override conflicts with dependencies', async (t) => {
    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        dependencies: {
          abbrev: '1.0.3',
        },
        overrides: {
          abbrev: '1.1.1',
        },
      }),
    })

    createRegistry(t, false)
    await t.rejects(buildIdeal(path), { code: 'EOVERRIDE' }, 'throws EOVERRIDE')
  })

  await t.test('throws when override conflicts with devDependencies', async (t) => {
    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        devDependencies: {
          abbrev: '1.0.3',
        },
        overrides: {
          abbrev: '1.1.1',
        },
      }),
    })

    createRegistry(t, false)
    await t.rejects(buildIdeal(path), { code: 'EOVERRIDE' }, 'throws EOVERRIDE')
  })

  await t.test('throws when override conflicts with peerDependencies', async (t) => {
    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        peerDependencies: {
          abbrev: '1.0.3',
        },
        overrides: {
          abbrev: '1.1.1',
        },
      }),
    })

    createRegistry(t, false)
    await t.rejects(buildIdeal(path), { code: 'EOVERRIDE' }, 'throws EOVERRIDE')
  })

  t.test('overrides a nested dependency', async (t) => {
    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        dependencies: {
          foo: '1.0.1',
        },
        overrides: {
          bar: '2.0.0',
        },
      }),
    })
    const registry = createRegistry(t, false)
    const fooPackuments = registry.packuments([
      { version: '1.0.0', dependencies: { bar: '1.0.0' } },
      { version: '1.0.1', dependencies: { bar: '1.0.1' } },
      { version: '2.0.0', dependencies: { bar: '2.0.0' } },
    ], 'foo')
    const fooManifest = registry.manifest({ name: 'foo', packuments: fooPackuments })
    const barPackuments = registry.packuments(['1.0.0', '1.0.1', '2.0.0'], 'bar')
    const barManifest = registry.manifest({ name: 'bar', packuments: barPackuments })
    await registry.package({ manifest: fooManifest })
    await registry.package({ manifest: barManifest })

    const tree = await buildIdeal(path)

    const fooEdge = tree.edgesOut.get('foo')
    t.equal(fooEdge.valid, true)

    const fooBarEdge = fooEdge.to.edgesOut.get('bar')
    t.equal(fooBarEdge.valid, true)
    t.equal(fooBarEdge.to.version, '2.0.0')
  })

  t.test('overrides a nested dependency with a more specific override', async (t) => {
    const registry = createRegistry(t, false)
    const fooPackuments = registry.packuments([
      { version: '1.0.0', dependencies: { bar: '1.0.0' } },
      { version: '1.0.1', dependencies: { bar: '1.0.1' } },
      { version: '2.0.0', dependencies: { bar: '2.0.0' } },
    ], 'foo')
    const fooManifest = registry.manifest({ name: 'foo', packuments: fooPackuments })
    const barPackuments = registry.packuments(['1.0.0', '1.0.1', '2.0.0'], 'bar')
    const barManifest = registry.manifest({ name: 'bar', packuments: barPackuments })
    await registry.package({ manifest: fooManifest })
    await registry.package({ manifest: barManifest })

    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        dependencies: {
          foo: '1.0.1',
          bar: '2.0.0',
        },
        overrides: {
          foo: {
            bar: '2.0.0',
          },
        },
      }),
    })

    const tree = await buildIdeal(path)

    const fooEdge = tree.edgesOut.get('foo')
    t.equal(fooEdge.valid, true)

    const fooBarEdge = fooEdge.to.edgesOut.get('bar')
    t.equal(fooBarEdge.valid, true)
    t.equal(fooBarEdge.to.version, '2.0.0')

    const barEdge = tree.edgesOut.get('bar')
    t.equal(barEdge.valid, true)
    t.equal(barEdge.to.version, '2.0.0')
  })

  t.test('overrides a nested dependency reached through a file: link — npm/cli#9659', async (t) => {
    // A root override targeting a transitive dep must apply even when the path to that dep crosses a file:/workspace link boundary.
    const registry = createRegistry(t, false)
    const barPackuments = registry.packuments([
      { version: '1.0.0', dependencies: { baz: '^1.0.0' } },
    ], 'bar')
    const barManifest = registry.manifest({ name: 'bar', packuments: barPackuments })
    const bazPackuments = registry.packuments(['1.0.0', '2.0.0'], 'baz')
    const bazManifest = registry.manifest({ name: 'baz', packuments: bazPackuments })
    await registry.package({ manifest: barManifest })
    await registry.package({ manifest: bazManifest })

    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        dependencies: {
          a: 'file:./pkgs/a',
        },
        overrides: {
          baz: '2.0.0',
        },
      }),
      pkgs: {
        a: {
          'package.json': JSON.stringify({
            name: 'a',
            version: '1.0.0',
            dependencies: { bar: '1.0.0' },
          }),
        },
      },
    })

    const tree = await buildIdeal(path)

    const barNode = tree.inventory.query('name', 'bar').values().next().value
    const bazEdge = barNode.edgesOut.get('baz')
    t.equal(bazEdge.to.version, '2.0.0', 'override applies across the file: link')
  })

  t.test('does not override a nested dependency when parent spec does not match', async (t) => {
    const registry = createRegistry(t, false)
    const fooPackuments = registry.packuments([
      { version: '1.0.0', dependencies: { bar: '1.0.0' } },
      { version: '1.0.1', dependencies: { bar: '1.0.1' } },
      { version: '2.0.0', dependencies: { bar: '2.0.0' } },
    ], 'foo')
    const fooManifest = registry.manifest({ name: 'foo', packuments: fooPackuments })
    const barPackuments = registry.packuments(['1.0.0', '1.0.1', '2.0.0'], 'bar')
    const barManifest = registry.manifest({ name: 'bar', packuments: barPackuments })
    await registry.package({ manifest: fooManifest })
    await registry.package({ manifest: barManifest, times: 2 })

    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        dependencies: {
          foo: '1.0.1',
          bar: '2.0.0',
        },
        overrides: {
          'foo@2': {
            bar: '2.0.0',
          },
        },
      }),
    })

    const tree = await buildIdeal(path)

    const fooEdge = tree.edgesOut.get('foo')
    t.equal(fooEdge.valid, true)

    const fooBarEdge = fooEdge.to.edgesOut.get('bar')
    t.equal(fooBarEdge.valid, true)
    t.equal(fooBarEdge.to.version, '1.0.1')

    const barEdge = tree.edgesOut.get('bar')
    t.equal(barEdge.valid, true)
    t.equal(barEdge.to.version, '2.0.0')
  })

  t.test('overrides a nested dependency that also exists as a direct dependency', async (t) => {
    const registry = createRegistry(t, false)
    const fooPackuments = registry.packuments([
      { version: '1.0.0', dependencies: { bar: '1.0.0' } },
      { version: '1.0.1', dependencies: { bar: '1.0.1' } },
      { version: '2.0.0', dependencies: { bar: '2.0.0' } },
    ], 'foo')
    const fooManifest = registry.manifest({ name: 'foo', packuments: fooPackuments })
    const barPackuments = registry.packuments(['1.0.0', '1.0.1', '2.0.0'], 'bar')
    const barManifest = registry.manifest({ name: 'bar', packuments: barPackuments })
    await registry.package({ manifest: fooManifest })
    await registry.package({ manifest: barManifest })

    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        dependencies: {
          foo: '2.0.0',
          bar: '1.0.1',
        },
        overrides: {
          foo: {
            bar: '1.0.1',
          },
        },
      }),
    })

    const tree = await buildIdeal(path)

    const fooEdge = tree.edgesOut.get('foo')
    t.equal(fooEdge.valid, true, 'foo is valid')
    t.equal(fooEdge.to.version, '2.0.0')

    const barEdge = tree.edgesOut.get('bar')
    t.equal(barEdge.valid, true, 'top level bar is valid')
    t.equal(barEdge.to.version, '1.0.1')

    const nestedBarEdge = fooEdge.to.edgesOut.get('bar')
    t.equal(nestedBarEdge.valid, true, 'nested bar is valid')
    t.equal(nestedBarEdge.to.version, '1.0.1', 'nested bar version was overridden')

    t.equal(barEdge.to, nestedBarEdge.to, 'deduplicated tree correctly')
  })

  t.test('overrides a nested dependency that also exists as a direct dependency without a top level specifier', async (t) => {
    const registry = createRegistry(t, false)
    const fooPackuments = registry.packuments([
      { version: '1.0.0', dependencies: { bar: '1.0.0' } },
      { version: '1.0.1', dependencies: { bar: '1.0.1' } },
      { version: '2.0.0', dependencies: { bar: '2.0.0' } },
    ], 'foo')
    const fooManifest = registry.manifest({ name: 'foo', packuments: fooPackuments })
    const barPackuments = registry.packuments(['1.0.0', '1.0.1', '2.0.0'], 'bar')
    const barManifest = registry.manifest({ name: 'bar', packuments: barPackuments })
    await registry.package({ manifest: fooManifest })
    await registry.package({ manifest: barManifest })

    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        dependencies: {
          foo: '2.0.0',
          bar: '1.0.1',
        },
        overrides: {
          bar: '1.0.1', // this override is allowed because the spec matches the dep
        },
      }),
    })

    const tree = await buildIdeal(path)

    const fooEdge = tree.edgesOut.get('foo')
    t.equal(fooEdge.valid, true, 'foo is valid')
    t.equal(fooEdge.to.version, '2.0.0')

    const barEdge = tree.edgesOut.get('bar')
    t.equal(barEdge.valid, true, 'top level bar is valid')
    t.equal(barEdge.to.version, '1.0.1')

    const nestedBarEdge = fooEdge.to.edgesOut.get('bar')
    t.equal(nestedBarEdge.valid, true, 'nested bar is valid')
    t.equal(nestedBarEdge.to.version, '1.0.1', 'nested bar version was overridden')

    t.equal(barEdge.to, nestedBarEdge.to, 'deduplicated tree correctly')
  })

  t.test('overrides a nested dependency with a reference to a direct dependency', async (t) => {
    const registry = createRegistry(t, false)
    const fooPackuments = registry.packuments([
      { version: '1.0.0', dependencies: { bar: '1.0.0' } },
      { version: '1.0.1', dependencies: { bar: '1.0.1' } },
      { version: '2.0.0', dependencies: { bar: '2.0.0' } },
    ], 'foo')
    const fooManifest = registry.manifest({ name: 'foo', packuments: fooPackuments })
    const barPackuments = registry.packuments(['1.0.0', '1.0.1', '2.0.0'], 'bar')
    const barManifest = registry.manifest({ name: 'bar', packuments: barPackuments })
    await registry.package({ manifest: fooManifest })
    await registry.package({ manifest: barManifest })

    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        dependencies: {
          foo: '2.0.0',
          bar: '1.0.1',
        },
        overrides: {
          foo: {
            bar: '$bar',
          },
        },
      }),
    })

    const tree = await buildIdeal(path)

    const fooEdge = tree.edgesOut.get('foo')
    t.equal(fooEdge.valid, true, 'foo is valid')
    t.equal(fooEdge.to.version, '2.0.0')

    const barEdge = tree.edgesOut.get('bar')
    t.equal(barEdge.valid, true, 'top level bar is valid')
    t.equal(barEdge.to.version, '1.0.1')

    const nestedBarEdge = fooEdge.to.edgesOut.get('bar')
    t.equal(nestedBarEdge.valid, true, 'nested bar is valid')
    t.equal(nestedBarEdge.to.version, '1.0.1', 'nested bar version was overridden')

    t.equal(barEdge.to, nestedBarEdge.to, 'deduplicated tree correctly')
  })

  t.test('overrides a nested dependency with a reference to a direct dependency without a top level identifier', async (t) => {
    const registry = createRegistry(t, false)
    const fooPackuments = registry.packuments([
      { version: '1.0.0', dependencies: { bar: '1.0.0' } },
      { version: '1.0.1', dependencies: { bar: '1.0.1' } },
      { version: '2.0.0', dependencies: { bar: '2.0.0' } },
    ], 'foo')
    const fooManifest = registry.manifest({ name: 'foo', packuments: fooPackuments })
    const barPackuments = registry.packuments(['1.0.0', '1.0.1', '2.0.0'], 'bar')
    const barManifest = registry.manifest({ name: 'bar', packuments: barPackuments })
    await registry.package({ manifest: fooManifest })
    await registry.package({ manifest: barManifest })

    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        dependencies: {
          foo: '2.0.0',
          bar: '1.0.1',
        },
        overrides: {
          bar: '$bar',
        },
      }),
    })

    const tree = await buildIdeal(path)

    const fooEdge = tree.edgesOut.get('foo')
    t.equal(fooEdge.valid, true, 'foo is valid')
    t.equal(fooEdge.to.version, '2.0.0')

    const barEdge = tree.edgesOut.get('bar')
    t.equal(barEdge.valid, true, 'top level bar is valid')
    t.equal(barEdge.to.version, '1.0.1')

    const nestedBarEdge = fooEdge.to.edgesOut.get('bar')
    t.equal(nestedBarEdge.valid, true, 'nested bar is valid')
    t.equal(nestedBarEdge.to.version, '1.0.1', 'nested bar version was overridden')

    t.equal(barEdge.to, nestedBarEdge.to, 'deduplicated tree correctly')
  })

  t.test('overrides a peerDependency', async (t) => {
    const registry = createRegistry(t, false)
    const fooPackuments = registry.packuments([
      { version: '1.0.0', dependencies: { bar: '1.0.0' } },
      { version: '1.0.1', dependencies: { bar: '1.0.1' } },
      { version: '2.0.0', dependencies: { bar: '2.0.0' } },
    ], 'foo')
    const fooManifest = registry.manifest({ name: 'foo', packuments: fooPackuments })
    const barPackuments = registry.packuments(['1.0.0', '1.0.1', '2.0.0'], 'bar')
    const barManifest = registry.manifest({ name: 'bar', packuments: barPackuments })
    await registry.package({ manifest: fooManifest })
    await registry.package({ manifest: barManifest })

    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        dependencies: {
          foo: '1.0.1',
        },
        overrides: {
          foo: {
            bar: '2.0.0',
          },
        },
      }),
    })

    const tree = await buildIdeal(path)

    const fooEdge = tree.edgesOut.get('foo')
    t.equal(fooEdge.valid, true, 'foo is valid')
    t.equal(fooEdge.to.version, '1.0.1')

    const nestedBarEdge = fooEdge.to.edgesOut.get('bar')
    t.equal(nestedBarEdge.valid, true, 'peer bar is valid')
    t.equal(nestedBarEdge.to.version, '2.0.0', 'peer bar version was overridden')
  })

  t.test('overrides a peerDependency without top level specifier', async (t) => {
    const registry = createRegistry(t, false)
    const fooPackuments = registry.packuments([
      { version: '1.0.0', dependencies: { bar: '1.0.0' } },
      { version: '1.0.1', dependencies: { bar: '1.0.1' } },
      { version: '2.0.0', dependencies: { bar: '2.0.0' } },
    ], 'foo')
    const fooManifest = registry.manifest({ name: 'foo', packuments: fooPackuments })
    const barPackuments = registry.packuments(['1.0.0', '1.0.1', '2.0.0'], 'bar')
    const barManifest = registry.manifest({ name: 'bar', packuments: barPackuments })
    await registry.package({ manifest: fooManifest })
    await registry.package({ manifest: barManifest })

    // this again with no foo
    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        dependencies: {
          foo: '1.0.1',
        },
        overrides: {
          bar: '2.0.0',
        },
      }),
    })

    const tree = await buildIdeal(path)

    const fooEdge = tree.edgesOut.get('foo')
    t.equal(fooEdge.valid, true, 'foo is valid')
    t.equal(fooEdge.to.version, '1.0.1')

    const nestedBarEdge = fooEdge.to.edgesOut.get('bar')
    t.equal(nestedBarEdge.valid, true, 'peer bar is valid')
    t.equal(nestedBarEdge.to.version, '2.0.0', 'peer bar version was overridden')
  })

  t.test('can override inside a cyclical dep chain', async (t) => {
    const registry = createRegistry(t, false)
    const fooPackuments = registry.packuments([
      { version: '1.0.0', dependencies: { bar: '1.0.0' } },
      { version: '1.0.1', dependencies: { bar: '1.0.1' } },
      { version: '2.0.0', dependencies: { bar: '2.0.0' } },
    ], 'foo')
    const fooManifest = registry.manifest({ name: 'foo', packuments: fooPackuments })
    const barPackuments = registry.packuments([
      { version: '1.0.0', dependencies: { baz: '1.0.0' } },
      { version: '1.0.1', dependencies: { baz: '1.0.1' } },
      { version: '2.0.0', dependencies: { baz: '2.0.0' } },
    ], 'bar')
    const barManifest = registry.manifest({ name: 'bar', packuments: barPackuments })
    const bazPackuments = registry.packuments([
      { version: '1.0.0', dependencies: { foo: '1.0.0' } },
      { version: '1.0.1', dependencies: { foo: '1.0.1' } },
      { version: '2.0.0', dependencies: { foo: '2.0.0' } },
    ], 'baz')
    const bazManifest = registry.manifest({ name: 'baz', packuments: bazPackuments })
    await registry.package({ manifest: fooManifest, times: 2 })
    await registry.package({ manifest: barManifest, times: 2 })
    await registry.package({ manifest: bazManifest, times: 2 })

    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        dependencies: {
          foo: '1.0.1',
        },
        overrides: {
          foo: {
            foo: '2.0.0',
          },
        },
      }),
    })

    const tree = await buildIdeal(path)

    const fooEdge = tree.edgesOut.get('foo')
    t.equal(fooEdge.valid, true, 'foo is valid')
    t.equal(fooEdge.to.version, '1.0.1')

    const barEdge = fooEdge.to.edgesOut.get('bar')
    t.equal(barEdge.valid, true, 'bar is valid')
    t.equal(barEdge.to.version, '1.0.1', 'bar version is correct')

    const bazEdge = barEdge.to.edgesOut.get('baz')
    t.equal(bazEdge.valid, true, 'baz is valid')
    t.equal(bazEdge.to.version, '1.0.1', 'baz version is correct')

    const fooBazEdge = bazEdge.to.edgesOut.get('foo')
    t.equal(fooBazEdge.valid, true, 'cyclical foo is valid')
    t.equal(fooBazEdge.to.version, '2.0.0', 'override broke the cycle')
  })

  t.test('can fix an ERESOLVE with overrides', async (t) => {
    // this tree creates an ERESOLVE due to a@1 having a peer on b@1
    // and d@2 having a peer on b@2, to fix it we override the a@1 peer
    // to be b@2
    const registry = createRegistry(t, false)
    const aPackuments = registry.packuments([
      { version: '1.0.0', peerDependencies: { b: '1.0.0' } },
    ], 'a')
    const aManifest = registry.manifest({ name: 'a', packuments: aPackuments })
    const bPackuments = registry.packuments([
      { version: '1.0.0', peerDependencies: { c: '2.0.0' } },
      { version: '2.0.0', peerDependencies: { c: '2.0.0' } },
    ], 'b')
    const bManifest = registry.manifest({ name: 'b', packuments: bPackuments })
    const cPackuments = registry.packuments(['2.0.0'], 'c')
    const cManifest = registry.manifest({ name: 'c', packuments: cPackuments })
    const dPackuments = registry.packuments([
      { version: '2.0.0', peerDependencies: { b: '2.0.0' } },
    ], 'd')
    const dManifest = registry.manifest({ name: 'd', packuments: dPackuments })
    await registry.package({ manifest: aManifest, times: 2 })
    await registry.package({ manifest: bManifest, times: 4 })
    await registry.package({ manifest: cManifest, times: 2 })
    await registry.package({ manifest: dManifest, times: 2 })

    const pkg = {
      name: 'root',
      dependencies: {
        a: '1.x',
        d: '2.x',
      },
    }

    // start off with no overrides, prove we get an ERESOLVE
    const path = t.testdir({
      'package.json': JSON.stringify(pkg),
    })

    await t.rejects(buildIdeal(path), { code: 'ERESOLVE' }, 'prove we have an ERESOLVE')

    // add the override and overwrite the existing package.json
    pkg.overrides = { a: { b: '2' } }
    fs.writeFileSync(resolve(path, 'package.json'), JSON.stringify(pkg))

    const tree = await buildIdeal(path)

    const aEdge = tree.edgesOut.get('a')
    t.equal(aEdge.valid, true, 'a is valid')
    t.equal(aEdge.to.version, '1.0.0', 'a is 1.0.0')

    const abEdge = aEdge.to.edgesOut.get('b')
    t.equal(abEdge.valid, true, 'a->b is valid')
    t.equal(abEdge.to.version, '2.0.0', 'a->b was overridden to 2.0.0')

    const dEdge = tree.edgesOut.get('d')
    t.equal(dEdge.valid, true, 'd is valid')
    t.equal(dEdge.to.version, '2.0.0', 'd is 2.0.0')

    const dbEdge = dEdge.to.edgesOut.get('b')
    t.equal(dbEdge.valid, true, 'd->b is valid')
    t.equal(dbEdge.to.version, '2.0.0', 'd->b is 2.0.0')

    t.equal(abEdge.to, dbEdge.to, 'a->b and d->b point to same node')

    const bcEdge = abEdge.to.edgesOut.get('c')
    t.equal(bcEdge.valid, true, 'b->c is valid')
    t.equal(bcEdge.to.version, '2.0.0', 'b->c is 2.0.0')
  })

  t.test('overrides a workspace dependency', async (t) => {
    const registry = createRegistry(t, false)
    const packuments = registry.packuments(['1.0.0', '1.0.1', '2.0.0'], 'bar')
    const manifest = registry.manifest({ name: 'bar', packuments })
    await registry.package({ manifest })

    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        dependencies: {
          foo: '1.0.1',
        },
        overrides: {
          bar: '2.0.0',
        },
        workspaces: [
          './workspaces/*',
        ],
      }),
      workspaces: {
        foo: {
          'package.json': JSON.stringify({
            name: 'foo',
            version: '1.0.1',
            dependencies: {
              bar: '1.0.0',
            },
          }),
        },
      },
    })

    const tree = await buildIdeal(path)

    const fooEdge = tree.edgesOut.get('foo')
    t.equal(fooEdge.valid, true)

    // fooEdge.to is a link, so we need to look at the target for edgesOut
    const fooBarEdge = fooEdge.to.target.edgesOut.get('bar')
    t.equal(fooBarEdge.valid, true)
    t.equal(fooBarEdge.to.version, '2.0.0')
  })

  t.test('root overrides should be respected by workspaces on subsequent installs', async t => {
    // • The root package.json declares a workspaces field, a direct dependency on "abbrev" with version constraint "^1.1.1", and an overrides field for "abbrev" also "^1.1.1".
    // • The workspace "onepackage" depends on "abbrev" at "1.0.3".
    const rootPkg = {
      name: 'root',
      version: '1.0.0',
      workspaces: ['onepackage'],
      dependencies: {
        abbrev: '^1.1.1',
        wrappy: '1.0.1',
      },
      overrides: {
        abbrev: '^1.1.1',
        wrappy: '1.0.1',
      },
    }
    const workspacePkg = {
      name: 'onepackage',
      version: '1.0.0',
      dependencies: {
        abbrev: '1.0.3',
        wrappy: '1.0.1',
      },
    }

    createRegistry(t, true)

    const dir = t.testdir({
      'package.json': JSON.stringify(rootPkg, null, 2),
      onepackage: {
        'package.json': JSON.stringify(workspacePkg, null, 2),
      },
    })

    // fresh install
    const tree1 = await buildIdeal(dir)

    // The ideal tree should resolve "abbrev" at the root to 1.1.1.
    t.equal(
      tree1.children.get('abbrev').package.version,
      '1.1.1',
      'first install: root "abbrev" is forced to version 1.1.1'
    )
    // The workspace "onepackage" should not have its own nested "abbrev".
    const onepackageNode1 = tree1.children.get('onepackage').target
    t.notOk(
      onepackageNode1.children.has('abbrev'),
      'first install: workspace does not install "abbrev" separately'
    )

    // Write out the package-lock.json to disk to mimic a real install.
    await tree1.meta.save()

    // Simulate re-running install (which reads the package-lock).
    const tree2 = await buildIdeal(dir)

    // tree2 should NOT have its own abbrev dependency.
    const onepackageNode2 = tree2.children.get('onepackage').target
    t.notOk(
      onepackageNode2.children.has('abbrev'),
      'workspace should NOT have nested "abbrev" after subsequent install'
    )

    // The root "abbrev" should still be 1.1.1.
    t.equal(
      tree2.children.get('abbrev').package.version,
      '1.1.1',
      'second install: root "abbrev" is still forced to version 1.1.1')

    // Workspace targets inherit the root override set via their parent Link node, which is correct behavior needed for proper override propagation through the dependency tree.
    t.ok(
      onepackageNode2.overrides,
      'workspace target inherits root overrides via link propagation'
    )
  })
})

t.test('store files with a custom indenting', async t => {
  const tabIndentedPackageJson =
    fs.readFileSync(
      resolve(__dirname, '../fixtures/tab-indented-package-json/package.json'),
      'utf8'
    ).replace(/\r\n/g, '\n')
  const path = t.testdir({
    'package.json': tabIndentedPackageJson,
  })
  createRegistry(t, true)
  const tree = await buildIdeal(path)
  t.matchSnapshot(String(tree.meta))
})

t.test('should take devEngines in account', async t => {
  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'empty-update',
      devEngines: {
        runtime: {
          name: 'node',
        },
      },
    }),
  })
  createRegistry(t, false)
  const tree = await buildIdeal(path)
  t.matchSnapshot(String(tree.meta))
})

t.test('engine checking respects omit flags', async t => {
  const testFixture = resolve(fixtures, 'engine-omit-test')

  t.test('fail on engine mismatch in devDependencies without omit=dev', async t => {
    await t.rejects(buildIdeal(testFixture, {
      nodeVersion: '12.18.4',
      engineStrict: true,
    }),
    { code: 'EBADENGINE' },
    'should fail with EBADENGINE when devDependencies have engine mismatch'
    )
  })

  t.test('skip engine check for devDependencies with omit=dev', async t => {
    // This should NOT throw an EBADENGINE error
    await buildIdeal(testFixture, {
      nodeVersion: '12.18.4',
      engineStrict: true,
      omit: ['dev'],
    })
    t.pass('should succeed when omitting dev dependencies with engine mismatches')
  })

  t.test('skip engine check for optionalDependencies with omit=optional', async t => {
    const optionalFixture = resolve(fixtures, 'optional-engine-omit-test')
    await buildIdeal(optionalFixture, {
      nodeVersion: '12.18.4',
      engineStrict: true,
      omit: ['optional'],
    })
    t.pass('should succeed when omitting optional dependencies with engine mismatches')
  })

  t.test('skip engine check for peerDependencies with omit=peer', async t => {
    const peerFixture = resolve(fixtures, 'peer-engine-omit-test')
    await buildIdeal(peerFixture, {
      nodeVersion: '12.18.4',
      engineStrict: true,
      omit: ['peer'],
    })
    t.pass('should succeed when omitting peer dependencies with engine mismatches')
  })
})

t.test('installLinks behavior with project-internal file dependencies', async t => {
  t.test('project-internal file dependencies are always symlinked regardless of installLinks', async t => {
    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'test-root',
        version: '1.0.0',
        dependencies: {
          'local-pkg': 'file:./packages/local-pkg',
        },
      }),
      packages: {
        'local-pkg': {
          'package.json': JSON.stringify({
            name: 'local-pkg',
            version: '1.0.0',
            dependencies: {
              'local-shared': 'file:../local-shared', // Project-internal dependency
            },
          }),
          'index.js': 'module.exports = "local-pkg"',
        },
        'local-shared': {
          'package.json': JSON.stringify({
            name: 'local-shared',
            version: '1.0.0',
          }),
          'index.js': 'module.exports = "local-shared"',
        },
      },
    })

    createRegistry(t, false)

    // Test with installLinks=true (this used to fail before our fix)
    const arb = newArb(path, { installLinks: true })
    const tree = await arb.buildIdealTree()

    // Both packages should be present in the tree
    t.ok(tree.children.has('local-pkg'), 'local-pkg should be in the tree')
    t.ok(tree.children.has('local-shared'), 'local-shared should be in the tree')

    // Both should be Links (symlinked) because they are project-internal
    const localPkg = tree.children.get('local-pkg')
    const localShared = tree.children.get('local-shared')

    t.ok(localPkg.isLink, 'local-pkg should be a link')
    t.ok(localShared.isLink, 'local-shared should be a link (hoisted from local-pkg)')

    // Verify the paths are correct
    t.ok(localPkg.realpath.endsWith(join('packages', 'local-pkg')), 'local-pkg should link to correct path')
    t.ok(localShared.realpath.endsWith(join('packages', 'local-shared')), 'local-shared should link to correct path')
  })

  t.test('external file dependencies respect installLinks setting', async t => {
    // Create test structure with both project and external dependency in same testdir
    const testRoot = t.testdir({
      project: {
        'package.json': JSON.stringify({
          name: 'test-project',
          version: '1.0.0',
          dependencies: {
            'external-lib': 'file:../external-lib', // External dependency (outside project)
          },
        }),
      },
      'external-lib': {
        'package.json': JSON.stringify({
          name: 'external-lib',
          version: '1.0.0',
        }),
        'index.js': 'module.exports = "external-lib"',
      },
    })

    const projectPath = join(testRoot, 'project')
    createRegistry(t, false)

    // Test with installLinks=true - external dependency should be copied (not linked)
    const arbWithLinks = newArb(projectPath, { installLinks: true })
    const treeWithLinks = await arbWithLinks.buildIdealTree()

    t.ok(treeWithLinks.children.has('external-lib'), 'external-lib should be in the tree')
    const externalWithLinks = treeWithLinks.children.get('external-lib')
    t.notOk(externalWithLinks.isLink, 'external-lib should not be a link when installLinks=true')

    // Test with installLinks=false - external dependency should be linked
    const arbNoLinks = newArb(projectPath, { installLinks: false })
    const treeNoLinks = await arbNoLinks.buildIdealTree()

    t.ok(treeNoLinks.children.has('external-lib'), 'external-lib should be in the tree')
    const externalNoLinks = treeNoLinks.children.get('external-lib')
    t.ok(externalNoLinks.isLink, 'external-lib should be a link when installLinks=false')
  })

  t.test('mixed internal and external file dependencies', async t => {
    const testRoot = t.testdir({
      project: {
        'package.json': JSON.stringify({
          name: 'mixed-test',
          version: '1.0.0',
          dependencies: {
            'internal-pkg': 'file:./lib/internal-pkg',
            'external-dep': 'file:../external-dep', // External dependency
          },
        }),
        lib: {
          'internal-pkg': {
            'package.json': JSON.stringify({
              name: 'internal-pkg',
              version: '1.0.0',
              dependencies: {
                'internal-shared': 'file:../internal-shared', // Project-internal
              },
            }),
            'index.js': 'module.exports = "internal-pkg"',
          },
          'internal-shared': {
            'package.json': JSON.stringify({
              name: 'internal-shared',
              version: '1.0.0',
            }),
            'index.js': 'module.exports = "internal-shared"',
          },
        },
      },
      'external-dep': {
        'package.json': JSON.stringify({
          name: 'external-dep',
          version: '1.0.0',
        }),
        'index.js': 'module.exports = "external-dep"',
      },
    })

    const projectPath = join(testRoot, 'project')
    createRegistry(t, false)

    const arb = newArb(projectPath, { installLinks: true })
    const tree = await arb.buildIdealTree()

    // All dependencies should be present
    t.ok(tree.children.has('internal-pkg'), 'internal-pkg should be in tree')
    t.ok(tree.children.has('internal-shared'), 'internal-shared should be in tree')
    t.ok(tree.children.has('external-dep'), 'external-dep should be in tree')

    // Internal dependencies should be links (project-internal rule)
    const internalPkg = tree.children.get('internal-pkg')
    const internalShared = tree.children.get('internal-shared')
    t.ok(internalPkg.isLink, 'internal-pkg should be a link (project-internal)')
    t.ok(internalShared.isLink, 'internal-shared should be a link (project-internal)')

    // External dependency should not be a link (respects installLinks=true)
    const externalDep = tree.children.get('external-dep')
    t.notOk(externalDep.isLink, 'external-dep should not be a link (respects installLinks=true)')
  })

  t.test('code coverage for project-internal file dependency edge cases', async t => {
    const testRoot = t.testdir({
      'parent-dir-external': {
        'package.json': JSON.stringify({
          name: 'parent-dir-external',
          version: '1.0.0',
        }),
        'index.js': 'module.exports = "parent-dir-external"',
      },
      project: {
        'package.json': JSON.stringify({
          name: 'coverage-test',
          version: '1.0.0',
          dependencies: {
            'current-dir-dep': 'file:./current-dir-dep', // file:./ case
            'parent-dir-external': 'file:../parent-dir-external', // file:../ case outside project
          },
        }),
        'current-dir-dep': {
          'package.json': JSON.stringify({
            name: 'current-dir-dep',
            version: '1.0.0',
          }),
          'index.js': 'module.exports = "current-dir-dep"',
        },
      },
    })

    const projectPath = join(testRoot, 'project')
    createRegistry(t, false)

    // Test with installLinks=false to verify external dependencies respect setting
    const arb = newArb(projectPath, { installLinks: false })
    const tree = await arb.buildIdealTree()

    t.ok(tree.children.has('current-dir-dep'), 'current-dir-dep should be in tree')
    t.ok(tree.children.has('parent-dir-external'), 'parent-dir-external should be in tree')

    const currentDirDep = tree.children.get('current-dir-dep')
    const parentDirExternal = tree.children.get('parent-dir-external')

    // current-dir-dep should be a link (project-internal always links)
    t.ok(currentDirDep.isLink, 'current-dir-dep should be a link (file:./ within project)')

    // parent-dir-external should ALSO be a link (external, but installLinks=false means link everything)
    t.ok(parentDirExternal.isLink, 'parent-dir-external should be a link (file:../ outside project, installLinks=false means link)')

    // Verify the logic branches - current-dir should resolve within project, parent-dir should not
    t.match(currentDirDep.realpath, new RegExp(join(testRoot, 'project').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      'current-dir-dep realpath should be within project root')
  })

  t.test('installLinks=true with nested project-internal file dependencies', async t => {
    // Test a more complex scenario with nested dependencies to ensure comprehensive coverage
    const testRoot = t.testdir({
      project: {
        'package.json': JSON.stringify({
          name: 'nested-test',
          version: '1.0.0',
          dependencies: {
            'wrapper-pkg': 'file:./packages/wrapper-pkg',
          },
        }),
        packages: {
          'wrapper-pkg': {
            'package.json': JSON.stringify({
              name: 'wrapper-pkg',
              version: '1.0.0',
              dependencies: {
                'nested-dep': 'file:../nested-dep',
              },
            }),
          },
          'nested-dep': {
            'package.json': JSON.stringify({
              name: 'nested-dep',
              version: '1.0.0',
            }),
          },
        },
      },
    })

    const projectPath = join(testRoot, 'project')
    createRegistry(t, false)

    const arb = newArb(projectPath, { installLinks: true })
    const tree = await arb.buildIdealTree()

    const wrapperPkg = tree.children.get('wrapper-pkg')
    const nestedDep = tree.children.get('nested-dep')

    t.ok(wrapperPkg, 'wrapper-pkg should be found')
    t.ok(wrapperPkg.isLink, 'wrapper-pkg should be a link (project-internal)')
    t.ok(nestedDep, 'nested-dep should be found')
    t.ok(nestedDep.isLink, 'nested-dep should be a link (project-internal)')
  })

  t.test('installLinks=true with transitive external file dependencies', async t => {
    // mainpkg installs b (external file dep) with --install-links
    // b depends on a (another external file dep via file:../a)
    // Both should be installed (not linked) and dependencies should resolve correctly
    const testRoot = t.testdir({
      a: {
        'package.json': JSON.stringify({
          name: 'a',
          main: 'index.js',
        }),
        'index.js': 'export const A = "A";',
      },
      b: {
        'package.json': JSON.stringify({
          name: 'b',
          main: 'index.js',
          dependencies: {
            a: 'file:../a',
          },
        }),
        'index.js': 'import {A} from "a";export const fn = () => console.log(A);',
      },
      mainpkg: {
        'package.json': JSON.stringify({}),
      },
    })

    const mainpkgPath = join(testRoot, 'mainpkg')
    const bPath = join(testRoot, 'b')
    createRegistry(t, false)

    const arb = newArb(mainpkgPath, { installLinks: true })

    // Add the external file dependency using the full path
    await arb.buildIdealTree({ add: [`file:${bPath}`] })

    const tree = arb.idealTree

    // Both packages should be present in the tree
    const packageB = tree.children.get('b')
    const packageA = tree.children.get('a')

    t.ok(packageB, 'package b should be found in tree')
    t.ok(packageA, 'package a should be found in tree (transitive dependency)')

    // Both should be installed (not linked) due to installLinks=true
    t.notOk(packageB.isLink, 'package b should not be a link (installLinks=true)')
    t.notOk(packageA.isLink, 'package a should not be a link (transitive with installLinks=true)')

    // Verify that the resolved paths are correct
    t.match(packageB.resolved, /file:.*[/\\]b$/, 'package b should have correct resolved path')
    t.match(packageA.resolved, /file:.*[/\\]a$/, 'package a should have correct resolved path')

    // Verify the dependency relationship
    const edgeToA = packageB.edgesOut.get('a')
    t.ok(edgeToA, 'package b should have an edge to a')
    t.ok(edgeToA.valid, 'the edge from b to a should be valid')
    t.equal(edgeToA.to, packageA, 'the edge from b should point to package a')
  })
})

t.test('re-queue already-seen nodes when placed dep invalidates peerOptional (save=true, #8726)', async t => {
  // Scenario: alpha has peerOptional on shared@1.0.0, beta has dep on shared@^1.0.0.
  // With save=true, alpha is processed first (alphabetical order in DepsQueue),
  // its peerOptional is not a problem (missing is OK for peerOptional).
  // Beta is processed next, placing shared@1.1.0 (latest ^1.0.0).
  // This invalidates alpha's peerOptional edge, triggering re-queue of alpha.
  const registry = createRegistry(t, false)

  const alphaPack = registry.packument({
    name: 'alpha',
    version: '1.0.0',
    peerDependencies: { shared: '1.0.0' },
    peerDependenciesMeta: { shared: { optional: true } },
  })
  const alphaManifest = registry.manifest({ name: 'alpha', packuments: [alphaPack] })
  await registry.package({ manifest: alphaManifest })

  const betaPack = registry.packument({
    name: 'beta',
    version: '1.0.0',
    dependencies: { shared: '^1.0.0' },
  })
  const betaManifest = registry.manifest({ name: 'beta', packuments: [betaPack] })
  await registry.package({ manifest: betaManifest })

  const sharedPacks = registry.packuments(['1.0.0', '1.1.0'], 'shared')
  const sharedManifest = registry.manifest({ name: 'shared', packuments: sharedPacks })
  await registry.package({ manifest: sharedManifest, times: 2 })

  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'test-8726-install',
      version: '1.0.0',
      dependencies: {
        alpha: '1.0.0',
        beta: '1.0.0',
      },
    }),
  })

  const arb = newArb(path, { save: true })
  const tree = await arb.buildIdealTree()

  t.ok(tree.children.get('alpha'), 'alpha is in the tree')
  t.ok(tree.children.get('beta'), 'beta is in the tree')
  t.ok(tree.children.get('shared'), 'shared is in the tree')
})

t.test('re-queue already-seen nodes when save=false update invalidates peerOptional', async t => {
  const registry = createRegistry(t, false)

  const alphaPack = registry.packument({
    name: 'alpha',
    version: '1.0.0',
    peerDependencies: { shared: '1.0.0' },
    peerDependenciesMeta: { shared: { optional: true } },
  })
  const alphaManifest = registry.manifest({ name: 'alpha', packuments: [alphaPack] })
  await registry.package({ manifest: alphaManifest })

  const betaPack = registry.packument({
    name: 'beta',
    version: '1.0.0',
    dependencies: { shared: '^1.0.0' },
  })
  const betaManifest = registry.manifest({ name: 'beta', packuments: [betaPack] })
  await registry.package({ manifest: betaManifest })

  const sharedPacks = registry.packuments(['1.0.0', '1.1.0'], 'shared')
  const sharedManifest = registry.manifest({ name: 'shared', packuments: sharedPacks })
  await registry.package({ manifest: sharedManifest, times: 2 })

  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'test-8726-save-false-update',
      version: '1.0.0',
      dependencies: {
        alpha: '1.0.0',
        beta: '1.0.0',
      },
    }),
  })

  const arb = newArb(path, { save: false })
  const tree = await arb.buildIdealTree({ update: true })

  t.ok(tree.children.get('alpha'), 'alpha is in the tree')
  t.ok(tree.children.get('beta'), 'beta is in the tree')
  t.ok(tree.children.get('shared'), 'shared is in the tree')
})

t.test('skip invalid peerOptional edges when save=false and not mutating (#8726)', async t => {
  // With save=false and no tree mutation (npm ci behavior), invalid peerOptional
  // edges should NOT be treated as problems. The locked tree is trusted as-is.
  createRegistry(t, false)

  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'test-8726-ci',
      version: '1.0.0',
      dependencies: {
        alpha: '1.0.0',
        beta: '1.0.0',
      },
    }),
    'package-lock.json': JSON.stringify({
      name: 'test-8726-ci',
      version: '1.0.0',
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': {
          name: 'test-8726-ci',
          version: '1.0.0',
          dependencies: { alpha: '1.0.0', beta: '1.0.0' },
        },
        'node_modules/alpha': {
          version: '1.0.0',
          resolved: 'https://registry.npmjs.org/alpha/-/alpha-1.0.0.tgz',
          peerDependencies: { shared: '1.0.0' },
          peerDependenciesMeta: { shared: { optional: true } },
        },
        'node_modules/beta': {
          version: '1.0.0',
          resolved: 'https://registry.npmjs.org/beta/-/beta-1.0.0.tgz',
          dependencies: { shared: '^1.0.0' },
        },
        'node_modules/shared': {
          version: '1.1.0',
          resolved: 'https://registry.npmjs.org/shared/-/shared-1.1.0.tgz',
        },
      },
    }),
  })

  const arb = newArb(path, { save: false })
  const tree = await arb.buildIdealTree()

  t.ok(tree.children.get('alpha'), 'alpha is in the tree')
  t.ok(tree.children.get('beta'), 'beta is in the tree')
  t.equal(tree.children.get('shared').version, '1.1.0',
    'shared stays at 1.1.0 - peerOptional mismatch is not treated as a problem')
})

t.test('save=false non-mutating build ignores invalid peerOptional problem edges', async t => {
  const registry = createRegistry(t, false)

  const gammaPack = registry.packument({
    name: 'gamma',
    version: '1.0.0',
  })
  const gammaManifest = registry.manifest({ name: 'gamma', packuments: [gammaPack] })
  await registry.package({ manifest: gammaManifest })

  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'test-8726-save-false-non-mutating-problem-edges',
      version: '1.0.0',
      dependencies: {
        alpha: '1.0.0',
      },
    }),
    'package-lock.json': JSON.stringify({
      name: 'test-8726-save-false-non-mutating-problem-edges',
      version: '1.0.0',
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': {
          name: 'test-8726-save-false-non-mutating-problem-edges',
          version: '1.0.0',
          dependencies: { alpha: '1.0.0' },
        },
        'node_modules/alpha': {
          version: '1.0.0',
          resolved: 'https://registry.npmjs.org/alpha/-/alpha-1.0.0.tgz',
          dependencies: { gamma: '1.0.0' },
          peerDependencies: { shared: '1.0.0' },
          peerDependenciesMeta: { shared: { optional: true } },
        },
        'node_modules/shared': {
          version: '1.1.0',
          resolved: 'https://registry.npmjs.org/shared/-/shared-1.1.0.tgz',
        },
      },
    }),
  })

  const arb = newArb(path, { save: false })
  const tree = await arb.buildIdealTree()

  t.ok(tree.children.get('gamma'), 'missing non-peer dependency is resolved')
})

t.test('update does not leave invalid peerOptional edges when save=false', async t => {
  // npm update defaults to save=false because it should not rewrite package.json
  // ranges. It still mutates and writes the lockfile, so it cannot use the
  // npm-ci behavior of trusting invalid peerOptional edges in the locked tree.
  const registry = createRegistry(t, false)

  const alphaPacks = [
    registry.packument({ name: 'alpha', version: '1.0.0' }),
    registry.packument({
      name: 'alpha',
      version: '1.1.0',
      peerDependencies: { shared: '^1.0.0' },
      peerDependenciesMeta: { shared: { optional: true } },
    }),
  ]
  const alphaManifest = registry.manifest({ name: 'alpha', packuments: alphaPacks })
  await registry.package({ manifest: alphaManifest })

  const sharedPacks = registry.packuments(['1.0.0', '2.0.0', '2.0.1'], 'shared')
  const sharedManifest = registry.manifest({ name: 'shared', packuments: sharedPacks })
  await registry.package({ manifest: sharedManifest, times: 2 })

  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'test-peer-optional-update',
      version: '1.0.0',
      dependencies: {
        alpha: '^1.0.0',
        shared: '^2.0.0',
      },
    }),
    'package-lock.json': JSON.stringify({
      name: 'test-peer-optional-update',
      version: '1.0.0',
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': {
          name: 'test-peer-optional-update',
          version: '1.0.0',
          dependencies: { alpha: '^1.0.0', shared: '^2.0.0' },
        },
        'node_modules/alpha': {
          version: '1.0.0',
          resolved: 'https://registry.npmjs.org/alpha/-/alpha-1.0.0.tgz',
        },
        'node_modules/shared': {
          version: '2.0.0',
          resolved: 'https://registry.npmjs.org/shared/-/shared-2.0.0.tgz',
        },
      },
    }),
  })

  const arb = newArb(path, { save: false })
  await t.rejects(arb.buildIdealTree({ update: true }), {
    code: 'ERESOLVE',
  }, 'lockfile-mutating update should reject instead of keeping an invalid peerOptional edge')
})

t.test('add does not leave invalid peerOptional edges when save=false', async t => {
  // npm install <pkg> --no-save also mutates and writes the lockfile without
  // changing package.json. It should not use npm-ci behavior either.
  const registry = createRegistry(t, false)

  const alphaPack = registry.packument({
    name: 'alpha',
    version: '1.0.0',
    peerDependencies: { shared: '^1.0.0' },
    peerDependenciesMeta: { shared: { optional: true } },
  })
  const alphaManifest = registry.manifest({ name: 'alpha', packuments: [alphaPack] })
  await registry.package({ manifest: alphaManifest })

  const sharedPacks = registry.packuments(['1.0.0', '2.0.0'], 'shared')
  const sharedManifest = registry.manifest({ name: 'shared', packuments: sharedPacks })
  await registry.package({ manifest: sharedManifest, times: 2 })

  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'test-peer-optional-add',
      version: '1.0.0',
      dependencies: {
        shared: '^2.0.0',
      },
    }),
    'package-lock.json': JSON.stringify({
      name: 'test-peer-optional-add',
      version: '1.0.0',
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': {
          name: 'test-peer-optional-add',
          version: '1.0.0',
          dependencies: { shared: '^2.0.0' },
        },
        'node_modules/shared': {
          version: '2.0.0',
          resolved: 'https://registry.npmjs.org/shared/-/shared-2.0.0.tgz',
        },
      },
    }),
  })

  const arb = newArb(path, { save: false })
  await t.rejects(arb.buildIdealTree({ add: ['alpha@1.0.0'] }), {
    code: 'ERESOLVE',
  }, 'lockfile-mutating add should reject instead of keeping an invalid peerOptional edge')
})

t.test('circular peer back-off does not crash when node is detached mid-resolution (#5222)', async t => {
  // host (installed) has optional peer plugin@^1.0.0. Adding plugin resolves plugin@2.0.0,
  // whose peer set replaces it with plugin@1.0.0 to satisfy host, detaching plugin@2 mid-loop.
  // Previously the invalid edge then crashed #explainPeerConflict on the detached node.
  const registry = createRegistry(t, false)

  const hostPack = registry.packument({
    name: 'host',
    version: '1.0.0',
    peerDependencies: { plugin: '^1.0.0' },
    peerDependenciesMeta: { plugin: { optional: true } },
  })
  const hostManifest = registry.manifest({ name: 'host', packuments: [hostPack] })
  await registry.package({ manifest: hostManifest, times: 2 })

  const pluginPacks = [
    registry.packument({ name: 'plugin', version: '1.0.0', peerDependencies: { host: '*' } }),
    registry.packument({ name: 'plugin', version: '2.0.0', peerDependencies: { host: '*' } }),
  ]
  const pluginManifest = registry.manifest({ name: 'plugin', packuments: pluginPacks })
  await registry.package({ manifest: pluginManifest, times: 2 })

  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'test-5222',
      version: '1.0.0',
      devDependencies: { host: '^1.0.0' },
    }),
    node_modules: {
      host: {
        'package.json': JSON.stringify({
          name: 'host',
          version: '1.0.0',
          peerDependencies: { plugin: '^1.0.0' },
          peerDependenciesMeta: { plugin: { optional: true } },
        }),
      },
    },
  })

  const arb = newArb(path)
  const tree = await arb.buildIdealTree({ add: ['plugin'], saveType: 'dev' })

  t.equal(tree.children.get('plugin').version, '1.0.0',
    'backs off to plugin@1.0.0 to satisfy the optional peer instead of crashing')
})

t.test('does not fetch packuments for peerOptional deps that will not be installed', async t => {
  const registry = createRegistry(t, false)

  const hostPack = registry.packument({
    name: 'host',
    version: '1.0.0',
    peerDependencies: { plugin: '^1.0.0' },
    peerDependenciesMeta: { plugin: { optional: true } },
  })
  const hostManifest = registry.manifest({ name: 'host', packuments: [hostPack] })
  await registry.package({ manifest: hostManifest })

  const path = t.testdir({
    'package.json': JSON.stringify({
      dependencies: { host: '^1.0.0' },
    }),
  })

  const arb = newArb(path)
  const tree = await arb.buildIdealTree()

  t.equal(tree.children.get('host').version, '1.0.0', 'installed host')
  t.equal(tree.children.get('plugin'), undefined, 'did not install the optional peer')
  const edge = tree.children.get('host').edgesOut.get('plugin')
  t.equal(edge.type, 'peerOptional')
  t.equal(edge.to, null, 'peerOptional edge left unresolved')
  t.ok(edge.valid, 'missing peerOptional edge is valid')
})

t.test('resolves peerOptional deps installed by another dependent', async t => {
  const registry = createRegistry(t, false)

  const hostPack = registry.packument({
    name: 'host',
    version: '1.0.0',
    peerDependencies: { plugin: '^1.0.0' },
    peerDependenciesMeta: { plugin: { optional: true } },
  })
  const hostManifest = registry.manifest({ name: 'host', packuments: [hostPack] })
  await registry.package({ manifest: hostManifest })

  const otherPack = registry.packument({
    name: 'other',
    version: '1.0.0',
    dependencies: { plugin: '^1.0.0' },
  })
  const otherManifest = registry.manifest({ name: 'other', packuments: [otherPack] })
  await registry.package({ manifest: otherManifest })

  const pluginManifest = registry.manifest({ name: 'plugin' })
  await registry.package({ manifest: pluginManifest })

  const path = t.testdir({
    'package.json': JSON.stringify({
      dependencies: { host: '^1.0.0', other: '^1.0.0' },
    }),
  })

  const arb = newArb(path)
  const tree = await arb.buildIdealTree()

  const plugin = tree.children.get('plugin')
  t.ok(plugin, 'installed the plugin for the dependent that requires it')
  const edge = tree.children.get('host').edgesOut.get('plugin')
  t.equal(edge.type, 'peerOptional')
  t.equal(edge.to, plugin, 'peerOptional edge resolved to the installed plugin')
  t.ok(edge.valid, 'peerOptional edge is valid')
})

t.test('does not fetch packuments for peerOptional deps satisfied by the actual tree', async t => {
  const registry = createRegistry(t, false)

  const hostPack = registry.packument({
    name: 'host',
    version: '1.0.0',
    peerDependencies: { plugin: '^1.0.0' },
    peerDependenciesMeta: { plugin: { optional: true } },
  })
  const hostManifest = registry.manifest({ name: 'host', packuments: [hostPack] })
  await registry.package({ manifest: hostManifest })

  const path = t.testdir({
    node_modules: {
      other: {
        'package.json': JSON.stringify({
          name: 'other',
          version: '1.0.0',
          dependencies: { plugin: '^1.0.0' },
        }),
      },
      plugin: {
        'package.json': JSON.stringify({
          name: 'plugin',
          version: '1.0.0',
        }),
      },
    },
    'package.json': JSON.stringify({
      dependencies: { other: '^1.0.0' },
    }),
  })

  const arb = newArb(path)
  const tree = await arb.buildIdealTree({ add: ['host@^1.0.0'] })

  const plugin = tree.children.get('plugin')
  t.equal(plugin.version, '1.0.0', 'kept the already installed plugin')
  const edge = tree.children.get('host').edgesOut.get('plugin')
  t.equal(edge.type, 'peerOptional')
  t.equal(edge.to, plugin, 'peerOptional edge resolved to the existing plugin')
  t.ok(edge.valid, 'peerOptional edge is valid')
})

t.test('peerOptional prefers existing tree node over registry fetch (#9249)', async t => {
  // Reproduction: ts-jest has peerOptional jest-util@"^29||^30".
  // @types/jest@28 → expect@28 → jest-util@28 placed at root first.
  // jest@29 → jest-util@29 nested (root slot taken by @28).
  // ts-jest re-queued, peerOptional jest-util resolves to root @28 → INVALID.
  // Without fix: #nodeFromEdge fetches jest-util@30 (latest ^29||^30), blocks @29.
  // With fix: #findHoistableNode finds nested @29, PlaceDep hoists it to root.
  const registry = createRegistry(t, false)

  const jestPack = registry.packument({
    name: 'jest',
    version: '29.0.0',
    dependencies: { 'jest-util': '^29.0.0' },
  })
  const jestManifest = registry.manifest({ name: 'jest', packuments: [jestPack] })
  await registry.package({ manifest: jestManifest })

  const tsJestPack = registry.packument({
    name: 'ts-jest',
    version: '29.0.0',
    peerDependencies: { jest: '^29.0.0', 'jest-util': '^29.0.0 || ^30.0.0' },
    peerDependenciesMeta: { 'jest-util': { optional: true } },
  })
  const tsJestManifest = registry.manifest({ name: 'ts-jest', packuments: [tsJestPack] })
  await registry.package({ manifest: tsJestManifest })

  const expectPack = registry.packument({
    name: 'expect',
    version: '28.0.0',
    dependencies: { 'jest-util': '^28.0.0' },
  })
  const expectManifest = registry.manifest({ name: 'expect', packuments: [expectPack] })
  await registry.package({ manifest: expectManifest })

  const atTypesPack = registry.packument({
    name: '@types/jest',
    version: '28.0.0',
    dependencies: { expect: '^28.0.0' },
  })
  const atTypesManifest = registry.manifest({ name: '@types/jest', packuments: [atTypesPack] })
  await registry.package({ manifest: atTypesManifest })

  // Only publish 28, 29, and 30.
  const jestUtilPacks = registry.packuments(['28.0.0', '29.0.0', '30.0.0'], 'jest-util')
  const jestUtilManifest = registry.manifest({ name: 'jest-util', packuments: jestUtilPacks })
  await registry.package({ manifest: jestUtilManifest, times: 2 })

  const path = t.testdir({
    'package.json': JSON.stringify({
      dependencies: {
        jest: '^29.0.0',
        'ts-jest': '^29.0.0',
        '@types/jest': '^28.0.0',
      },
    }),
  })

  const arb = newArb(path)
  const tree = await arb.buildIdealTree()

  // jest-util@29 at root — found via #findHoistableNode, not fetched as @30
  t.equal(tree.children.get('jest-util').version, '29.0.0',
    'jest-util@29 hoisted to root from nested location')

  // ts-jest's peerOptional resolved to @29 from the tree, not @30 from registry
  const tsJest = tree.children.get('ts-jest')
  const peerOptEdge = tsJest.edgesOut.get('jest-util')
  t.equal(peerOptEdge.to.version, '29.0.0',
    'ts-jest peerOptional jest-util resolved to @29')

  // jest-util@28 nested under expect (incompatible with root @29)
  const expectNode = [...tree.inventory.query('name', 'expect')][0]
  t.equal(expectNode?.children?.get('jest-util')?.version, '28.0.0',
    'jest-util@28 nested under expect')
})

t.test('peerOptional skips dedupe shortcut when update.names includes the dep', async t => {
  // Same scenario as above, but with update: { names: ['jest-util'] }.
  // skipExistingShortcut=true so #findHoistableNode is NOT called;
  // #nodeFromEdge fetches from registry, getting jest-util@30 (latest matching ^29||^30).
  const registry = createRegistry(t, false)

  const jestPack = registry.packument({
    name: 'jest',
    version: '29.0.0',
    dependencies: { 'jest-util': '^29.0.0' },
  })
  await registry.package({ manifest: registry.manifest({ name: 'jest', packuments: [jestPack] }) })

  const tsJestPack = registry.packument({
    name: 'ts-jest',
    version: '29.0.0',
    peerDependencies: { jest: '^29.0.0', 'jest-util': '^29.0.0 || ^30.0.0' },
    peerDependenciesMeta: { 'jest-util': { optional: true } },
  })
  await registry.package({ manifest: registry.manifest({ name: 'ts-jest', packuments: [tsJestPack] }) })

  const expectPack = registry.packument({
    name: 'expect',
    version: '28.0.0',
    dependencies: { 'jest-util': '^28.0.0' },
  })
  await registry.package({ manifest: registry.manifest({ name: 'expect', packuments: [expectPack] }) })

  const atTypesPack = registry.packument({
    name: '@types/jest',
    version: '28.0.0',
    dependencies: { expect: '^28.0.0' },
  })
  await registry.package({ manifest: registry.manifest({ name: '@types/jest', packuments: [atTypesPack] }) })

  const jestUtilPacks = registry.packuments(['28.0.0', '29.0.0', '30.0.0'], 'jest-util')
  await registry.package({ manifest: registry.manifest({ name: 'jest-util', packuments: jestUtilPacks }), times: 3 })

  const path = t.testdir({
    'package.json': JSON.stringify({
      dependencies: {
        jest: '^29.0.0',
        'ts-jest': '^29.0.0',
        '@types/jest': '^28.0.0',
      },
    }),
  })

  const arb = newArb(path)
  const tree = await arb.buildIdealTree({ update: { names: ['jest-util'] } })

  // With skipExistingShortcut=true, #nodeFromEdge fetches from registry
  // so jest-util@30 (latest matching ^29||^30) is used instead of deduping @29
  const tsJest = tree.children.get('ts-jest')
  const peerOptEdge = tsJest.edgesOut.get('jest-util')
  t.equal(peerOptEdge.to?.version, '30.0.0', 'peerOptional jest-util refetched to @30, not deduped to @29')
})

t.test('overrides with bundledDependencies', async t => {
  t.test('does not infinite loop with bundledDependencies and overrides', async t => {
    // https://github.com/npm/cli/issues/9227
    const registry = createRegistry(t, false)

    const bPacks = registry.packuments([
      { version: '1.0.0', dependencies: { bar: '1.0.0' } },
    ], 'b')
    const cPacks = registry.packuments([
      { version: '1.0.0', dependencies: { bar: '1.0.0' } },
    ], 'c')
    const barPacks = registry.packuments(['1.0.0', '2.0.0'], 'bar')
    await registry.package({ manifest: registry.manifest({ name: 'b', packuments: bPacks }) })
    await registry.package({ manifest: registry.manifest({ name: 'c', packuments: cPacks }) })
    await registry.package({ manifest: registry.manifest({ name: 'bar', packuments: barPacks }) })

    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        dependencies: { b: '1.0.0', c: '1.0.0' },
        bundledDependencies: true,
        overrides: { bar: '2.0.0' },
      }),
    })

    const tree = await buildIdeal(path)
    t.equal(tree.children.get('bar').version, '2.0.0', 'override applied')
  })

  t.test('overrides apply to deps the root will bundle and edges are valid', async t => {
    const registry = createRegistry(t, false)

    const fooPacks = registry.packuments([
      { version: '1.0.0', dependencies: { bar: '1.0.0' } },
    ], 'foo')
    const barPacks = registry.packuments(['1.0.0', '2.0.0'], 'bar')
    await registry.package({ manifest: registry.manifest({ name: 'foo', packuments: fooPacks }) })
    await registry.package({ manifest: registry.manifest({ name: 'bar', packuments: barPacks }) })

    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        dependencies: { foo: '1.0.0' },
        bundledDependencies: ['foo'],
        overrides: { bar: '2.0.0' },
      }),
    })

    const tree = await buildIdeal(path)
    t.equal(tree.children.get('bar').version, '2.0.0', 'override installed correct version')

    const fooBarEdge = tree.edgesOut.get('foo').to.edgesOut.get('bar')
    t.equal(fooBarEdge.valid, true, 'overridden edge is valid')
  })

  t.test('overrides do not apply inside a dependency that bundles', async t => {
    const registry = createRegistry(t, false)

    const depPacks = registry.packuments([{
      version: '1.0.0',
      dependencies: { bar: '1.0.0' },
      bundleDependencies: ['bar'],
    }], 'dep')
    await registry.package({ manifest: registry.manifest({ name: 'dep', packuments: depPacks }) })

    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        dependencies: { dep: '1.0.0' },
        overrides: { bar: '2.0.0' },
      }),
    })

    const tree = await buildIdeal(path)
    t.equal(tree.edgesOut.get('dep').valid, true, 'dep edge is valid')
    t.notOk(tree.children.get('bar'), 'bar stays inside dep bundle')
  })
})

t.test('allow-directory=root permits a top-level directory dependency', async t => {
  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'root-pkg',
      version: '1.0.0',
      dependencies: { 'dir-dep': 'file:./dir-dep' },
    }),
    'dir-dep': {
      'package.json': JSON.stringify({ name: 'dir-dep', version: '1.0.0' }),
    },
  })
  const tree = await buildIdeal(path, { allowDirectory: 'root' })
  t.ok(tree.children.get('dir-dep'), 'dir-dep is in the ideal tree')
  t.equal(tree.children.get('dir-dep').isLink, true, 'dir-dep is a Link node')
})

t.test('allow-directory=none blocks a top-level directory dependency before the symlink branch', async t => {
  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'root-pkg',
      version: '1.0.0',
      dependencies: { 'dir-dep': 'file:./dir-dep' },
    }),
    'dir-dep': {
      'package.json': JSON.stringify({ name: 'dir-dep', version: '1.0.0' }),
    },
  })
  await t.rejects(
    buildIdeal(path, { allowDirectory: 'none' }),
    { code: 'EALLOWDIRECTORY' },
    'arborist refuses before reaching pacote or the Link branch'
  )
})

t.test('allow-directory=root blocks a transitive directory dependency', async t => {
  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'root-pkg',
      version: '1.0.0',
      dependencies: { parent: 'file:./parent' },
    }),
    parent: {
      'package.json': JSON.stringify({
        name: 'parent',
        version: '1.0.0',
        dependencies: { child: 'file:./child' },
      }),
      child: {
        'package.json': JSON.stringify({ name: 'child', version: '1.0.0' }),
      },
    },
  })
  await t.rejects(
    buildIdeal(path, { allowDirectory: 'root' }),
    { code: 'EALLOWDIRECTORY' },
    'transitive directory dep is refused because edge.from is not the project root'
  )
})

t.test('allow-directory=root soft-skips a transitive optional directory dependency', async t => {
  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'root-pkg',
      version: '1.0.0',
      dependencies: { parent: 'file:./parent' },
    }),
    parent: {
      'package.json': JSON.stringify({
        name: 'parent',
        version: '1.0.0',
        optionalDependencies: { 'opt-child': 'file:./opt-child' },
      }),
      'opt-child': {
        'package.json': JSON.stringify({ name: 'opt-child', version: '1.0.0' }),
      },
    },
  })
  const tree = await buildIdeal(path, { allowDirectory: 'root' })
  t.ok(tree.children.get('parent'), 'parent (root-edge) is in the tree')
  const optChild = [...tree.inventory.values()].find(n => n.name === 'opt-child')
  t.ok(optChild, 'blocked optional transitive is recorded in the tree')
  t.equal(optChild.inert, true, 'blocked optional transitive is marked inert (will not be reified)')
})

t.test('incomplete manifest from proxy registry prunes optional dep (#9342)', async t => {
  // When a proxy/upstream registry returns an
  // incomplete manifest for a platform-specific optional dep it hasn't
  // cached, the version field is missing.  Our fix in #nodeFromSpec
  // treats this as EINCOMPLETEMANIFEST load failure so that
  // #pruneFailedOptional() marks it inert instead of writing a broken
  // lockfile entry like {"optional": true}.
  const registry = createRegistry(t, false)

  // parent package with an optional dep
  const esbuildPack = registry.packument({
    name: 'esbuild',
    version: '0.27.7',
    optionalDependencies: {
      '@esbuild/aix-ppc64': '0.27.7',
    },
  })
  const esbuildManifest = registry.manifest({ name: 'esbuild', packuments: [esbuildPack] })
  await registry.package({ manifest: esbuildManifest })

  // simulate proxy registry returning incomplete manifest (no version field)
  await registry.package({
    manifest: {
      _id: '@esbuild/aix-ppc64',
      _rev: '00-incomplete',
      name: '@esbuild/aix-ppc64',
      description: 'incomplete proxy manifest',
      'dist-tags': { latest: '0.27.7' },
      versions: {
        '0.27.7': {
          _id: '@esbuild/aix-ppc64@0.27.7',
          name: '@esbuild/aix-ppc64',
          // NO version field — this is the proxy registry bug
          dependencies: {},
          dist: {
            tarball: 'https://registry.npmjs.org/@esbuild/aix-ppc64/-/aix-ppc64-0.27.7.tgz',
          },
        },
      },
    },
  })

  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'test-incomplete-manifest',
      version: '1.0.0',
      devDependencies: { esbuild: '^0.27.0' },
    }),
  })

  const arb = newArb(path)
  const tree = await arb.buildIdealTree()

  // esbuild itself should be in the tree
  t.ok(tree.children.get('esbuild'), 'esbuild is installed')
  t.equal(tree.children.get('esbuild').version, '0.27.7', 'esbuild has correct version')

  // @esbuild/aix-ppc64 should be marked inert (EINCOMPLETEMANIFEST → loadFailure)
  // pruneFailedOptional marks it inert so it won't be written to lockfile
  const aixNodes = [...tree.inventory.query('name', '@esbuild/aix-ppc64')]
  const aixNode = aixNodes.find(n => n.root === tree)
  t.ok(aixNode, 'incomplete optional dep node exists in tree')
  t.equal(aixNode.inert, true, 'incomplete optional dep is marked inert')
  t.equal(aixNode.errors[0].code, 'EINCOMPLETEMANIFEST',
    'node has EINCOMPLETEMANIFEST error')
})

t.test('unresolvable dep that is also a peer target reports the load failure, not ERESOLVE', async t => {
  const registry = createRegistry(t, false)

  const reactManifest = registry.manifest({ name: 'react', versions: ['18.2.0'] })
  await registry.package({ manifest: reactManifest, times: 3 })

  const reactDomManifest = registry.manifest({
    name: 'react-dom',
    packuments: [{ version: '18.2.0', peerDependencies: { react: '^18.2.0' } }],
  })
  await registry.package({ manifest: reactDomManifest })

  const path = t.testdir({
    'package.json': JSON.stringify({
      dependencies: { react: '^99.0.0', 'react-dom': '18.2.0' },
    }),
  })

  await t.rejects(buildIdeal(path), { code: 'ETARGET' })
})

t.test('unresolvable dep already placed in a peer set reports the load failure, not ERESOLVE', async t => {
  const registry = createRegistry(t, false)

  const aManifest = registry.manifest({
    name: 'a',
    packuments: [{ version: '1.0.0', peerDependencies: { b: '^1.0.0', x: '^1.0.0' } }],
  })
  await registry.package({ manifest: aManifest })

  const bManifest = registry.manifest({
    name: 'b',
    packuments: [{ version: '1.0.0', peerDependencies: { x: '^1.0.0' } }],
  })
  await registry.package({ manifest: bManifest })

  const xManifest = registry.manifest({ name: 'x' })
  await registry.package({ manifest: xManifest, times: 3 })

  const path = t.testdir({
    'package.json': JSON.stringify({
      dependencies: { a: '1.0.0', x: '^99.0.0' },
    }),
  })

  await t.rejects(buildIdeal(path), { code: 'ETARGET' })
})

t.test('unresolvable optional dep drops its optional peer dependent instead of ERESOLVE', async t => {
  const registry = createRegistry(t, false)

  const reactManifest = registry.manifest({ name: 'react', versions: ['18.2.0'] })
  await registry.package({ manifest: reactManifest, times: 3 })

  const reactDomManifest = registry.manifest({
    name: 'react-dom',
    packuments: [{ version: '18.2.0', peerDependencies: { react: '^18.2.0' } }],
  })
  await registry.package({ manifest: reactDomManifest })

  const path = t.testdir({
    'package.json': JSON.stringify({
      optionalDependencies: { react: '^99.0.0', 'react-dom': '18.2.0' },
    }),
  })

  const tree = await buildIdeal(path)
  t.ok(tree.children.get('react').inert, 'failed react is inert')
  t.ok(tree.children.get('react-dom').inert, 'react-dom is inert with its missing peer')
})
