const { log } = require('proc-log')
const { resolve } = require('node:path')
const t = require('tap')
const fs = require('node:fs/promises')
const { resetSeen: resetSeenLinks } = require('bin-links')
const { setup, createPkg, merge } = require('./fixtures/setup.js')

t.test('bin in local pkg', async t => {
  const { pkg, fixtures } = createPkg({
    version: '1.0.0',
    name: '@npmcli/local-pkg-bin-test',
    bin: {
      b: 'does-not-exist.js',
      a: 'local-bin-test.js',
      'a-nested': 'bin-dir/nested-bin-test.js',
      'conflicting-bin': 'conflicting-bin-test.js',
    },
    files: {
      'local-bin-test.js': { key: 'local-bin', value: 'LOCAL PKG' },
      'conflicting-bin-test.js': { key: 'conflicting-bin', value: 'LOCAL PKG' },
      'bin-dir': {
        'nested-bin-test.js': { key: 'nested-bin', value: 'LOCAL PKG' },
      },
    },
  })

  const existingPkg = createPkg({
    name: 'pkg-with-conflicting-bin',
    localVersion: '1.0.0',
    bin: {
      'conflicting-bin': 'index.js',
    },
    files: {
      'index.js': { key: 'existing-bin', value: 'NODE_MODULES PKG' },
    },
  })

  const { exec: _exec, chmod, readOutput, binLinks, path } = setup(t, {
    pkg,
    testdir: merge(
      existingPkg.fixtures,
      fixtures.packages[`@npmcli-local-pkg-bin-test-1.0.0`],
      {
        node_modules: {
          '@npmcli': {
            'some-other-pkg-with-same-scope': {},
          },
        },
      }
    ),
  })

  const localBin = resolve(path, 'node_modules', '.bin')

  await chmod('local-bin-test.js')
  await chmod('conflicting-bin-test.js')
  await chmod('bin-dir/nested-bin-test.js')
  await chmod('node_modules/pkg-with-conflicting-bin/index.js')

  // Note that we have to resetSeenLinks after each exec since otherwise
  // our nonexistent file will fail when it gets attempted to get chmod'ed
  // in a real world situation these would happen during different
  // processes where these is no shared cache
  const exec = async (...args) => {
    await _exec(...args)
    resetSeenLinks()
  }

  await exec({ localBin, args: ['a', 'argument-a'] })
  t.match(await readOutput('local-bin'), {
    value: 'LOCAL PKG',
    args: ['argument-a'],
  })
  t.strictSame(await fs.readdir(resolve(path, 'node_modules', '.bin')), [])

  await exec({ localBin, args: ['a-nested', 'argument-a-nested'] })
  t.strictSame(await fs.readdir(resolve(path, 'node_modules', '.bin')), [])
  t.match(await readOutput('nested-bin'), {
    value: 'LOCAL PKG',
    args: ['argument-a-nested'],
  })

  // now link a bin which will conflict with the one we try to run next
  await binLinks(existingPkg.pkg)

  t.match(await fs.readdir(resolve(path, 'node_modules', '.bin')), ['conflicting-bin'])
  await exec({ pkgPath: path, localBin, args: ['conflicting-bin'] })
  // local bin was called for conflicting-bin
  t.match(await readOutput('conflicting-bin'), {
    value: 'LOCAL PKG',
  })

  await t.rejects(() => exec({ localBin, args: ['b'] }), /command failed/)
})

t.test('locally available pkg - by scoped name only', async t => {
  const { pkg, fixtures } = createPkg({
    name: '@npmcli/npx-local-test',
    localVersion: '2.0.0',
  })

  const { exec, chmod, binLinks, readOutput } = setup(t, {
    pkg,
    testdir: fixtures,
  })

  await chmod()
  await binLinks()
  await exec({ args: ['@npmcli/npx-local-test', 'arg'] })

  t.match(await readOutput(), {
    value: 'local-2.0.0',
    args: ['arg'],
  })
})

