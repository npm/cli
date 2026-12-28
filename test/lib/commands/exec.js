const t = require('tap')
const fs = require('node:fs/promises')
const path = require('node:path')
const { load: loadMockNpm } = require('../../fixtures/mock-npm.js')
const MockRegistry = require('@npmcli/mock-registry')

t.test('call with args', async t => {
  const { npm } = await loadMockNpm(t, {
    config: {
      call: 'foo',
    },
  })

  await t.rejects(
    npm.exec('exec', ['bar']),
    { code: 'EUSAGE' }
  )
})

t.test('registry package', async t => {
  const registry = new MockRegistry({
    tap: t,
    registry: 'https://registry.npmjs.org/',
  })

  const manifest = registry.manifest({ name: '@npmcli/npx-test' })
  manifest.versions['1.0.0'].bin = { 'npx-test': 'index.js' }

  const { npm } = await loadMockNpm(t, {
    config: {
      audit: false,
      yes: true,
    },
    prefixDir: {
      'npm-exec-test': {
        'package.json': JSON.stringify(manifest),
        'index.js': `#!/usr/bin/env node
  require('fs').writeFileSync('npm-exec-test-success', '')`,
      },
    },
  })

  await registry.package({
    times: 2,
    manifest,
    tarballs: {
      '1.0.0': path.join(npm.prefix, 'npm-exec-test'),
    } })

  await npm.exec('exec', ['@npmcli/npx-test'])
  const exists = await fs.stat(path.join(npm.prefix, 'npm-exec-test-success'))
  t.ok(exists.isFile(), 'bin ran, creating file')
})

t.test('registry package with dry-run set', async t => {
  const registry = new MockRegistry({
    tap: t,
    registry: 'https://registry.npmjs.org/',
  })

  const manifest = registry.manifest({ name: '@npmcli/npx-dry-run-test' })
  manifest.versions['1.0.0'].bin = { 'npx-dry-run-test': 'index.js' }

  const { npm } = await loadMockNpm(t, {
    config: {
      audit: false,
      yes: true,
      'dry-run': true,
    },
    prefixDir: {
      'npm-exec-test': {
        'package.json': JSON.stringify(manifest),
        'index.js': `#!/usr/bin/env node
  require('fs').writeFileSync('npm-exec-test-success', '')`,
      },
    },
  })

  await registry.package({
    times: 2,
    manifest,
    tarballs: {
      '1.0.0': path.join(npm.prefix, 'npm-exec-test'),
    } })

  await npm.exec('exec', ['@npmcli/npx-dry-run-test'])
  const exists = await fs.stat(path.join(npm.prefix, 'npm-exec-test-success'))
  t.ok(exists.isFile(), 'package was installed and bin ran, creating file')
})

t.test('--prefix', async t => {
  const registry = new MockRegistry({
    tap: t,
    registry: 'https://registry.npmjs.org/',
  })

  const manifest = registry.manifest({ name: '@npmcli/npx-test' })
  manifest.versions['1.0.0'].bin = { 'npx-test': 'index.js' }

  const { npm } = await loadMockNpm(t, {
    config: {
      audit: false,
      yes: true,
    },
    prefixDir: {
      'npm-exec-test': {
        'package.json': JSON.stringify(manifest),
        'index.js': `#!/usr/bin/env node
  require('fs').writeFileSync('npm-exec-test-success', '')`,
      },
    },
  })

  // This is what `--prefix` does
  npm.config.globalPrefix = npm.config.localPrefix

  await registry.package({
    manifest,
    tarballs: {
      '1.0.0': path.join(npm.prefix, 'npm-exec-test'),
    } })

  await npm.exec('exec', ['@npmcli/npx-test'])
  const exists = await fs.stat(path.join(npm.prefix, 'npm-exec-test-success'))
  t.ok(exists.isFile(), 'bin ran, creating file')
})

t.test('runs in workspace path', async t => {
  const registry = new MockRegistry({
    tap: t,
    registry: 'https://registry.npmjs.org/',
  })

  const manifest = registry.manifest({ name: '@npmcli/npx-test' })
  manifest.versions['1.0.0'].bin = { 'npx-test': 'index.js' }

  const { npm } = await loadMockNpm(t, {
    config: {
      audit: false,
      yes: true,
      workspace: ['workspace-a'],
    },
    prefixDir: {
      'npm-exec-test': {
        'package.json': JSON.stringify(manifest),
        'index.js': `#!/usr/bin/env node
  require('fs').writeFileSync('npm-exec-test-success', '')`,
      },
      'package.json': JSON.stringify({
        name: '@npmcli/npx-workspace-test',
        workspaces: ['workspace-a'],
      }),
      'workspace-a': {
        'package.json': JSON.stringify({
          name: 'workspace-a',
        }),
      },
    },
  })

  await registry.package({ manifest,
    tarballs: {
      '1.0.0': path.join(npm.prefix, 'npm-exec-test'),
    },
  })
  await npm.exec('exec', ['@npmcli/npx-test'])
  const exists = await fs.stat(path.join(npm.prefix, 'workspace-a', 'npm-exec-test-success'))
  t.ok(exists.isFile(), 'bin ran, creating file inside workspace')
})

