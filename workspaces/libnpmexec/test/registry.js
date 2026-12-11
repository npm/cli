const { resolve } = require('node:path')
const t = require('tap')
const { setup, createPkg, merge } = require('./fixtures/setup.js')
const crypto = require('node:crypto')
const { existsSync } = require('node:fs')
const PackageJson = require('@npmcli/package-json')
const pacote = require('pacote')

t.test('strict exec rejects a node-gyp script discovered after extraction', async t => {
  const lifecycleRuns = []
  let commandRan = false
  const Arborist = t.mock('../../arborist/lib/arborist/index.js', {
    '@npmcli/run-script': async opts => {
      lifecycleRuns.push(opts.event)
      return { code: 0, signal: null }
    },
  })
  const { fixtures, package: mockPackage } = createPkg({
    name: 'native-exec',
    versions: ['1.0.0'],
    files: {
      'binding.gyp': '{}',
      'bin-file.js': { key: 'native-exec', value: 'command' },
    },
  })
  const { exec, path, registry } = setup(t, {
    testdir: fixtures,
    mocks: {
      '@npmcli/arborist': Arborist,
      '../../lib/run-script': async () => {
        commandRan = true
      },
    },
  })
  await mockPackage({ registry, path })

  await t.rejects(exec({ args: ['native-exec'], strictAllowScripts: true }), {
    code: 'ESTRICTALLOWSCRIPTS',
    message: /native-exec@1\.0\.0 \(install: node-gyp rebuild\)/,
  })
  t.strictSame(lifecycleRuns, [], 'no dependency script ran')
  t.notOk(commandRan, 'the requested command did not run')
})

t.test('run from registry - no local packages', async t => {
  const { fixtures, package } = createPkg({ versions: ['2.0.0'] })

  const { exec, path, registry, readOutput } = setup(t, {
    testdir: merge(fixtures, {
      global: {},
    }),
  })

  await package({ registry, path })

  await exec({
    args: ['@npmcli/create-index'],
    globalPath: resolve(path, 'global'),
  })

  t.match(await readOutput('@npmcli-create-index'), {
    value: 'packages-2.0.0',
  })
})

t.test('run from registry - local version mismatch', async t => {
  const { fixtures, package } = createPkg({
    localVersion: '2.0.0',
    versions: ['2.0.0', '1.0.0'],
  })

  const { exec, path, registry, readOutput } = setup(t, {
    testdir: {
      ...fixtures,
    },
  })

  await package({ registry, path, tarballs: ['1.0.0'] })

  await exec({ args: ['@npmcli/create-index@1.0.0'] })

  t.match(await readOutput('@npmcli-create-index'), {
    value: 'packages-1.0.0',
  })
})

t.test('run from registry - local range mismatch', async t => {
  const { fixtures, package } = createPkg({
    localVersion: '2.0.0',
    versions: ['2.0.0', '1.0.0'],
  })

  const { exec, path, registry, readOutput } = setup(t, {
    testdir: {
      ...fixtures,
    },
  })

  await package({ registry, path, tarballs: ['1.0.0'] })

  await exec({
    args: ['@npmcli/create-index@^1.0.0'],
  })

  t.match(await readOutput('@npmcli-create-index'), {
    value: 'packages-1.0.0',
  })
})

t.test('run from registry - local tag mismatch', async t => {
  const { fixtures, package } = createPkg({
    localVersion: '2.0.0',
    versions: ['2.0.0'],
  })

  const { exec, path, registry, readOutput } = setup(t, {
    testdir: {
      ...fixtures,
    },
  })

  await package({ registry, path })

  await exec({
    args: ['@npmcli/create-index@latest'],
  })

  t.match(await readOutput('@npmcli-create-index'), {
    value: 'packages-2.0.0',
  })
})

t.test('avoid install when exec from registry an available pkg', async t => {
  const { fixtures, package } = createPkg({
    versions: ['2.0.0'],
  })

  const { exec, path, registry, readOutput, rmOutput } = setup(t, {
    testdir: {
      ...fixtures,
    },
  })

  await package({ registry, path })

  // no file
  t.rejects(() => readOutput('@npmcli-create-index'), { code: 'ENOENT' })

  // file is created
  await exec({ args: ['@npmcli/create-index'] })
  t.match(await readOutput('@npmcli-create-index'), {
    value: 'packages-2.0.0',
  })

  // remove file
  await rmOutput('@npmcli-create-index')
  t.rejects(() => readOutput('@npmcli-create-index'), { code: 'ENOENT' })

  // create file again but mock manifest only once
  await package({ registry, path, tarballs: [], times: 1 })
  await exec({ args: ['@npmcli/create-index'] })
  t.match(await readOutput('@npmcli-create-index'), {
    value: 'packages-2.0.0',
  })
})