t.test('locally available pkg - by name', async t => {
  const { pkg, fixtures } = createPkg({
    name: '@npmcli/create-index',
    localVersion: '2.0.0',
  })

  const { chmod, binLinks, exec, readOutput } = setup(t, {
    pkg,
    testdir: fixtures,
  })

  await chmod()
  await binLinks()
  await exec({
    packages: ['@npmcli/create-index'],
    call: 'create-index arg',
  })

  t.match(await readOutput(), {
    value: 'local-2.0.0',
    args: ['arg'],
  })
})

t.test('locally available pkg - by version', async t => {
  const { pkg, fixtures } = createPkg({
    name: '@npmcli/create-index',
    localVersion: '1.0.0',
  })
  const { chmod, binLinks, exec, readOutput } = setup(t, {
    pkg,
    testdir: fixtures,
  })

  await chmod()
  await binLinks()
  await exec({ args: ['@npmcli/create-index@1.0.0'] })

  t.match(await readOutput(), {
    value: 'local-1.0.0',
    args: [],
  })
})

t.test('locally available pkg - by range', async t => {
  const { pkg, fixtures } = createPkg({
    name: '@npmcli/create-index',
    localVersion: '2.0.0',
  })
  const { chmod, binLinks, exec, readOutput } = setup(t, {
    pkg,
    testdir: fixtures,
  })

  await chmod()
  await binLinks()
  await exec({
    packages: ['@npmcli/create-index@^2.0.0'],
    call: 'create-index resfile',
  })

  t.match(await readOutput(), {
    value: 'local-2.0.0',
    args: ['resfile'],
  })
})

t.test('locally available pkg - by latest tag', async t => {
  const { pkg, fixtures, package } = createPkg({
    name: '@npmcli/create-index',
    localVersion: '1.0.0',
  })
  const { chmod, binLinks, exec, readOutput, registry, path } = setup(t, {
    pkg,
    testdir: merge(fixtures, {
      node_modules: {
        '.package-lock.json': {
          name: 'lock',
          lockfileVersion: 3,
          requires: true,
          packages: {
            [`node_modules/${pkg.name}`]: {
              ...pkg,
              resolved: `{REGISTRY}/${pkg.name}/-/create-index-${pkg.version}.tgz`,
            },
          },
        },
      },
    }),
  })

  // latest forces the manifest to be fetched
  await package({ registry, path, times: 1, tarballs: [] })

  await chmod()
  await binLinks()
  await exec({
    packages: ['@npmcli/create-index@latest'],
    call: 'create-index resfile',
  })

  t.match(await readOutput(), {
    value: 'local-1.0.0',
    args: ['resfile'],
  })
})

t.test('multiple local pkgs', async t => {
  const pkgFoo = createPkg({
    name: '@npmcli/create-foo',
    localVersion: '2.0.0',
  })

  const pkgBar = createPkg({
    name: '@npmcli/create-bar',
    localVersion: '1.0.0',
  })

  const { readOutput, chmod, exec, binLinks } = setup(t, {
    pkg: [pkgFoo.pkg, pkgBar.pkg],
    testdir: merge(pkgFoo.fixtures, pkgBar.fixtures),
  })

  await chmod()
  await binLinks()

  await exec({
    packages: ['@npmcli/create-foo', '@npmcli/create-bar'],
    call: 'create-foo resfile && create-bar bar',
  })

  t.match(await readOutput('@npmcli-create-foo'), {
    value: 'local-2.0.0',
    args: ['resfile'],
  })
  t.match(await readOutput('@npmcli-create-bar'), {
    value: 'local-1.0.0',
    args: ['bar'],
  })
})

t.test('no npxCache', async t => {
  const { chmod, exec, path } = setup(t, {
    testdir: {
      npxCache: null,
      a: {
        'package.json': {
          name: 'a',
          bin: {
            a: './index.js',
          },
        },
        'index.js': { key: 'a', value: 'LOCAL PKG' },
      },
    },
  })

  await chmod('a/index.js')

  await t.rejects(() => exec({
    args: [`file:${resolve(path, 'a')}`, 'resfile'],
  }), /Must provide a valid npxCache path/)
})