t.test('exec uses the package metadata for the selected workspace', async t => {
  const probe = `require('node:fs').writeFileSync('exec-env.json', JSON.stringify({
    cwd: process.cwd(),
    name: process.env.npm_package_name,
    version: process.env.npm_package_version,
    json: process.env.npm_package_json,
  }))`
  const rootPkg = { name: 'root-package', version: '1.2.3' }
  const aPkg = { name: 'workspace-a', version: '0.4.5' }
  const bPkg = { name: 'workspace-b', version: '6.7.8' }
  const fixture = {
    'package.json': JSON.stringify({ ...rootPkg, workspaces: ['workspace-a', 'workspace-b'] }),
    'probe.js': probe,
    'workspace-a': {
      'package.json': JSON.stringify(aPkg),
      'probe.js': probe,
    },
    'workspace-b': {
      'package.json': JSON.stringify(bPkg),
      'probe.js': probe,
    },
    nested: { 'probe.js': probe },
  }

  const check = async (t, dir, pkg) => {
    const result = JSON.parse(await fs.readFile(path.join(dir, 'exec-env.json'), 'utf8'))
    t.equal(result.name, pkg.name, 'package name')
    t.equal(result.version, pkg.version, 'package version')
    t.equal(await fs.realpath(result.cwd), await fs.realpath(dir), 'execution directory')
    t.equal(path.basename(result.json), 'package.json', 'package JSON filename')
    t.equal(await fs.realpath(path.dirname(result.json)), await fs.realpath(dir), 'package JSON directory')
  }

  await t.test('one workspace', async t => {
    const { npm, prefix } = await loadMockNpm(t, {
      config: { call: 'node probe.js', workspace: ['workspace-a'], offline: true, yes: false },
      prefixDir: fixture,
    })
    await npm.exec('exec', [])
    await check(t, path.join(prefix, 'workspace-a'), aPkg)
    await t.rejects(fs.stat(path.join(prefix, 'exec-env.json')), { code: 'ENOENT' }, 'root not executed')
  })

  await t.test('all workspaces and root', async t => {
    const { npm, prefix } = await loadMockNpm(t, {
      config: { call: 'node probe.js', workspaces: true, 'include-workspace-root': true, offline: true, yes: false },
      prefixDir: fixture,
    })
    await npm.exec('exec', [])
    await check(t, prefix, rootPkg)
    await check(t, path.join(prefix, 'workspace-a'), aPkg)
    await check(t, path.join(prefix, 'workspace-b'), bPkg)
  })

  await t.test('nested directory outside a workspace retains project metadata', async t => {
    const { npm, prefix } = await loadMockNpm(t, {
      config: { call: 'node probe.js', offline: true, yes: false },
      chdir: ({ prefix: root }) => path.join(root, 'nested'),
      prefixDir: fixture,
    })
    await npm.exec('exec', [])
    await check(t, path.join(prefix, 'nested'), rootPkg)
  })

  await t.test('explicit prefix outside a workspace retains project metadata', async t => {
    const { npm, other } = await loadMockNpm(t, {
      config: ({ prefix }) => ({ call: 'node probe.js', prefix, offline: true, yes: false }),
      chdir: ({ other: cwd }) => cwd,
      prefixDir: fixture,
      otherDirs: { 'probe.js': probe },
    })
    await npm.exec('exec', [])
    await check(t, other, rootPkg)
  })
})