t.test('reuse cached metadata for an exact version', async t => {
  const { fixtures, package: mockPackage } = createPkg({ versions: ['1.0.0'] })
  const { exec, path, registry, readOutput, rmOutput } = setup(t, { testdir: fixtures })

  await mockPackage({ registry, path })
  await exec({ args: ['@npmcli/create-index@1.0.0'] })
  await rmOutput('@npmcli-create-index')

  // A new exec call must use the cached packument and installed package,
  // without another registry request.
  await exec({ args: ['@npmcli/create-index@1.0.0'] })
  t.match(await readOutput('@npmcli-create-index'), { value: 'packages-1.0.0' })

  await rmOutput('@npmcli-create-index')
  await exec({ args: ['@npmcli/create-index@1.0.0'], preferOffline: true })
  t.match(await readOutput('@npmcli-create-index'), { value: 'packages-1.0.0' })
})

t.test('prefer-online revalidates an exact version', async t => {
  const { fixtures, package: mockPackage } = createPkg({ versions: ['1.0.0'] })
  const { exec, path, registry, readOutput, rmOutput } = setup(t, { testdir: fixtures })

  await mockPackage({ registry, path })
  await exec({ args: ['@npmcli/create-index@1.0.0'] })
  await rmOutput('@npmcli-create-index')

  await mockPackage({ registry, path, tarballs: [], times: 1 })
  await exec({ args: ['@npmcli/create-index@1.0.0'], preferOnline: true })
  t.match(await readOutput('@npmcli-create-index'), { value: 'packages-1.0.0' })
})

t.test('refresh cached metadata that lacks the exact version', async t => {
  const { fixtures, pkgs, package: mockPackage } = createPkg({ versions: ['1.0.0', '2.0.0'] })
  const { exec, path, registry, readOutput, rmOutput } = setup(t, { testdir: fixtures })

  await mockPackage({
    registry,
    path,
    manifest: registry.manifest({ name: '@npmcli/create-index', packuments: [pkgs['1.0.0']] }),
    tarballs: ['1.0.0'],
  })
  await exec({ args: ['@npmcli/create-index@1.0.0'] })
  await rmOutput('@npmcli-create-index')

  await mockPackage({ registry, path, tarballs: ['2.0.0'] })
  await exec({ args: ['@npmcli/create-index@2.0.0'] })
  t.match(await readOutput('@npmcli-create-index'), { value: 'packages-2.0.0' })
})

t.test('offline does not refresh cached metadata that lacks the exact version', async t => {
  const { fixtures, package: mockPackage } = createPkg({ versions: ['1.0.0'] })
  const { exec, path, registry } = setup(t, { testdir: fixtures })

  await mockPackage({ registry, path })
  await exec({ args: ['@npmcli/create-index@1.0.0'] })
  await t.rejects(exec({ args: ['@npmcli/create-index@2.0.0'], offline: true }), {
    code: 'ETARGET',
  })
})

for (const preferOnline of [false, true]) {
  t.test(`registry errors are preserved, preferOnline=${preferOnline}`, async t => {
    const { exec, registry } = setup(t)
    registry.nock.get('/@npmcli%2fcreate-index').reply(500, { error: 'unavailable' })

    await t.rejects(exec({
      args: ['@npmcli/create-index@1.0.0'],
      preferOnline,
      fetchRetries: 0,
    }), { code: 'E500' })
  })
}

t.test('a missing exact version makes only one online lookup', async t => {
  const { fixtures, package: mockPackage } = createPkg({ versions: ['1.0.0'] })
  const { exec, path, registry } = setup(t, { testdir: fixtures })

  await mockPackage({ registry, path, times: 1, tarballs: [] })
  await t.rejects(exec({ args: ['@npmcli/create-index@2.0.0'] }), { code: 'ETARGET' })
})

t.test('a cached policy refusal is preserved without an online retry', async t => {
  const { exec, path, registry } = setup(t)
  const manifest = registry.manifest({ name: '@npmcli/create-index', versions: ['1.0.0'] })
  manifest.policyRestrictions = { versions: { '1.0.0': true }, message: 'not allowed' }
  registry.nock.get('/@npmcli%2fcreate-index').reply(200, manifest)
  await pacote.packument('@npmcli/create-index', {
    cache: resolve(path, 'cache'),
    registry: registry.origin,
  })

  await t.rejects(exec({ args: ['@npmcli/create-index@1.0.0'] }), {
    code: 'E403',
    message: /not allowed/,
  })
})