t.test('local file system path - skips reify on subsequent runs', async t => {
  let reifyCount = 0
  const Arborist = require('@npmcli/arborist')
  const { exec, chmod, readOutput, rmOutput, path } = setup(t, {
    mocks: {
      'ci-info': { isCI: true },
      '@npmcli/arborist': class extends Arborist {
        async reify (...args) {
          reifyCount++
          return super.reify(...args)
        }
      },
    },
    testdir: {
      a: {
        'package.json': {
          name: 'a',
          bin: {
            a: './index.js',
          },
        },
        'index.js': { key: 'a', value: 'LOCAL PKG' },
      },
    },
  })

  await chmod('a/index.js')

  // First run should reify (cold cache)
  await exec({
    args: [`file:${resolve(path, 'a')}`, 'resfile'],
  })

  t.match(await readOutput('a'), {
    value: 'LOCAL PKG',
    args: ['resfile'],
  })
  t.equal(reifyCount, 1, 'first run should reify')

  await rmOutput('a')

  // Second run should skip reify (cached)
  await exec({
    args: [`file:${resolve(path, 'a')}`, 'resfile'],
  })

  t.match(await readOutput('a'), {
    value: 'LOCAL PKG',
    args: ['resfile'],
  })
  t.equal(reifyCount, 1, 'second run should not reify')
})

t.test('local file system path', async t => {
  const { exec, chmod, readOutput, path } = setup(t, {
    mocks: {
      'ci-info': { isCI: true },
      'proc-log': {
        log: {
          ...log,
          warn () {
            t.fail('should not warn about local file package install')
          },
        },
      },
    },
    testdir: {
      a: {
        'package.json': {
          name: 'a',
          bin: {
            a: './index.js',
          },
        },
        'index.js': { key: 'a', value: 'LOCAL PKG' },
      },
    },
  })

  await chmod('a/index.js')

  await exec({
    args: [`file:${resolve(path, 'a')}`, 'resfile'],

  })

  t.match(await readOutput('a'), {
    value: 'LOCAL PKG',
    args: ['resfile'],
  })
})

t.test('global space pkg', async t => {
  const { pkg, fixtures } = createPkg({
    name: 'a',
    localVersion: '1.0.0',
  })

  const { exec, chmod, readOutput, binLinks } = setup(t, {
    pkg,
    global: true,
    testdir: fixtures,
  })

  await chmod()
  await binLinks()

  await exec({
    args: ['a', 'resfile'],
  })

  t.match(await readOutput(), {
    value: 'local-1.0.0',
    args: [],
    created: 'global/node_modules/a/bin-file.js',
  })
})

t.test('global scoped pkg', async t => {
  const { pkg, fixtures, package } = createPkg({
    localVersion: '1.0.0',
    name: '@npmcli/create-test',
  })

  const { chmod, exec, readOutput, binLinks, registry, path } = setup(t, {
    pkg,
    global: true,
    testdir: fixtures,
  })

  await chmod()
  await binLinks()

  await package({ registry, path, times: 1, tarballs: [] })

  await exec({
    args: ['@npmcli/create-test', 'resfile'],
  })

  t.match(await readOutput(), {
    value: 'local-1.0.0',
    args: ['resfile'],
    created: 'global/node_modules/@npmcli/create-test/bin-file.js',
  })
})

// Regression: local bin lookup must not be gated by allow-directory,
// even when the policy is `none` or `root`.
for (const allowDirectory of ['none', 'root']) {
  t.test(`local bin still resolves with allow-directory=${allowDirectory}`, async t => {
    const { pkg, fixtures } = createPkg({
      version: '1.0.0',
      name: '@npmcli/local-pkg-allow-directory-test',
      bin: {
        a: 'local-bin-test.js',
      },
      files: {
        'local-bin-test.js': { key: 'local-bin', value: 'LOCAL PKG' },
      },
    })

    const { exec, chmod, readOutput, path } = setup(t, {
      pkg,
      testdir: merge(
        fixtures.packages[`@npmcli-local-pkg-allow-directory-test-1.0.0`],
        {
          node_modules: {
            '@npmcli': {
              'some-other-pkg-with-same-scope': {},
            },
          },
        }
      ),
    })

    const localBin = resolve(path, 'node_modules', '.bin')

    await chmod('local-bin-test.js')

    await exec({
      localBin,
      args: ['a', 'argument-a'],
      allowDirectory,
    })

    t.match(await readOutput('local-bin'), {
      value: 'LOCAL PKG',
      args: ['argument-a'],
    })
  })
}