t.test('finds workspace bin first', async t => {
  const { npm } = await loadMockNpm(t, {
    config: {
      workspace: ['workspace-a'],
    },
    prefixDir: {
      'package.json': JSON.stringify({
        name: '@npmcli/npx-workspace-root-test',
        bin: { 'npx-test': 'index.js' },
        workspaces: ['workspace-a'],
      }),
      'index.js': `#!/usr/bin/env node
  require('fs').writeFileSync('npm-exec-test-fail', '')`,
      'workspace-a': {
        'package.json': JSON.stringify({
          name: '@npmcli/npx-workspace-test',
          bin: { 'npx-test': 'index.js' },
        }),
        'index.js': `#!/usr/bin/env node
  require('fs').writeFileSync('npm-exec-test-success', '')`,
      },
    },
  })

  await npm.exec('install', []) // reify
  await npm.exec('exec', ['npx-test'])
  const exists = await fs.stat(path.join(npm.prefix, 'workspace-a', 'npm-exec-test-success'))
  t.ok(exists.isFile(), 'bin ran, creating file inside workspace')
  t.rejects(fs.stat(path.join(npm.prefix, 'npm-exec-test-fail')))
})

t.test('finds workspace dep first', async t => {
  const registry = new MockRegistry({
    tap: t,
    registry: 'https://registry.npmjs.org/',
  })

  const manifest = registry.manifest({ name: '@npmcli/subdep', versions: ['1.0.0', '2.0.0'] })
  manifest.versions['1.0.0'].bin = { 'npx-test': 'index.js' }
  manifest.versions['2.0.0'].bin = { 'npx-test': 'index.js' }

  const { npm } = await loadMockNpm(t, {
    prefixDir: {
      subdep: {
        one: {
          'package.json': JSON.stringify(manifest.versions['1.0.0']),
          'index.js': `#!/usr/bin/env node
  require('fs').writeFileSync('npm-exec-test-one', '')`,
        },
        two: {
          'package.json': JSON.stringify(manifest.versions['2.0.0']),
          'index.js': `#!/usr/bin/env node
  require('fs').writeFileSync('npm-exec-test-two', '')`,
        },
      },
      'package.json': JSON.stringify({
        name: '@npmcli/npx-workspace-root-test',
        dependencies: { '@npmcli/subdep': '1.0.0' },
        bin: { 'npx-test': 'index.js' },
        workspaces: ['workspace-a'],
      }),
      'index.js': `#!/usr/bin/env node
  require('fs').writeFileSync('npm-exec-test-fail', '')`,
      'workspace-a': {
        'package.json': JSON.stringify({
          name: '@npmcli/npx-workspace-test',
          dependencies: { '@npmcli/subdep': '2.0.0' },
          bin: { 'npx-test': 'index.js' },
        }),
        'index.js': `#!/usr/bin/env node
  require('fs').writeFileSync('npm-exec-test-success', '')`,
      },
    },
  })

  await registry.package({ manifest,
    tarballs: {
      '1.0.0': path.join(npm.prefix, 'subdep', 'one'),
      '2.0.0': path.join(npm.prefix, 'subdep', 'two'),
    },
  })
  await npm.exec('install', [])
  npm.config.set('workspace', ['workspace-a'])
  await npm.exec('exec', ['npx-test'])
  const exists = await fs.stat(path.join(npm.prefix, 'workspace-a', 'npm-exec-test-success'))
  t.ok(exists.isFile(), 'bin ran, creating file')
})

t.test('finds workspace dep bin under linked install strategy', async t => {
  const { npm } = await loadMockNpm(t, {
    config: {
      'install-strategy': 'linked',
    },
    prefixDir: {
      'package.json': JSON.stringify({
        name: '@npmcli/npx-workspace-root-test',
        workspaces: ['workspace-a', 'tool'],
      }),
      'workspace-a': {
        'package.json': JSON.stringify({
          name: 'workspace-a',
          dependencies: { tool: '*' },
        }),
      },
      tool: {
        'package.json': JSON.stringify({
          name: 'tool',
          version: '1.0.0',
          bin: { 'npx-test': 'index.js' },
        }),
        'index.js': `#!/usr/bin/env node
  require('fs').writeFileSync('npm-exec-test-success', '')`,
      },
    },
  })

  await npm.exec('install', [])
  npm.config.set('workspace', ['workspace-a'])
  await npm.exec('exec', ['npx-test'])
  const exists = await fs.stat(path.join(npm.prefix, 'workspace-a', 'npm-exec-test-success'))
  t.ok(exists.isFile(), 'workspace-local bin ran instead of falling back to the registry')
})