const binNames = [
  'two words',
  'bin&echo cli170-injected',
  'bin^name',
  'bin(name)',
  "bin'name",
  'bin;name',
  'bin=name',
  'if',
]
const posixBinNames = [
  'bin!name',
  'bin$(echo injected>cli170-marker)',
  'bin`echo injected>cli170-marker`',
  "bin';echo injected>cli170-marker;#",
]

for (const binName of [...binNames, ...posixBinNames]) {
  t.test(`executes normalized bin name literally: ${binName}`, {
    skip: process.platform === 'win32' && posixBinNames.includes(binName),
  }, async t => {
    const { pkg, fixtures, package: mockPackage } = createPkg({
      versions: ['1.0.0'],
      bin: { [binName]: 'bin-file.js' },
    })
    const normalized = await new PackageJson().fromContent(pkg).normalize()
    t.same(Object.keys(normalized.content.bin), [binName], 'payload survives normalization')

    const { exec, path, registry, readOutput } = setup(t, { testdir: fixtures })
    await mockPackage({ registry, path })
    const args = ['an argument', 'literal&argument', 'literal^argument', '"quoted"']
    await exec({ args: ['@npmcli/create-index', ...args] })
    t.match(await readOutput('@npmcli-create-index'), { value: 'packages-1.0.0', args })
    t.notOk(existsSync(resolve(path, 'cli170-marker')), 'no injected command ran')
  })
}

for (const binName of [
  'renamed-bin',
  'create-index&echo injected>cli170-marker',
  'create-index$(echo injected>cli170-marker)',
  'create-index%CLI170_COMMAND%',
]) {
  t.test(`cache hit ignores registry bin metadata: ${binName}`, async t => {
    const { pkg, fixtures, package: mockPackage } = createPkg({ versions: ['1.0.0'] })
    const { exec, path, registry, readOutput, rmOutput } = setup(t, { testdir: fixtures })
    await mockPackage({ registry, path })
    await exec({ args: ['@npmcli/create-index'] })
    await rmOutput('@npmcli-create-index')

    const altered = await new PackageJson().fromContent({
      ...pkg,
      bin: { [binName]: 'bin-file.js' },
    }).normalize()
    t.same(Object.keys(altered.content.bin), [binName], 'payload survives normalization')
    await mockPackage({
      registry,
      path,
      tarballs: [],
      times: 1,
      manifest: registry.manifest({
        name: pkg.name,
        packuments: [altered.content],
      }),
    })

    await exec({ args: ['@npmcli/create-index', 'cached argument'] })
    t.match(await readOutput('@npmcli-create-index'), {
      value: 'packages-1.0.0',
      args: ['cached argument'],
    })
    t.notOk(existsSync(resolve(path, 'cli170-marker')), 'no injected command ran')
  })
}

t.test('run multiple from registry', async t => {
  const indexPkg = createPkg({
    versions: ['2.0.0'],
    name: '@npmcli/create-index',
  })
  const testPkg = createPkg({
    versions: ['2.0.0'],
    name: '@npmcli/create-test',
  })

  const { exec, path, registry, readOutput } = setup(t, {
    testdir: {
      ...merge(indexPkg.fixtures, testPkg.fixtures),
    },
  })

  await indexPkg.package({ registry, path })
  await testPkg.package({ registry, path })

  t.rejects(
    () => readOutput(resolve('@npmcli-create-index')),
    { code: 'ENOENT' }
  )
  t.rejects(
    () => readOutput(resolve('@npmcli-create-test')),
    { code: 'ENOENT' }
  )

  await exec({
    packages: ['@npmcli/create-test', '@npmcli/create-index'],
    call: 'create-test && create-index',
  })

  t.match(await readOutput('@npmcli-create-index'), {
    value: 'packages-2.0.0',
  })
  t.match(await readOutput('@npmcli-create-test'), {
    value: 'packages-2.0.0',
  })
})
t.test('packages with different versions in the global tree', async t => {
  const pkgA1 = createPkg({
    localVersion: '1.0.0',
    versions: ['1.0.0', '2.0.0'],
    name: '@npmcli/A',
  })

  const pkgA2 = createPkg({
    localVersion: '2.0.0',
    name: '@npmcli/A',
    versions: ['1.0.0', '2.0.0'],
  })

  const pkgB = createPkg({
    localVersion: '1.0.0',
    name: '@npmcli/B',
  })

  const pkgBfix = merge(pkgB.fixtures, {
    node_modules: {
      '@npmcli': { B: {
        node_modules: {
          '@npmcli': {
            A: pkgA2.fixtures.packages['@npmcli-A-2.0.0'],
          } },
        'package.json': { dependencies: { '@npmcli/A': '2.0.0' } },
      },
      },
    } })

  const { chmod, exec, readOutput, binLinks, registry, path } = setup(t, {
    pkg: [pkgA2.pkg, pkgA1.pkg, pkgB.pkg],
    global: true,
    testdir: merge(pkgA1.fixtures, pkgBfix),
  })

  await chmod()
  await binLinks()

  await pkgA2.package({ registry, path, times: 2, tarballs: ['2.0.0'] })

  await exec({
    args: ['@npmcli/A@2.0.0'],
  })

  t.match(await readOutput('@npmcli-A'), {
    value: 'packages-2.0.0',
    args: [],
    created: 'packages/@npmcli-A-2.0.0/bin-file.js',
  })

  await exec({
    args: ['@npmcli/A@1.0.0'],
  })

  t.match(await readOutput('@npmcli-A'), {
    value: 'local-1.0.0',
    args: [],
    created: 'global/node_modules/@npmcli/A/bin-file.js',
  })
})