t.test('npm exec sequential workspace runs with same-named local bins', async t => {
  t.plan(2)
  const { path, readOutput, rmOutput, registry } = setup(t, {
    testdir: {
      packages: {
        a: {
          'package.json': {
            name: 'workspace-a',
            version: '1.0.0',
            bin: { 'shared-bin': 'cli.js' },
          },
          'cli.js': { key: 'shared-bin', value: 'A' },
        },
        b: {
          'package.json': {
            name: 'workspace-b',
            version: '1.0.0',
            bin: { 'shared-bin': 'cli.js' },
          },
          'cli.js': { key: 'shared-bin', value: 'B' },
        },
      },
    },
  })

  // We mock the module exactly once. This simulates two sequential calls
  // hitting the same module instance, allowing us to prove that state
  // (like binPaths) is correctly cleared between runs and NOT preserved.
  const libnpmexec = t.mock('../lib/index.js')

  const baseOpts = {
    path,
    runPath: path,
    npxCache: resolve(path, 'npxCache'),
    registry: registry.origin + '/',
    localBin: resolve(path, 'node_modules', '.bin'),
    call: '',
    scriptShell: 'sh',
    yes: true, // skip interactive prompt for npxCache install
  }

  // Workspace A
  await libnpmexec({
    ...baseOpts,
    pkgPath: resolve(path, 'packages/a'),
    args: ['shared-bin'],
  })

  const outputA = await readOutput('shared-bin')
  t.equal(outputA.value, 'A', 'should run workspace A bin')
  await rmOutput('shared-bin')

  // Workspace B
  await libnpmexec({
    ...baseOpts,
    pkgPath: resolve(path, 'packages/b'),
    args: ['shared-bin'],
  })

  const outputB = await readOutput('shared-bin')
  t.equal(outputB.value, 'B', 'should run workspace B bin, not cached workspace A bin')
})

const Arborist = require('@npmcli/arborist')

for (const allowDirectory of ['none', 'root']) {
  t.test(`local bin with allow-directory=${allowDirectory} scopes npxArb to root`, async t => {
    const { pkg, fixtures } = createPkg({
      version: '1.0.0',
      name: '@npmcli/local-pkg-scope-root-test',
      bin: {
        a: 'local-bin-test.js',
      },
      files: {
        'local-bin-test.js': { key: 'local-bin', value: 'LOCAL PKG' },
      },
    })

    const ctorOpts = []
    const reifyOpts = []
    class TrackingArborist extends Arborist {
      constructor (opts) {
        super(opts)
        ctorOpts.push(opts)
      }

      reify (opts) {
        reifyOpts.push(opts)
        return super.reify(opts)
      }
    }

    const { exec, chmod, readOutput, path } = setup(t, {
      pkg,
      testdir: fixtures.packages['@npmcli-local-pkg-scope-root-test-1.0.0'],
      mocks: {
        '@npmcli/arborist': TrackingArborist,
      },
    })

    const localBin = resolve(path, 'node_modules', '.bin')
    await chmod('local-bin-test.js')

    await exec({
      localBin,
      args: ['a'],
      allowDirectory,
    })

    t.match(await readOutput('local-bin'), {
      value: 'LOCAL PKG',
      args: [],
    })

    const localArbOpts = ctorOpts.find(o => o.path === path)
    const npxArbOpts = ctorOpts.find(o => o.path !== path)
    t.equal(localArbOpts.allowDirectory, allowDirectory, 'localArb keeps original allowDirectory')
    t.equal(localArbOpts.ignoreExtension, true, 'localArb disables .npm-extension')
    t.equal(npxArbOpts.allowDirectory, 'root', 'npxArb scopes allowDirectory to root (never all)')
    t.equal(npxArbOpts.ignoreExtension, true, 'npxArb disables .npm-extension')
    t.equal(reifyOpts.length, 1, 'npxArb.reify was called once')
    t.equal(reifyOpts[0].allowDirectory, 'root', 'npxArb.reify scopes allowDirectory to root')
    t.equal(reifyOpts[0].ignoreExtension, true, 'npxArb.reify disables .npm-extension')
  })
}