t.test('npx --no-install @npmcli/npx-test', async t => {
  const registry = new MockRegistry({
    tap: t,
    registry: 'https://registry.npmjs.org/',
  })

  const manifest = registry.manifest({ name: '@npmcli/npx-test' })
  manifest.versions['1.0.0'].bin = { 'npx-test': 'index.js' }

  const { npm } = await loadMockNpm(t, {
    config: {
      audit: false,
      yes: false,
    },
    prefixDir: {
      'npm-exec-test': {
        'package.json': JSON.stringify(manifest),
        'index.js': `#!/usr/bin/env node
  require('fs').writeFileSync('npm-exec-test-success', '')`,
      },
    },
  })

  try {
    await npm.exec('exec', ['@npmcli/npx-test'])
    t.fail('Expected error was not thrown')
  } catch (error) {
    t.match(
      error.message,
      'npx canceled due to missing packages and no YES option: ',
      'Expected error message thrown'
    )
  }
})

t.test('packs from git spec', async t => {
  const spec = 'test/test#111111aaaaaaaabbbbbbbbccccccdddddddeeeee'
  const pkgPath = path.resolve(__dirname, '../../fixtures/git-test.tgz')

  const srv = MockRegistry.tnock(t, 'https://codeload.github.com')
  srv.get('/test/test/tar.gz/111111aaaaaaaabbbbbbbbccccccdddddddeeeee')
    .times(2)
    .reply(200, await fs.readFile(pkgPath))

  const { npm } = await loadMockNpm(t, {
    config: {
      audit: false,
      yes: true,
      'allow-git': 'all',
    },
  })
  try {
    await npm.exec('exec', [spec])
    const exists = await fs.stat(path.join(npm.prefix, 'npm-exec-test-success'))
    t.ok(exists.isFile(), 'bin ran, creating file')
  } catch (err) {
    t.fail(err, 'should not throw')
  }
})

t.test('can run packages with keywords', async t => {
  const { npm } = await loadMockNpm(t, {
    prefixDir: {
      'package.json': JSON.stringify({
        name: '@npmcli/npx-package-test',
        bin: { select: 'index.js' },
      }),
      'index.js': `#!/usr/bin/env node
      require('fs').writeFileSync('npm-exec-test-success', (process.argv.length).toString())`,
    },
  })

  try {
    await npm.exec('exec', ['select'])

    const testFilePath = path.join(npm.prefix, 'npm-exec-test-success')
    const exists = await fs.stat(testFilePath)
    t.ok(exists.isFile(), 'bin ran, creating file')
    const noExtraArgumentCount = await fs.readFile(testFilePath, 'utf8')
    t.equal(+noExtraArgumentCount, 2, 'should have no extra arguments')
  } catch (err) {
    t.fail(err, 'should not throw')
  }
})

t.test('exec threads allowScripts policy from .npmrc through to libexec', async t => {
  let capturedOpts
  const fakeLibexec = async (opts) => {
    capturedOpts = opts
  }
  const { npm } = await loadMockNpm(t, {
    prefixDir: {
      'package.json': JSON.stringify({ name: 'host', version: '1.0.0' }),
      '.npmrc': 'allow-scripts = canvas',
    },
    mocks: {
      libnpmexec: fakeLibexec,
    },
  })
  await npm.exec('exec', ['some-pkg'])
  t.strictSame(capturedOpts.allowScripts, { canvas: true },
    'allowScripts populated from .npmrc layer')
})

t.test('exec ignores project package.json#allowScripts (RFC: .npmrc-only)', async t => {
  // Per RFC line 299, exec/npx consults only user/global .npmrc. Project
  // package.json policy must NOT influence npx behaviour, even when the
  // user is running npx inside a project that has its own allowScripts.
  let capturedOpts
  const { npm } = await loadMockNpm(t, {
    prefixDir: {
      'package.json': JSON.stringify({
        name: 'host',
        version: '1.0.0',
        allowScripts: { sharp: true },
      }),
    },
    mocks: {
      libnpmexec: async (opts) => {
        capturedOpts = opts
      },
    },
  })
  await npm.exec('exec', ['some-pkg'])
  // package.json policy is skipped; no other layer has policy; result is null.
  t.equal(capturedOpts.allowScripts, null)
})

t.test('exec reads .npmrc policy even when project package.json has a different policy', async t => {
  // .npmrc-tier policy wins because package.json is skipped entirely.
  let capturedOpts
  const { npm } = await loadMockNpm(t, {
    prefixDir: {
      'package.json': JSON.stringify({
        name: 'host',
        version: '1.0.0',
        allowScripts: { sharp: true },
      }),
      '.npmrc': 'allow-scripts = canvas',
    },
    mocks: {
      libnpmexec: async (opts) => {
        capturedOpts = opts
      },
    },
  })
  await npm.exec('exec', ['some-pkg'])
  t.strictSame(capturedOpts.allowScripts, { canvas: true })
})