t.test('run from registry - non existent global path', async t => {
  const { fixtures, package } = createPkg({ versions: ['2.0.0'] })

  const { exec, path, registry, readOutput } = setup(t, {
    testdir: fixtures,
  })

  await package({ registry, path })

  await exec({
    args: ['@npmcli/create-index'],
    globalPath: resolve(path, 'non-existent'),
  })

  t.match(await readOutput('@npmcli-create-index'), {
    value: 'packages-2.0.0',
  })
})

t.test('npx tree triggers manifest fetch when local version does satisfy range using real npx cache inventory', async t => {
  // The local installation is version 1.0.0, which does NOT satisfy the spec ^2.0.0.
  const pkgData = createPkg({
    localVersion: '1.0.0',
    versions: ['1.0.0', '2.0.0', '2.0.1'],
    name: '@npmcli/create-index',
  })
  const { fixtures, package: pkg } = pkgData

  const hash = crypto.createHash('sha512')
    .update('@npmcli/create-index@^2.0.0')
    .digest('hex')
    .slice(0, 16)

  const npxCacheFixture = {
    [hash]: {
      'package.json': {
        name: '@npmcli/create-index',
        version: '2.0.0',
      },
    },
  }

  const { exec: execFn, path, registry, readOutput, binLinks } = setup(t, {
    pkg: [pkg],
    testdir: {
      ...fixtures,
      npxCache: npxCacheFixture,
    },
  })

  // Set up the registry package so that a manifest fetch returns version 2.0.1.
  await pkg({
    registry,
    path,
    tarballs: ['2.0.1'],
  })
  await binLinks()

  // Execute in NPX mode with the spec ^2.0.0.
  // The local tree (version 1.0.0) does not satisfy ^2.0.0, so the system will find the cached package (version 2.0.0) in npxCache and then update from the registry to 2.0.1.
  await execFn({
    args: ['create-index'],
    packages: ['@npmcli/create-index@^2.0.0'],
  })

  t.match(await readOutput('@npmcli-create-index'), {
    value: 'packages-2.0.1',
  })
})

t.test('override save to true when installing to npx cache', async t => {
  const { fixtures, package } = createPkg({ versions: ['2.0.0'] })

  const hash = crypto.createHash('sha512')
    .update('@npmcli/create-index')
    .digest('hex')
    .slice(0, 16)

  const { exec, path, registry, readOutput } = setup(t, {
    testdir: merge(fixtures, {
      global: {},
    }),
  })

  await package({ registry, path })

  await exec({
    args: ['@npmcli/create-index'],
    globalPath: resolve(path, 'global'),
    save: false,
  })

  const packageJsonPath = resolve(path, 'npxCache', hash, 'package.json')
  t.ok(existsSync(packageJsonPath), 'package.json should exist at npmCache')

  t.match(await readOutput('@npmcli-create-index'), {
    value: 'packages-2.0.0',
  })
})

t.test('install to npx cache when dryRun or packageLockOnly is set', async t => {
  for (const flag of ['dryRun', 'packageLockOnly']) {
    t.test(flag, async t => {
      const { fixtures, package } = createPkg({ versions: ['2.0.0'] })

      const { exec, path, registry, readOutput } = setup(t, {
        testdir: merge(fixtures, {
          global: {},
        }),
      })

      await package({ registry, path })

      await exec({
        args: ['@npmcli/create-index'],
        globalPath: resolve(path, 'global'),
        [flag]: true,
      })

      t.match(await readOutput('@npmcli-create-index'), {
        value: 'packages-2.0.0',
      }, 'package was installed and its bin ran')
    })
  }
})