t.test('local bin self-execution does not mutate allowDirectory for runScript', async t => {
  const { pkg, fixtures } = createPkg({
    version: '1.0.0',
    name: '@npmcli/local-pkg-no-mutate-test',
    bin: {
      a: 'local-bin-test.js',
    },
    files: {
      'local-bin-test.js': { key: 'local-bin', value: 'LOCAL PKG' },
    },
  })

  let seenAllowDirectory
  const { exec, chmod, path } = setup(t, {
    pkg,
    testdir: fixtures.packages['@npmcli-local-pkg-no-mutate-test-1.0.0'],
    mocks: {
      '../../lib/run-script': async ({ flatOptions }) => {
        seenAllowDirectory = flatOptions.allowDirectory
      },
    },
  })

  const localBin = resolve(path, 'node_modules', '.bin')
  await chmod('local-bin-test.js')

  await exec({
    localBin,
    args: ['a'],
    allowDirectory: 'none',
  })

  t.equal(seenAllowDirectory, 'none', 'runScript receives original allowDirectory policy')
})

t.test('does not load local .npm-extension when inspecting local tree', async t => {
  const { pkg, fixtures } = createPkg({
    name: '@npmcli/npx-ext-local-test',
    localVersion: '1.0.0',
  })

  const { exec, chmod, binLinks, readOutput } = setup(t, {
    pkg,
    testdir: merge(fixtures, {
      '.npm-extension.cjs': "throw new Error('local extension should not be loaded')\n",
    }),
  })

  await chmod()
  await binLinks()
  await exec({ args: ['@npmcli/npx-ext-local-test', 'arg'] })

  t.match(await readOutput(), {
    value: 'local-1.0.0',
    args: ['arg'],
  })
})

t.test('ignores extensionFile when inspecting global tree', async t => {
  const { pkg, fixtures, package: mockPkg } = createPkg({
    localVersion: '1.0.0',
    name: '@npmcli/global-ext-test',
  })

  const { chmod, exec, readOutput, binLinks, registry, path } = setup(t, {
    pkg,
    global: true,
    testdir: merge(fixtures, {
      global: {
        '.npm-extension.cjs': "throw new Error('global extension should not be loaded')\n",
      },
    }),
  })

  await chmod()
  await binLinks()
  await mockPkg({ registry, path, times: 1, tarballs: [] })

  await exec({
    args: ['@npmcli/global-ext-test', 'resfile'],
    extensionFile: './missing-ext.cjs',
  })

  t.match(await readOutput(), {
    value: 'local-1.0.0',
    args: ['resfile'],
    created: 'global/node_modules/@npmcli/global-ext-test/bin-file.js',
  })
})

t.test('ignores extensionFile when installing into npx cache', async t => {
  const { pkg, fixtures, package: mockPkg } = createPkg({
    version: '1.0.0',
    name: '@npmcli/npx-ext-install-test',
  })

  const { exec, readOutput, registry, path } = setup(t, {
    pkg,
    testdir: fixtures,
  })

  await mockPkg({ registry, path })

  await exec({
    args: ['@npmcli/npx-ext-install-test', 'resfile'],
    extensionFile: './missing-ext.cjs',
  })

  t.match(await readOutput(), {
    value: 'packages-1.0.0',
    args: ['resfile'],
  })
})
