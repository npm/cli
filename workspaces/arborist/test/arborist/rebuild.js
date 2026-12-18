const t = require('tap')
const _trashList = Symbol.for('trashList')
const Arborist = require('../..')
const { resolve, dirname, sep, toNamespacedPath } = require('node:path')
const os = require('node:os')
const fs = require('node:fs')
const fixtures = resolve(__dirname, '../fixtures')
const relpath = require('../../lib/relpath.js')
const localeCompare = require('@isaacs/string-locale-compare')('en')
const MockRegistry = require('@npmcli/mock-registry')

const fixture = (t, p) => require(`${fixtures}/reify-cases/${p}`)(t)

// Spin up a new mock registry with no mocks in strict mode so we ensure that no requests are made
new MockRegistry({
  strict: true,
  tap: t,
  registry: 'https://registry.npmjs.org',
})

const isWindows = process.platform === 'win32'

const binTarget = (path, name) => isWindows
  ? fs.readFileSync(resolve(path, 'node_modules/.bin', `${name}.cmd`), 'utf8')
  : fs.readlinkSync(resolve(path, 'node_modules/.bin', name))

// Most rebuild tests pre-date the allowScripts gate and assert that
// install scripts run. Bypass the default-deny in this suite by
// default; individual tests that want to assert the gate's behaviour
// override the option explicitly.
const newArb = opt => new Arborist({ dangerouslyAllowAllScripts: true, ...opt })

// track the logs that are emitted.  returns a function that removes
// the listener and provides the list of what it saw.
const logTracker = () => {
  const list = []
  const onlog = (...msg) => list.push(msg)
  process.on('log', onlog)
  return () => {
    process.removeListener('log', onlog)
    return list
  }
}

t.test('rebuild bin links for all nodes if no nodes specified', async t => {
  const path = fixture(t, 'dep-installed-without-bin-link')
  const semver = resolve(path, 'node_modules/.bin/semver')
  const mkdirp = resolve(path, 'node_modules/.bin/mkdirp')
  await newArb({ path }).rebuild()
  t.equal(fs.statSync(semver).isFile(), true, 'semver bin linked')
  t.equal(fs.statSync(mkdirp).isFile(), true, 'mkdirp bin linked')
})

t.test('rebuild bin links only for specified node', async t => {
  const path = fixture(t, 'dep-installed-without-bin-link')
  const semver = resolve(path, 'node_modules/.bin/semver')
  const mkdirp = resolve(path, 'node_modules/.bin/mkdirp')
  const arb = newArb({ path })
  await arb.loadActual()
  await arb.rebuild({
    nodes: arb.actualTree.inventory.query('name', 'semver'),
  })
  t.equal(fs.statSync(semver).isFile(), true, 'semver bin linked')
  t.throws(() => fs.statSync(mkdirp), 'mkdirp bin not linked')
})

t.test('direct dependencies win root bin collisions', async t => {
  const pkg = (name, bin = 'shared') => ({
    'package.json': JSON.stringify({
      name,
      version: '1.0.0',
      bin: { shared: bin },
    }),
    [bin]: '#!/usr/bin/env node\n',
  })

  t.test('direct aliases take precedence over hoisted transitive dependencies', async t => {
    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'direct-alias-root',
        dependencies: {
          parent: '1.0.0',
          'z-direct': 'npm:direct-provider@1.0.0',
        },
      }),
      node_modules: {
        'a-transitive': pkg('a-transitive'),
        parent: {
          'package.json': JSON.stringify({
            name: 'parent',
            version: '1.0.0',
            dependencies: { 'a-transitive': '1.0.0' },
          }),
        },
        'z-direct': pkg('direct-provider'),
      },
    })

    await newArb({ path }).rebuild()
    t.match(binTarget(path, 'shared'), /z-direct/, 'links the direct alias bin')
  })

  t.test('workspace-root direct dependencies take precedence', async t => {
    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'workspace-root',
        workspaces: ['packages/*'],
      }),
      node_modules: {
        'a-transitive': pkg('a-transitive'),
        parent: {
          'package.json': JSON.stringify({
            name: 'parent',
            version: '1.0.0',
            dependencies: { 'a-transitive': '1.0.0' },
          }),
        },
        workspace: t.fixture('symlink', '../packages/workspace'),
        'z-direct': pkg('z-direct'),
      },
      packages: {
        workspace: {
          'package.json': JSON.stringify({
            name: 'workspace',
            version: '1.0.0',
            dependencies: {
              parent: '1.0.0',
              'z-direct': '1.0.0',
            },
          }),
        },
      },
    })

    await newArb({ path }).rebuild()
    t.match(binTarget(path, 'shared'), /z-direct/, 'links the workspace direct bin')
  })

  t.test('root direct dependencies take precedence over workspace direct dependencies', async t => {
    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'workspace-root',
        workspaces: ['packages/*'],
        dependencies: { 'z-root-direct': '1.0.0' },
      }),
      node_modules: {
        'a-workspace-direct': pkg('a-workspace-direct'),
        workspace: t.fixture('symlink', '../packages/workspace'),
        'z-root-direct': pkg('z-root-direct'),
      },
      packages: {
        workspace: {
          'package.json': JSON.stringify({
            name: 'workspace',
            version: '1.0.0',
            dependencies: { 'a-workspace-direct': '1.0.0' },
          }),
        },
      },
    })

    await newArb({ path }).rebuild()
    t.match(binTarget(path, 'shared'), /z-root-direct/, 'links the root direct bin')
  })

  t.test('workspace bins keep the workspace direct dependency', async t => {
    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'workspace-root',
        workspaces: ['packages/*'],
        dependencies: { 'z-root-direct': '1.0.0' },
      }),
      node_modules: {
        workspace: t.fixture('symlink', '../packages/workspace'),
        'z-root-direct': pkg('z-root-direct'),
      },
      packages: {
        workspace: {
          'package.json': JSON.stringify({
            name: 'workspace',
            version: '1.0.0',
            dependencies: {
              parent: '1.0.0',
              'z-workspace-direct': '1.0.0',
            },
          }),
          node_modules: {
            'a-transitive': pkg('a-transitive'),
            parent: {
              'package.json': JSON.stringify({
                name: 'parent',
                version: '1.0.0',
                dependencies: { 'a-transitive': '1.0.0' },
              }),
            },
            'z-workspace-direct': pkg('z-workspace-direct'),
          },
        },
      },
    })

    await newArb({ path }).rebuild()
    t.match(binTarget(path, 'shared'), /z-root-direct/, 'links the root direct bin')
    t.match(binTarget(resolve(path, 'packages/workspace'), 'shared'), /z-workspace-direct/,
      'links the workspace direct bin in the workspace')
  })

  // Hoisted packages only link into the root .bin, so a workspace inherits the
  // root's bin. Linking into the workspace's own .bin needs a bin-links option
  // and removal bookkeeping in reify.
  t.test('hoisted workspace direct dependencies link into the workspace', {
    todo: 'hoisted dependencies only link into the root .bin',
  }, async t => {
    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'workspace-root',
        workspaces: ['packages/*'],
        dependencies: { 'a-root-direct': '1.0.0' },
      }),
      node_modules: {
        'a-root-direct': pkg('a-root-direct'),
        workspace: t.fixture('symlink', '../packages/workspace'),
        'z-workspace-direct': pkg('z-workspace-direct'),
      },
      packages: {
        workspace: {
          'package.json': JSON.stringify({
            name: 'workspace',
            version: '1.0.0',
            dependencies: { 'z-workspace-direct': '1.0.0' },
          }),
        },
      },
    })

    await newArb({ path }).rebuild()
    t.match(binTarget(path, 'shared'), /a-root-direct/, 'links the root direct bin')
    t.match(binTarget(resolve(path, 'packages/workspace'), 'shared'), /z-workspace-direct/,
      'links the hoisted workspace direct bin in the workspace')
  })

  t.test('equally transitive dependencies retain deterministic path ordering', async t => {
    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'transitive-root',
        dependencies: { parent: '1.0.0' },
      }),
      node_modules: {
        'a-provider': pkg('a-provider'),
        parent: {
          'package.json': JSON.stringify({
            name: 'parent',
            version: '1.0.0',
            dependencies: {
              'a-provider': '1.0.0',
              'z-provider': '1.0.0',
            },
          }),
        },
        'z-provider': pkg('z-provider'),
      },
    })

    await newArb({ path }).rebuild()
    t.match(binTarget(path, 'shared'), /a-provider/, 'uses path order as a stable fallback')
  })
})

t.test('rebuild no matching nodes', async t => {
  const path = fixture(t, 'dep-installed-without-bin-link')
  const semver = resolve(path, 'node_modules/.bin/semver')
  const mkdirp = resolve(path, 'node_modules/.bin/mkdirp')
  const arb = newArb({ path })
  await arb.rebuild({ nodes: [] })
  t.throws(() => fs.statSync(semver), 'semver bin not linked')
  t.throws(() => fs.statSync(mkdirp), 'mkdirp bin not linked')
})

t.test('rebuild skip bin links', async t => {
  const path = fixture(t, 'dep-installed-without-bin-link')
  const semver = resolve(path, 'node_modules/.bin/semver')
  const mkdirp = resolve(path, 'node_modules/.bin/mkdirp')
  const arb = newArb({ path, binLinks: false })
  await arb.rebuild({ nodes: [] })
  t.throws(() => fs.statSync(semver), 'semver bin not linked')
  t.throws(() => fs.statSync(mkdirp), 'mkdirp bin not linked')
})

t.test('rebuild bundled deps', async t => {
  const path = fixture(t, 'testing-rebuild-bundle-reified')
  const file = resolve(path, 'node_modules/@isaacs/testing-rebuild-bundle-a/node_modules/@isaacs/testing-rebuild-bundle-b/cwd')
  t.throws(() => fs.statSync(file), 'file not there already (gut check)')
  const arb = newArb({ path })
  await arb.rebuild()
  t.equal(fs.readFileSync(file, 'utf8'), dirname(file), 'bundle build script run')
})

t.test('rebuild bundled dep if bundling parent on the list', async t => {
  const path = fixture(t, 'testing-rebuild-bundle-reified')
  const file = resolve(path, 'node_modules/@isaacs/testing-rebuild-bundle-a/node_modules/@isaacs/testing-rebuild-bundle-b/cwd')
  t.throws(() => fs.statSync(file), 'file not there already (gut check)')
  const arb = newArb({ path })
  const nodes = (await arb.loadActual()).inventory.query('name', '@isaacs/testing-rebuild-bundle-a')
  await arb.rebuild({ nodes })
  t.equal(fs.readFileSync(file, 'utf8'), dirname(file), 'bundle build script run')
})

t.test('do not rebuild bundled dep if rebuildBundle=false', async t => {
  const path = fixture(t, 'testing-rebuild-bundle-reified')
  const file = resolve(path, 'node_modules/@isaacs/testing-rebuild-bundle-a/node_modules/@isaacs/testing-rebuild-bundle-b/cwd')
  t.throws(() => fs.statSync(file), 'file not there already (gut check)')
  const arb = newArb({ path, rebuildBundle: false })
  const nodes = (await arb.loadActual()).inventory.query('name', '@isaacs/testing-rebuild-bundle-a')
  await arb.rebuild({ nodes })
  t.throws(() => fs.statSync(file), 'bundle build script not run')
})

t.test('do not run scripts if ignoreScripts=true', async t => {
  const path = fixture(t, 'testing-rebuild-bundle-reified')
  const file = resolve(path, 'node_modules/@isaacs/testing-rebuild-bundle-a/node_modules/@isaacs/testing-rebuild-bundle-b/cwd')
  t.throws(() => fs.statSync(file), 'file not there already (gut check)')
  const arb = newArb({ path, ignoreScripts: true })
  await arb.rebuild()
  t.throws(() => fs.statSync(file), 'bundle build script not run')
})

t.test('bundled deps cannot be allowlisted: gate blocks their scripts', async t => {
  // With the gate active, a bundled dep's script must not run even with an
  // explicit allow: scripts only run when isScriptAllowed returns true, and
  // bundled deps return null.
  const path = fixture(t, 'testing-rebuild-bundle-reified')
  const file = resolve(path, 'node_modules/@isaacs/testing-rebuild-bundle-a/node_modules/@isaacs/testing-rebuild-bundle-b/cwd')
  t.throws(() => fs.statSync(file), 'file not there already (gut check)')
  const arb = new Arborist({
    path,
    allowScripts: { '@isaacs/testing-rebuild-bundle-b': true },
  })
  await arb.rebuild()
  t.throws(() => fs.statSync(file), 'bundled dep postinstall did not run despite explicit allow')
})

t.test('allowScripts deny entry skips the build set entry for that node', async t => {
  // Verifies the deny gate in #addToBuildSet: when `allowScripts` resolves
  // a node's policy to `false`, that node's scripts are skipped while
  // others continue to run.
  const path = fixture(t, 'testing-rebuild-script-env-flags')
  const arb = newArb({
    path,
    allowScripts: { devdep: false, devopt: true },
    dangerouslyAllowAllScripts: false,
  })
  await arb.rebuild()
  // devdep is denied — its postinstall must NOT have produced the `env`
  // file inside its directory.
  t.throws(
    () => fs.statSync(resolve(path, 'node_modules/devdep/env')),
    'devdep postinstall did not run'
  )
  // devopt is not denied, so its postinstall still runs.
  t.equal(
    fs.statSync(resolve(path, 'node_modules/devopt/env')).isFile(),
    true,
    'devopt postinstall ran'
  )
})

t.test('dangerouslyAllowAllScripts bypasses the deny gate', async t => {
  // Same setup as above, but the escape hatch must let denied scripts run.
  const path = fixture(t, 'testing-rebuild-script-env-flags')
  const arb = newArb({
    path,
    allowScripts: { devdep: false },
    dangerouslyAllowAllScripts: true,
  })
  await arb.rebuild()
  t.equal(
    fs.statSync(resolve(path, 'node_modules/devdep/env')).isFile(),
    true,
    'devdep postinstall ran despite deny entry'
  )
})

t.test('allowScripts gates local file: dep scripts (npm/cli#9498)', async t => {
  const aPrepare = p => resolve(p, 'a/a-prepare')
  const aPostinstall = p => resolve(p, 'a/a-post-install')

  t.test('true: scripts run when the target is allowed', async t => {
    const path = fixture(t, 'link-dep-lifecycle-scripts')
    const arb = newArb({
      path,
      allowScripts: { 'file:../a': true },
      dangerouslyAllowAllScripts: false,
    })
    await arb.rebuild()
    t.equal(fs.statSync(aPrepare(path)).isFile(), true, 'prepare ran')
    t.equal(fs.statSync(aPostinstall(path)).isFile(), true, 'postinstall ran')
  })

  t.test('false: deny entry blocks the scripts', async t => {
    const path = fixture(t, 'link-dep-lifecycle-scripts')
    const arb = newArb({
      path,
      allowScripts: { 'file:../a': false },
      dangerouslyAllowAllScripts: false,
    })
    await arb.rebuild()
    t.throws(() => fs.statSync(aPrepare(path)), 'prepare did not run')
    t.throws(() => fs.statSync(aPostinstall(path)), 'postinstall did not run')
  })

  t.test('absent: default-deny blocks the scripts', async t => {
    const path = fixture(t, 'link-dep-lifecycle-scripts')
    const arb = newArb({
      path,
      allowScripts: {},
      dangerouslyAllowAllScripts: false,
    })
    await arb.rebuild()
    t.throws(() => fs.statSync(aPrepare(path)), 'prepare did not run')
    t.throws(() => fs.statSync(aPostinstall(path)), 'postinstall did not run')
  })

  t.test('dangerouslyAllowAllScripts bypasses the gate for file: deps', async t => {
    const path = fixture(t, 'link-dep-lifecycle-scripts')
    const arb = newArb({ path, dangerouslyAllowAllScripts: true })
    await arb.rebuild()
    t.equal(fs.statSync(aPrepare(path)).isFile(), true, 'prepare ran')
    t.equal(fs.statSync(aPostinstall(path)).isFile(), true, 'postinstall ran')
  })
})

t.test('workspaces bypass the allowScripts gate (owner-managed)', async t => {
  // Workspaces are owner-managed, so their scripts run regardless of the
  // allowScripts policy. This must survive the #9498 fix that stopped
  // bypassing all link nodes.
  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'ws-root',
      version: '1.0.0',
      workspaces: ['ws'],
    }),
    node_modules: {
      ws: t.fixture('symlink', '../ws'),
    },
    ws: {
      'package.json': JSON.stringify({
        name: 'ws',
        version: '1.0.0',
        scripts: {
          prepare: `node -e "require('fs').writeFileSync('ws-prepare', '')"`,
        },
      }),
    },
  })
  // No allowScripts entry and the escape hatch off: only the isWorkspace
  // bypass can let this script through.
  const arb = newArb({ path, dangerouslyAllowAllScripts: false })
  await arb.rebuild()
  t.equal(
    fs.statSync(resolve(path, 'ws/ws-prepare')).isFile(),
    true,
    'workspace prepare ran despite no allowScripts entry'
  )
})

t.test('do nothing if ignoreScripts=true and binLinks=false', async t => {
  const path = fixture(t, 'testing-rebuild-bundle-reified')
  const file = resolve(path, 'node_modules/@isaacs/testing-rebuild-bundle-a/node_modules/@isaacs/testing-rebuild-bundle-b/cwd')
  t.throws(() => fs.statSync(file), 'file not there already (gut check)')
  const arb = newArb({ path, ignoreScripts: true, binLinks: false })
  await arb.rebuild()
  t.throws(() => fs.statSync(file), 'bundle build script not run')
})

t.test('do not link bins for nodes on trash list', async t => {
  const path = fixture(t, 'dep-installed-without-bin-link')
  const semver = resolve(path, 'node_modules/.bin/semver')
  const mkdirp = resolve(path, 'node_modules/.bin/mkdirp')
  const arb = newArb({ path })
  await arb.loadActual()
  arb[_trashList].add(arb.actualTree.children.get('mkdirp').path)
  // just set this so it calls the fn, the actual test of this function
  // is in the reify rollback tests.
  await arb.rebuild({ handleOptionalFailure: true })
  t.equal(fs.statSync(semver).isFile(), true, 'semver bin linked')
  t.throws(() => fs.statSync(mkdirp), 'mkdirp bin not linked')
})

t.test('do not link bins when a preinstall marks a dependency for removal', async t => {
  const Arborist = t.mock('../../lib/arborist/index.js', {
    '@npmcli/run-script': async () => {
      arb[_trashList].add(depPath)
      return { code: 0, signal: null }
    },
  })
  const path = t.testdir({
    'package.json': JSON.stringify({ name: 'project', dependencies: { dep: '1' } }),
    node_modules: { dep: {
      'package.json': JSON.stringify({
        name: 'dep', version: '1.0.0', scripts: { preinstall: 'run' }, bin: { dep: 'bin.js' },
      }),
      'bin.js': '#!/usr/bin/env node\n',
    } },
  })
  const depPath = resolve(path, 'node_modules/dep')
  const arb = new Arborist({ path, allowScripts: { dep: true } })
  await arb.rebuild()
  t.notOk(fs.existsSync(resolve(path, 'node_modules/.bin/dep')), 'removed dependency has no bin link')
})

t.test('do not run scripts for nodes on trash list', async t => {
  const path = fixture(t, 'testing-rebuild-bundle-reified')
  const loc = 'node_modules/@isaacs/testing-rebuild-bundle-a/node_modules/@isaacs/testing-rebuild-bundle-b'
  const file = resolve(path, `${loc}/cwd`)
  t.throws(() => fs.statSync(file), 'file not there already (gut check)')
  const arb = newArb({ path })
  await arb.loadActual()
  arb[_trashList].add(arb.actualTree.inventory.get(loc).path)
  await arb.rebuild()
  t.throws(() => fs.statSync(file), 'bundle build script not run')
})

t.test('do not blow up if package.json is borked', async t => {
  const path = fixture(t, 'testing-rebuild-bundle-reified')
  const loc = 'node_modules/@isaacs/testing-rebuild-bundle-a/node_modules/@isaacs/testing-rebuild-bundle-b'
  const file = resolve(path, loc, 'cwd')
  fs.unlinkSync(resolve(path, loc, 'package.json'))
  t.throws(() => fs.statSync(file), 'file not there already (gut check)')
  const arb = newArb({ path })
  await arb.rebuild()
  t.throws(() => fs.statSync(file), 'bundle build script not run')
})

t.test('verify dep flags in script environments', async t => {
  const path = fixture(t, 'testing-rebuild-script-env-flags')
  const checkLogs = logTracker()

  const expect = {
    devdep: ['npm_package_dev'],
    optdep: ['npm_package_optional'],
    'opt-and-dev': ['npm_package_dev', 'npm_package_optional'],
    devopt: ['npm_package_dev_optional'],
  }

  const arb = newArb({ path })
  // just set this so it calls the fn, the actual test of this function
  // is in the reify rollback tests.
  await arb.rebuild({ handleOptionalFailure: true })
  // sort into a predictable order and pull out the fields we wanna test
  // don't include path or env, because that's going to be platform-specific
  const saved = [...arb.scriptsRun]
    .sort(({ path: patha, event: eventa }, { path: pathb, event: eventb }) =>
      localeCompare(patha, pathb) || localeCompare(eventa, eventb))
    .map(({ pkg, event, cmd, code, signal, stdout, stderr }) =>
      ({ pkg, event, cmd, code, signal, stdout, stderr }))
  t.cleanSnapshot = (input) => {
    return input.replace(new RegExp(os.tmpdir().replace(/\\/g, '\\\\\\\\'), 'g'), '{TMP}')
      .replace(/\\\\/g, '/')
      .replace(/-(.+)\.(?:sh|cmd)/g, '{HASH}')
  }
  t.matchSnapshot(saved, 'saved script results')

  for (const [pkg, flags] of Object.entries(expect)) {
    const file = resolve(path, 'node_modules', pkg, 'env')
    t.strictSame(flags, fs.readFileSync(file, 'utf8').split('\n'), pkg)
  }
  t.strictSame(checkLogs().filter(l => l[0] === 'info' && l[1] === 'run').sort((a, b) =>
    localeCompare(a[2], b[2]) || (typeof a[4] === 'string' ? -1 : 1)), [
    ['info', 'run', 'devdep@1.0.0', 'postinstall', 'node_modules/devdep', 'node ../../env.js'],
    ['info', 'run', 'devdep@1.0.0', 'postinstall', { code: 0, signal: null }],
    ['info', 'run', 'devopt@1.0.0', 'postinstall', 'node_modules/devopt', 'node ../../env.js'],
    ['info', 'run', 'devopt@1.0.0', 'postinstall', { code: 0, signal: null }],
    ['info', 'run', 'opt-and-dev@1.0.0', 'postinstall', 'node_modules/opt-and-dev', 'node ../../env.js'],
    ['info', 'run', 'opt-and-dev@1.0.0', 'postinstall', { code: 0, signal: null }],
    ['info', 'run', 'optdep@1.0.0', 'postinstall', 'node_modules/optdep', 'node ../../env.js'],
    ['info', 'run', 'optdep@1.0.0', 'postinstall', { code: 0, signal: null }],
  ], 'logged script executions at info level')
})

t.test('run scripts in foreground if foregroundScripts set', async t => {
  const path = fixture(t, 'rebuild-foreground-scripts')
  const RUNS = []
  let tick = 0
  const Arborist = t.mock('../../lib/arborist/index.js', {
    '@npmcli/run-script': async opts => {
      // ensure that they don't get parallelized
      const run = tick++
      RUNS.push({ opts, run })
      await new Promise(res => setTimeout(res))
      RUNS.push({ opts, finished: true, run })
      return { code: 0, signal: null }
    },
  })

  const arb = new Arborist({ path, foregroundScripts: true, dangerouslyAllowAllScripts: true })
  await arb.rebuild()
  // add a sentinel to make sure we didn't get too many entries, since
  // t.match() will allow trailing/extra values in the test object.
  RUNS.push(undefined)
  t.match(RUNS, [
    { run: 0, opts: { event: 'preinstall', stdio: 'inherit' }, finished: undefined },
    { run: 0, opts: { event: 'preinstall', stdio: 'inherit' }, finished: true },
    { run: 1, opts: { event: 'preinstall', stdio: 'inherit' }, finished: undefined },
    { run: 1, opts: { event: 'preinstall', stdio: 'inherit' }, finished: true },
    { run: 2, opts: { event: 'install', stdio: 'inherit' }, finished: undefined },
    { run: 2, opts: { event: 'install', stdio: 'inherit' }, finished: true },
    { run: 3, opts: { event: 'install', stdio: 'inherit' }, finished: undefined },
    { run: 3, opts: { event: 'install', stdio: 'inherit' }, finished: true },
    { run: 4, opts: { event: 'postinstall', stdio: 'inherit' }, finished: undefined },
    { run: 4, opts: { event: 'postinstall', stdio: 'inherit' }, finished: true },
    { run: 5, opts: { event: 'postinstall', stdio: 'inherit' }, finished: undefined },
    { run: 5, opts: { event: 'postinstall', stdio: 'inherit' }, finished: true },
    undefined,
  ])
})

t.test('log failed exit codes as well, even if we do not crash', async t => {
  const path = t.testdir({
    'package.json': JSON.stringify({
      optionalDependencies: { optdep: '1' },
    }),
    node_modules: {
      optdep: {
        'package.json': JSON.stringify({
          name: 'optdep',
          version: '1.2.3',
          scripts: {
            preinstall: 'exit 1',
          },
        }),
      },
    },
  })
  const arb = newArb({ path })
  const checkLogs = logTracker()
  await arb.rebuild({ handleOptionalFailure: true })
  t.strictSame(checkLogs(), [
    ['info', 'run', 'optdep@1.2.3', 'preinstall', 'node_modules/optdep', 'exit 1'],
    ['info', 'run', 'optdep@1.2.3', 'preinstall', { code: 1, signal: null }],
    ['verbose', 'reify', 'failed optional dependency', resolve(path, 'node_modules/optdep')],
    ['silly', 'reify', 'mark', 'deleted', [resolve(path, 'node_modules/optdep')]],
  ])
})

t.test('rebuild global top bin links', async t => {
  const path = t.testdir({
    lib: {
      node_modules: {
        foo: {
          'package.json': JSON.stringify({
            name: 'foo',
            bin: 'foo.js',
            version: '1.2.3',
          }),
          'foo.js': '#!/usr/local/bin node\nconsole.log("hello")\n',
        },
      },
    },
  })
  const file = isWindows ? `${path}/lib/foo.cmd` : `${path}/bin/foo`
  const arb = newArb({
    path: `${path}/lib`,
    global: true,
  })
  await arb.rebuild()
  const isCorrect = isWindows ? 'isFile' : 'isSymbolicLink'
  t.equal(fs.lstatSync(file)[isCorrect](), true, 'bin was linked')
})

t.test('do not build if theres a conflicting globalTop bin', async t => {
  const path = t.testdir({
    lib: {
      node_modules: {
        foo: {
          'package.json': '',
          'foo.js': '#!/usr/local/bin node\nconsole.log("hello")\n',
        },
      },
    },
    bin: {},
  })
  const file = isWindows ? `${path}/lib/foo.cmd` : `${path}/bin/foo`
  fs.writeFileSync(file, 'this is not the linked bin')
  fs.writeFileSync(`${path}/lib/node_modules/foo/package.json`, JSON.stringify({
    name: 'foo',
    bin: 'foo.js',
    version: '1.2.3',
    scripts: {
      // try to get clever...
      preinstall: `node -e "require('fs').unlinkSync(process.argv[1])" ${JSON.stringify(file)}`,
    },
  }))

  const arb = newArb({
    path: `${path}/lib`,
    global: true,
  })
  t.rejects(arb.rebuild(), { code: 'EEXIST' })
  t.equal(fs.readFileSync(file, 'utf8'), 'this is not the linked bin')
})

t.test('force overwrite the conflicting globalTop bin', async t => {
  const path = t.testdir({
    lib: {
      node_modules: {
        foo: {
          'package.json': JSON.stringify({
            name: 'foo',
            bin: 'foo.js',
            version: '1.2.3',
          }),
          'foo.js': '#!/usr/local/bin node\nconsole.log("hello")\n',
        },
      },
    },
    bin: {},
  })
  const file = isWindows ? `${path}/lib/foo.cmd` : `${path}/bin/foo`
  fs.writeFileSync(file, 'this is not the linked bin')

  const arb = newArb({
    path: `${path}/lib`,
    global: true,
    force: true,
  })
  await arb.rebuild()
  const isCorrect = isWindows ? 'isFile' : 'isSymbolicLink'
  t.equal(fs.lstatSync(file)[isCorrect](), true, 'bin was linked')
  t.not(fs.readFileSync(file, 'utf8'), 'this is not the linked bin')
})

t.test('checkBins is fine if no bins', async t => {
  const path = t.testdir({
    lib: {
      node_modules: {
        foo: {
          'package.json': JSON.stringify({
            name: 'foo',
            version: '1.2.3',
          }),
          'foo.js': '#!/usr/local/bin node\nconsole.log("hello")\n',
        },
      },
    },
    bin: {},
  })
  const file = isWindows ? `${path}/lib/foo.cmd` : `${path}/bin/foo`
  fs.writeFileSync(file, 'this is not the linked bin')

  const arb = newArb({
    path: `${path}/lib`,
    global: true,
  })
  await arb.rebuild()
  t.equal(fs.readFileSync(file, 'utf8'), 'this is not the linked bin')
})

t.test('rebuild node-gyp dependencies lacking both preinstall and install scripts', async t => {
  // use require-inject so we don't need an actual massive binary dep fixture
  const RUNS = []
  const Arborist = t.mock('../../lib/arborist/index.js', {
    '@npmcli/run-script': async opts => {
      RUNS.push(opts)
      return { code: 0, signal: null }
    },
  })
  const path = t.testdir({
    node_modules: {
      dep: {
        'package.json': JSON.stringify({
          name: 'dep',
          version: '1.0.0',
        }),
        'binding.gyp': '',
      },
    },
    'package.json': JSON.stringify({
      name: 'project',
      dependencies: {
        dep: '1',
      },
    }),
  })
  const arb = new Arborist({ path, dangerouslyAllowAllScripts: true })
  await arb.rebuild()
  t.match(RUNS, [
    {
      event: 'install',
      path: resolve(path, 'node_modules/dep'),
      pkg: { scripts: { install: 'node-gyp rebuild' } },
      env: {
        npm_package_resolved: null,
        npm_package_integrity: null,
        npm_package_json: resolve(path, 'node_modules/dep/package.json'),
        npm_package_optional: '',
        npm_package_dev: '',
        npm_package_peer: '',
        npm_package_dev_optional: '',
      },
      scriptShell: undefined,
    },
  ])
})

t.test('linked reify leaves the project root lifecycle to the npm command', async t => {
  for (const strictAllowScripts of [false, true]) {
    await t.test(`strictAllowScripts=${strictAllowScripts}`, async t => {
      const runs = []
      const Arborist = t.mock('../../lib/arborist/index.js', {
        '@npmcli/run-script': async opts => {
          runs.push(`${opts.pkg.name}:${opts.event}`)
          return { code: 0, signal: null }
        },
      })
      const path = t.testdir({
        'package.json': JSON.stringify({
          name: 'project',
          version: '1.0.0',
          scripts: { preinstall: 'root-pre', install: 'root-install', postinstall: 'root-post' },
        }),
      })

      await t.resolves(new Arborist({ path, installStrategy: 'linked', strictAllowScripts, audit: false }).reify(),
        'the project root is not reported as unreviewed')
      t.strictSame(runs, [], 'arborist does not run the root lifecycle scripts')
    })
  }
})

t.test('strict mode checks linked scripts before running approved dependency scripts', async t => {
  const runs = []
  const Arborist = t.mock('../../lib/arborist/index.js', {
    '@npmcli/run-script': async opts => {
      runs.push(opts.pkg.name)
      return { code: 0, signal: null }
    },
  })
  const root = t.testdir({
    project: {
      'package.json': JSON.stringify({ name: 'project', dependencies: { allowed: '1', local: 'file:../local' } }),
      node_modules: {
        allowed: { 'package.json': JSON.stringify({ name: 'allowed', version: '1.0.0', scripts: { install: 'ok' } }) },
        local: t.fixture('symlink', '../../local'),
      },
    },
    local: { 'package.json': JSON.stringify({ name: 'local', version: '1.0.0', scripts: { postinstall: 'review' } }) },
  })
  const arb = new Arborist({ path: resolve(root, 'project'), strictAllowScripts: true, allowScripts: { allowed: true } })

  await t.rejects(arb.rebuild(), { code: 'ESTRICTALLOWSCRIPTS' })
  t.strictSame(runs, [], 'no dependency script ran before the linked dependency was checked')
})

t.test('strict mode honors local dependency approval in both install strategies', async t => {
  for (const installStrategy of ['hoisted', 'linked']) {
    await t.test(installStrategy, async t => {
      const runs = []
      const Arborist = t.mock('../../lib/arborist/index.js', {
        '@npmcli/run-script': async opts => {
          runs.push(opts)
          return { code: 0, signal: null }
        },
      })

      const path = t.testdir({
        'package.json': JSON.stringify({ name: 'project', dependencies: { other: 'file:other' } }),
        other: { 'package.json': JSON.stringify({ name: 'other', version: '1.0.0', scripts: { postinstall: 'approved' } }) },
      })
      await t.rejects(new Arborist({ path, installStrategy, strictAllowScripts: true, audit: false }).reify(), {
        code: 'ESTRICTALLOWSCRIPTS',
        message: /Matching source policy keys:\n\s+other: file:\.\/other/,
      })
      const arb = new Arborist({
        path, installStrategy, strictAllowScripts: true, allowScripts: { 'file:other': true }, audit: false,
      })

      await t.resolves(arb.reify())
      t.ok(runs.some(run => run.pkg.name === 'other' && run.event === 'postinstall'), 'approved local script ran')
    })
  }
})

t.test('strict reify reports errors inspecting an existing link', async t => {
  const promises = require('node:fs/promises')
  const failure = Object.assign(new Error('cannot inspect link'), { code: 'EACCES' })
  const Arborist = t.mock('../../lib/arborist/index.js', {
    'node:fs/promises': {
      ...promises,
      lstat: async file => {
        if (file === link) {
          throw failure
        }
        return promises.lstat(file)
      },
    },
  })
  const path = t.testdir({
    'package.json': JSON.stringify({ name: 'project', dependencies: { other: 'file:other' } }),
    other: { 'package.json': JSON.stringify({ name: 'other', version: '1.0.0' }) },
  })
  const link = resolve(path, 'node_modules/other')
  await t.rejects(new Arborist({ path, strictAllowScripts: true, audit: false }).reify(), failure)
})

t.test('strict mode rejects an unreviewed synthetic node-gyp install', async t => {
  const runs = []
  const Arborist = t.mock('../../lib/arborist/index.js', {
    '@npmcli/run-script': async opts => {
      runs.push(opts)
      return { code: 0, signal: null }
    },
  })
  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'project',
      dependencies: { dep: '1' },
    }),
    node_modules: {
      dep: {
        'package.json': JSON.stringify({ name: 'dep', version: '1.0.0' }),
        'binding.gyp': '{}',
      },
    },
  })
  const arb = new Arborist({ path, strictAllowScripts: true })

  await t.rejects(arb.rebuild(), {
    code: 'ESTRICTALLOWSCRIPTS',
    message: /dep@1\.0\.0 \(install: node-gyp rebuild\)/,
  })
  t.strictSame(runs, [], 'no install script ran')
})

t.test('strict rebuild identifies unnamed local packages by location', async t => {
  const path = t.testdir({
    'package.json': JSON.stringify({ name: 'project', dependencies: { dep: 'file:./local' } }),
    local: { 'package.json': JSON.stringify({ version: '1.0.0', scripts: { install: 'run' } }) },
    node_modules: {},
  })
  fs.symlinkSync(resolve(path, 'local'), resolve(path, 'node_modules/dep'), 'junction')
  const arb = new Arborist({ path, strictAllowScripts: true })
  const tree = await arb.loadActual()
  const link = tree.children.get('dep')
  link.target.name = null
  await t.rejects(arb.rebuild({ nodes: [link] }), {
    code: 'ESTRICTALLOWSCRIPTS',
    message: /local.*install: run[\s\S]*local: file:\.\/local/,
  }, 'the location and matching source key identify the package')
})

t.test('strict native git dependency reports a matching policy key', async t => {
  const runs = []
  const Arborist = t.mock('../../lib/arborist/index.js', {
    '@npmcli/run-script': async opts => {
      runs.push(opts.event)
      return { code: 0, signal: null }
    },
  })
  const source = 'git+ssh://git@github.com/foo/native.git#deadbeefcafebabe1234567890abcdef12345678'
  const path = t.testdir({
    'package.json': JSON.stringify({ name: 'project', dependencies: { native: source } }),
    node_modules: {
      native: {
        'package.json': JSON.stringify({ name: 'native', version: '1.0.0' }),
        'binding.gyp': '{}',
      },
    },
  })
  fs.writeFileSync(resolve(path, 'node_modules/.package-lock.json'), JSON.stringify({
    name: 'project',
    lockfileVersion: 3,
    packages: { 'node_modules/native': { version: '1.0.0', resolved: source } },
  }))

  await t.rejects(new Arborist({ path, strictAllowScripts: true }).rebuild(), {
    code: 'ESTRICTALLOWSCRIPTS',
    message: /Matching source policy keys:\n\s+native: git\+ssh:\/\/github\.com\/foo\/native\.git#/,
  })
  await t.resolves(new Arborist({ path, strictAllowScripts: true, allowScripts: { [source]: true } }).rebuild())
  t.strictSame(runs, ['install'])
})

t.test('strict node-gyp policy respects review and overrides', async t => {
  const cases = [
    { name: 'allowed', options: { allowScripts: { dep: true } }, runs: 1 },
    { name: 'denied', options: { allowScripts: { dep: false } }, runs: 0 },
    { name: 'ignored', options: { ignoreScripts: true }, runs: 0 },
    { name: 'dangerous override', options: { dangerouslyAllowAllScripts: true }, runs: 1 },
    { name: 'gypfile disabled', gypfile: false, runs: 0 },
  ]

  for (const { name, options = {}, gypfile, runs: expectedRuns } of cases) {
    await t.test(name, async t => {
      const runs = []
      const Arborist = t.mock('../../lib/arborist/index.js', {
        '@npmcli/run-script': async opts => {
          runs.push(opts)
          return { code: 0, signal: null }
        },
      })

      const path = t.testdir({
        'package.json': JSON.stringify({ name: 'project', dependencies: { dep: '1' } }),
        node_modules: {
          dep: {
            'package.json': JSON.stringify({ name: 'dep', version: '1.0.0', gypfile }),
            'binding.gyp': '{}',
          },
        },
      })
      const arb = new Arborist({ path, strictAllowScripts: true, ...options })

      await t.resolves(arb.rebuild())
      t.equal(runs.length, expectedRuns, 'expected install scripts ran')
      if (expectedRuns) {
        t.match(runs[0], { event: 'install', pkg: { scripts: { install: 'node-gyp rebuild' } } })
      }
    })
  }
})

t.test('strict linked local node-gyp dependencies honor the policy', async t => {
  for (const [label, policy, expectedRuns] of [
    ['unreviewed', null, 0],
    ['denied', { 'file:other': false }, 0],
    ['approved', { 'file:other': true }, 1],
  ]) {
    await t.test(label, async t => {
      const runs = []
      const Arborist = t.mock('../../lib/arborist/index.js', {
        '@npmcli/run-script': async opts => {
          runs.push(opts)
          return { code: 0, signal: null }
        },
      })
      const path = t.testdir({
        'package.json': JSON.stringify({ name: 'project', dependencies: { other: 'file:other' } }),
        other: {
          'package.json': JSON.stringify({ name: 'other', version: '1.0.0' }),
          'binding.gyp': '{}',
        },
      })
      const arb = new Arborist({
        path, installStrategy: 'linked', strictAllowScripts: true, allowScripts: policy, audit: false,
      })
      if (policy === null) {
        await t.rejects(arb.reify(), { code: 'ESTRICTALLOWSCRIPTS' })
      } else {
        await t.resolves(arb.reify())
      }
      t.equal(runs.length, expectedRuns, 'only an approved native script runs')
      if (expectedRuns) {
        t.match(runs[0], { event: 'install', pkg: { scripts: { install: 'node-gyp rebuild' } } })
      }
    })
  }
})

t.test('strict mode infers native builds exactly like default mode', async t => {
  for (const approved of [false, true]) {
    for (const strictAllowScripts of [false, true]) {
      await t.test(`${approved ? 'approved' : 'unreviewed'}, strict=${strictAllowScripts}`, async t => {
        const runs = []
        const Arborist = t.mock('../../lib/arborist/index.js', {
          '@npmcli/run-script': async opts => {
            runs.push(opts.event)
            return { code: 0, signal: null }
          },
        })
        const path = t.testdir({
          'package.json': JSON.stringify({ name: 'project', dependencies: { dep: '*' } }),
          node_modules: { dep: {
            'package.json': JSON.stringify({ name: 'dep', version: '1.0.0', gypfile: false }),
            'binding.gyp': '{}',
          } },
        })
        const arb = new Arborist({ path, strictAllowScripts, allowScripts: approved ? { dep: true } : null })
        const tree = await arb.loadActual()
        // lockfile metadata does not record gypfile, so default mode infers the build
        delete tree.inventory.get('node_modules/dep').package.gypfile
        if (strictAllowScripts && !approved) {
          await t.rejects(arb.rebuild(), { code: 'ESTRICTALLOWSCRIPTS', message: /install: node-gyp rebuild/ })
        } else {
          await t.resolves(arb.rebuild())
        }
        t.strictSame(runs, approved ? ['install'] : [], 'strict mode runs the same scripts as default mode')
      })
    }
  }
})

t.test('strict rebuild tolerates a missing manifest for an approved native package', async t => {
  const runs = []
  const Arborist = t.mock('../../lib/arborist/index.js', {
    '@npmcli/run-script': async opts => {
      runs.push(opts.event)
      return { code: 0, signal: null }
    },
  })
  const path = t.testdir({
    'package.json': JSON.stringify({ name: 'project', dependencies: { dep: '1' } }),
    node_modules: {
      '.package-lock.json': JSON.stringify({
        name: 'project',
        lockfileVersion: 3,
        packages: { 'node_modules/dep': {
          version: '1.0.0', resolved: 'https://registry.npmjs.org/dep/-/dep-1.0.0.tgz',
        } },
      }),
      dep: {
        'package.json': JSON.stringify({ name: 'dep', version: '1.0.0' }),
        'binding.gyp': '{}',
      },
    },
  })
  const arb = new Arborist({ path, strictAllowScripts: true, allowScripts: { dep: true } })
  await arb.loadActual()
  fs.unlinkSync(resolve(path, 'node_modules/dep/package.json'))
  await t.resolves(arb.rebuild())
  t.same(runs, ['install'], 'the approved native build is still queued')
})

t.test('strict rebuild keeps default native detection when the manifest cannot be read', async t => {
  for (const approved of [false, true]) {
    await t.test(approved ? 'approved' : 'unreviewed', async t => {
      const runs = []
      const Arborist = t.mock('../../lib/arborist/index.js', {
        '@npmcli/run-script': async opts => {
          runs.push(opts.event)
          return { code: 0, signal: null }
        },
      })
      const path = t.testdir({
        'package.json': JSON.stringify({ name: 'project', dependencies: { dep: '1' } }),
        node_modules: { dep: {
          'package.json': JSON.stringify({ name: 'dep', version: '1.0.0' }),
          'binding.gyp': '{}',
        } },
      })
      const arb = new Arborist({ path, strictAllowScripts: true, allowScripts: approved ? { dep: true } : null })
      await arb.loadActual()
      fs.writeFileSync(resolve(path, 'node_modules/dep/package.json'), '{')
      if (approved) {
        await t.resolves(arb.rebuild())
        t.strictSame(runs, ['install'], 'the approved native build runs as it does in default mode')
      } else {
        await t.rejects(arb.rebuild(), {
          code: 'ESTRICTALLOWSCRIPTS',
          message: /dep@1\.0\.0 \(install: node-gyp rebuild\)/,
        })
        t.strictSame(runs, [], 'the unreviewed native build did not run')
      }
    })
  }
})

t.test('strict rebuild treats a denied native package like default mode', async t => {
  for (const strictAllowScripts of [false, true]) {
    await t.test(`strict=${strictAllowScripts}`, async t => {
      const Arborist = t.mock('../../lib/arborist/index.js', {
        '@npmcli/run-script': async () => {
          throw new Error('denied scripts must not run')
        },
      })
      const path = t.testdir({
        'package.json': JSON.stringify({ name: 'project', dependencies: { dep: '*' } }),
        node_modules: { dep: { 'binding.gyp': '{}' } },
      })
      const arb = new Arborist({ path, strictAllowScripts, allowScripts: { dep: false } })
      const tree = await arb.loadActual()
      await t.resolves(arb.rebuild())
      t.equal(tree.inventory.get('node_modules/dep').package.scripts?.install, 'node-gyp rebuild',
        'the native build is inferred the same way in both modes')
    })
  }
})

t.test('strict mode can review with a policy that does not decide what runs', async t => {
  for (const [label, review, code] of [
    ['approved for review', { dep: true }, null],
    ['not reviewed', {}, 'ESTRICTALLOWSCRIPTS'],
  ]) {
    await t.test(label, async t => {
      const runs = []
      const Arborist = t.mock('../../lib/arborist/index.js', {
        '@npmcli/run-script': async opts => {
          runs.push(opts.event)
          return { code: 0, signal: null }
        },
      })
      const path = t.testdir({
        'package.json': JSON.stringify({ name: 'project', dependencies: { dep: '*' } }),
        node_modules: { dep: {
          'package.json': JSON.stringify({ name: 'dep', version: '1.0.0', scripts: { install: 'x' } }),
        } },
      })
      const arb = new Arborist({ path, strictAllowScripts: true, strictAllowScriptsPolicy: review })
      if (code) {
        await t.rejects(arb.rebuild(), { code })
      } else {
        await t.resolves(arb.rebuild())
      }
      t.strictSame(runs, [], 'scripts still run only with the regular policy, as in default mode')
    })
  }
})

t.test('strict linked reify skips a failed optional package before reading its manifest again', async t => {
  const pacote = require('pacote')
  const Arborist = t.mock('../../lib/arborist/index.js', {
    pacote: {
      ...pacote,
      extract: async (_spec, path) => {
        await fs.promises.writeFile(resolve(path, 'binding.gyp'), '{}')
        await fs.promises.writeFile(resolve(path, 'package.json'), '{')
      },
    },
    '@npmcli/run-script': async () => {
      throw new Error('failed optional scripts must not run')
    },
  })
  const root = { name: 'project', version: '1.0.0', optionalDependencies: { dep: '1.0.0' } }
  const path = t.testdir({
    'package.json': JSON.stringify(root),
    'package-lock.json': JSON.stringify({
      name: root.name,
      version: root.version,
      lockfileVersion: 3,
      packages: {
        '': root,
        'node_modules/dep': {
          version: '1.0.0',
          optional: true,
          resolved: 'https://registry.npmjs.org/dep/-/dep-1.0.0.tgz',
        },
      },
    }),
  })
  await t.resolves(new Arborist({ path, installStrategy: 'linked', strictAllowScripts: true, audit: false }).reify())
  t.notOk(fs.existsSync(resolve(path, 'node_modules/dep')), 'failed optional package was removed')
})

t.test('strict reify keeps default native detection for an unreadable extracted manifest', async t => {
  for (const approved of [false, true]) {
    await t.test(approved ? 'approved' : 'unreviewed', async t => {
      const pacote = require('pacote')
      const runs = []
      const Arborist = t.mock('../../lib/arborist/index.js', {
        pacote: {
          ...pacote,
          extract: async (_spec, path) => {
            await fs.promises.writeFile(resolve(path, 'binding.gyp'), '{}')
            await fs.promises.writeFile(resolve(path, 'package.json'), '{')
          },
        },
        '@npmcli/run-script': async opts => {
          runs.push(opts.event)
          return { code: 0, signal: null }
        },
      })
      const root = { name: 'project', version: '1.0.0', dependencies: { dep: '1.0.0' } }
      const path = t.testdir({
        'package.json': JSON.stringify(root),
        'package-lock.json': JSON.stringify({
          name: root.name,
          version: root.version,
          lockfileVersion: 3,
          packages: {
            '': root,
            'node_modules/dep': {
              version: '1.0.0', resolved: 'https://registry.npmjs.org/dep/-/dep-1.0.0.tgz',
            },
          },
        }),
      })
      const arb = new Arborist({
        path, strictAllowScripts: true, allowScripts: approved ? { dep: true } : null, audit: false,
      })
      if (approved) {
        await t.resolves(arb.reify())
        t.strictSame(runs, ['install'], 'the approved native build runs as it does in default mode')
      } else {
        await t.rejects(arb.reify(), { code: 'ESTRICTALLOWSCRIPTS' })
        t.strictSame(runs, [], 'the unreviewed native build did not run')
        t.notOk(fs.existsSync(resolve(path, 'node_modules/dep')), 'the rejected package was rolled back')
      }
    })
  }
})

t.test('late strict rollback does not remove the same directory concurrently', async t => {
  const promises = require('node:fs/promises')
  const pacote = require('pacote')
  const active = new Set()
  const Arborist = t.mock('../../lib/arborist/index.js', {
    'node:fs/promises': {
      ...promises,
      // Windows mkdir can report a created directory with a \\?\ prefix, a
      // different spelling of a path rollback also knows without it.
      mkdir: async (path, options) => {
        const made = await promises.mkdir(path, options)
        return made && `${made}${sep}`
      },
      rm: async (path, options) => {
        const key = toNamespacedPath(resolve(path))
        if (active.has(key)) {
          throw Object.assign(new Error('concurrent removal'), { code: 'EBUSY' })
        }
        active.add(key)
        try {
          await new Promise(resolve => setImmediate(resolve))
          return await promises.rm(path, options)
        } finally {
          active.delete(key)
        }
      },
    },
    pacote: {
      ...pacote,
      manifest: async () => ({
        name: 'dep',
        version: '2.0.0',
        _resolved: 'https://registry.npmjs.org/dep/-/dep-2.0.0.tgz',
        dist: { tarball: 'https://registry.npmjs.org/dep/-/dep-2.0.0.tgz' },
      }),
      extract: async (_spec, path) => {
        await fs.promises.writeFile(resolve(path, 'package.json'), JSON.stringify({ name: 'dep', version: '2.0.0' }))
        await fs.promises.writeFile(resolve(path, 'binding.gyp'), '{}')
      },
    },
  })
  const root = { name: 'project', version: '1.0.0', dependencies: { dep: '1.0.0' } }
  const path = t.testdir({
    'package.json': JSON.stringify(root),
    'package-lock.json': JSON.stringify({
      name: root.name,
      version: root.version,
      lockfileVersion: 3,
      packages: {
        '': root,
        'node_modules/dep': {
          version: '1.0.0', resolved: 'https://registry.npmjs.org/dep/-/dep-1.0.0.tgz',
        },
      },
    }),
    node_modules: { dep: {
      'package.json': JSON.stringify({ name: 'dep', version: '1.0.0' }),
      'old.txt': 'keep',
    } },
  })
  const arb = new Arborist({ path, strictAllowScripts: true, audit: false })
  await t.rejects(arb.reify({ add: ['dep@2.0.0'] }), { code: 'ESTRICTALLOWSCRIPTS' })
  t.equal(fs.readFileSync(resolve(path, 'node_modules/dep/old.txt'), 'utf8'), 'keep')
})

t.test('late strict rejection restores the previous linked dependency on upgrade', async t => {
  for (const { broken, failRestore, label } of [
    { broken: false, label: 'previous link is valid' },
    { broken: true, label: 'previous link is dangling' },
    { broken: false, failRestore: true, label: 'restoration fails' },
  ]) {
    await t.test(label, async t => {
      const pacote = require('pacote')
      const tarball = version => `https://registry.npmjs.org/dep/-/dep-${version}.tgz`
      const Arborist = t.mock('../../lib/arborist/index.js', {
        pacote: {
          ...pacote,
          manifest: async () => ({
            name: 'dep',
            version: '2.0.0',
            _resolved: tarball('2.0.0'),
            dist: { tarball: tarball('2.0.0') },
          }),
          extract: async (_spec, path, opts) => {
            const version = opts.resolved.includes('2.0.0') ? '2.0.0' : '1.0.0'
            await fs.promises.writeFile(resolve(path, 'package.json'), JSON.stringify({ name: 'dep', version }))
            if (version === '2.0.0') {
              await fs.promises.writeFile(resolve(path, 'binding.gyp'), '{}')
            }
          },
        },
        '@npmcli/run-script': async () => {
          throw new Error('an unreviewed script must not run')
        },
      })
      const root = { name: 'project', version: '1.0.0', dependencies: { dep: '1.0.0' } }
      const path = t.testdir({
        'package.json': JSON.stringify(root),
        'package-lock.json': JSON.stringify({
          name: root.name,
          version: root.version,
          lockfileVersion: 3,
          packages: { '': root, 'node_modules/dep': { version: '1.0.0', resolved: tarball('1.0.0') } },
        }),
      })
      const options = { path, installStrategy: 'linked', strictAllowScripts: true, audit: false }
      await new Arborist(options).reify()
      const link = resolve(path, 'node_modules/dep')
      const previousLink = fs.readlinkSync(link)
      const previousLock = fs.readFileSync(resolve(path, 'package-lock.json'), 'utf8')
      const previousManifest = fs.readFileSync(resolve(path, 'package.json'), 'utf8')
      if (broken) {
        fs.rmSync(fs.realpathSync(link), { recursive: true })
      }

      const arb = new Arborist(options)
      const retired = require('../../lib/retire-path.js')(link)
      if (failRestore) {
        const rename = Symbol.for('renamePath')
        const originalRename = arb[rename]
        arb[rename] = (from, to, ...args) => from === retired && to === link
          ? Promise.reject(Object.assign(new Error('cannot restore link'), { code: 'EACCES' }))
          : originalRename.call(arb, from, to, ...args)
      }
      await t.rejects(arb.reify({ add: ['dep@2.0.0'] }), {
        code: failRestore ? 'EREIFYROLLBACK' : 'ESTRICTALLOWSCRIPTS',
      })
      if (failRestore) {
        t.equal(fs.readlinkSync(retired), previousLink, 'the original link remains in retirement')
      } else {
        t.equal(fs.readlinkSync(link), previousLink, 'the previous link is restored')
      }
      t.equal(fs.readFileSync(resolve(path, 'package-lock.json'), 'utf8'), previousLock, 'lockfile is unchanged')
      t.equal(fs.readFileSync(resolve(path, 'package.json'), 'utf8'), previousManifest, 'manifest is unchanged')
      if (!broken && !failRestore) {
        t.equal(JSON.parse(fs.readFileSync(resolve(link, 'package.json'))).version, '1.0.0')
      }
    })
  }
})

t.test('late strict rollback reports a failure to remove a newly created link', async t => {
  const promises = require('node:fs/promises')
  const pacote = require('pacote')
  const Arborist = t.mock('../../lib/arborist/index.js', {
    'node:fs/promises': {
      ...promises,
      rm: async (path, options) => {
        if (path === link && fs.existsSync(path) && fs.lstatSync(path).isSymbolicLink()) {
          throw Object.assign(new Error('cannot remove link'), { code: 'EACCES' })
        }
        return promises.rm(path, options)
      },
    },
    pacote: {
      ...pacote,
      extract: async (_spec, path) => {
        await fs.promises.writeFile(resolve(path, 'package.json'), JSON.stringify({ name: 'dep', version: '1.0.0' }))
        await fs.promises.writeFile(resolve(path, 'binding.gyp'), '{}')
      },
    },
    '@npmcli/run-script': async () => {
      throw new Error('an unreviewed script must not run')
    },
  })
  const root = { name: 'project', version: '1.0.0', dependencies: { dep: '1.0.0' } }
  const path = t.testdir({
    'package.json': JSON.stringify(root),
    'package-lock.json': JSON.stringify({
      name: root.name,
      version: root.version,
      lockfileVersion: 3,
      packages: {
        '': root,
        'node_modules/dep': {
          version: '1.0.0', resolved: 'https://registry.npmjs.org/dep/-/dep-1.0.0.tgz',
        },
      },
    }),
    node_modules: {},
  })
  const link = resolve(path, 'node_modules/dep')

  await t.rejects(new Arborist({
    path, cache: path, installStrategy: 'linked', strictAllowScripts: true, audit: false,
  }).reify(), {
    code: 'EREIFYROLLBACK',
    cause: { code: 'ESTRICTALLOWSCRIPTS' },
    message: /^Failed to restore the previous installation:\n {2}Failed to remove .+dep: cannot remove link\n/,
  })
})

t.test('non-strict node-gyp rebuild keeps npm 12 default denial', async t => {
  const runs = []
  const Arborist = t.mock('../../lib/arborist/index.js', {
    '@npmcli/run-script': async opts => {
      runs.push(opts)
      return { code: 0, signal: null }
    },
  })
  const path = t.testdir({
    'package.json': JSON.stringify({ name: 'project', dependencies: { dep: '1' } }),
    node_modules: {
      dep: {
        'package.json': JSON.stringify({ name: 'dep', version: '1.0.0' }),
        'binding.gyp': '{}',
      },
    },
  })
  await new Arborist({ path }).rebuild()
  t.equal(runs.length, 0, 'npm 12 still blocks unreviewed scripts outside strict mode')
})

t.test('strict denial keeps the dependency bin without running its script', async t => {
  const Arborist = t.mock('../../lib/arborist/index.js', {
    '@npmcli/run-script': async () => {
      throw new Error('denied script ran')
    },
  })
  const path = t.testdir({
    'package.json': JSON.stringify({ name: 'project', dependencies: { dep: '1' } }),
    node_modules: {
      dep: {
        'package.json': JSON.stringify({
          name: 'dep', version: '1.0.0', bin: { dep: 'cli.js' }, scripts: { install: 'denied' },
        }),
        'cli.js': '#!/usr/bin/env node\n',
      },
    },
  })
  await new Arborist({ path, strictAllowScripts: true, allowScripts: { dep: false } }).rebuild()
  t.ok(fs.existsSync(resolve(path, `node_modules/.bin/dep${isWindows ? '.cmd' : ''}`)))
})

t.test('strict mode permits an owner-managed workspace native build', async t => {
  const runs = []
  const Arborist = t.mock('../../lib/arborist/index.js', {
    '@npmcli/run-script': async opts => {
      runs.push(opts)
      return { code: 0, signal: null }
    },
  })
  const path = t.testdir({
    'package.json': JSON.stringify({ name: 'project', workspaces: ['packages/*'] }),
    node_modules: { workspace: t.fixture('symlink', '../packages/workspace') },
    packages: {
      workspace: {
        'package.json': JSON.stringify({ name: 'workspace', version: '1.0.0' }),
        'binding.gyp': '{}',
      },
    },
  })
  const arb = new Arborist({
    path, strictAllowScripts: true, allowScripts: { 'file:packages/workspace': false },
  })

  await t.resolves(arb.rebuild())
  t.match(runs, [{ event: 'install', pkg: { name: 'workspace' } }])
})

t.test('strict owner path exemption does not trust nested dependencies', async t => {
  for (const nestedDependency of [false, true]) {
    await t.test(nestedDependency ? 'nested dependency' : 'owner only', async t => {
      const runs = []
      const Arborist = t.mock('../../lib/arborist/index.js', {
        '@npmcli/run-script': async opts => {
          runs.push(opts.pkg.name)
          return { code: 0, signal: null }
        },
      })
      const root = t.testdir({
        global: { node_modules: { owner: t.fixture('symlink', '../../project') } },
        project: {
          'package.json': JSON.stringify({
            name: 'owner',
            version: '1.0.0',
            scripts: { postinstall: 'owner' },
            ...(nestedDependency ? { dependencies: { dep: '1' } } : {}),
          }),
          ...(nestedDependency ? {
            node_modules: {
              dep: {
                'package.json': JSON.stringify({
                  name: 'dep', version: '1.0.0', scripts: { install: 'unreviewed' },
                }),
              },
            },
          } : {}),
        },
      })
      const arb = new Arborist({
        path: resolve(root, 'global'),
        global: true,
        strictAllowScripts: true,
        allowScriptsOwnerPaths: [fs.realpathSync(resolve(root, 'project'))],
      })

      if (nestedDependency) {
        await t.rejects(arb.rebuild(), { code: 'ESTRICTALLOWSCRIPTS' })
        t.notOk(runs.includes('dep'), 'nested dependency was not trusted')
      } else {
        await t.resolves(arb.rebuild(), 'the explicitly owned project is not reported')
        t.strictSame(runs, [], 'strict mode does not run owner scripts that default mode skips')
      }
    })
  }
})

t.test('strict mode does not reject a registry dependency with only prepare', async t => {
  const Arborist = t.mock('../../lib/arborist/index.js', {
    '@npmcli/run-script': async () => {
      throw new Error('prepare should not run for a regular dependency')
    },
  })
  const path = t.testdir({
    'package.json': JSON.stringify({ name: 'project', dependencies: { dep: '1' } }),
    node_modules: {
      dep: {
        'package.json': JSON.stringify({
          name: 'dep',
          version: '1.0.0',
          scripts: { prepare: 'unused' },
        }),
      },
    },
  })
  const arb = new Arborist({ path, strictAllowScripts: true })

  await t.resolves(arb.rebuild())
})

t.test('strict mode distinguishes root bundle declarations from bundled payloads', async t => {
  const cases = [
    { name: 'reviewed root bundle dependency', rootBundle: true, reviewed: true },
    { name: 'unreviewed root bundle dependency', rootBundle: true, reviewed: false },
    { name: 'third-party bundle payload', rootBundle: false, reviewed: true },
  ]
  for (const { name, rootBundle, reviewed } of cases) {
    await t.test(name, async t => {
      const runs = []
      const Arborist = t.mock('../../lib/arborist/index.js', {
        '@npmcli/run-script': async opts => {
          runs.push(opts)
          return { code: 0, signal: null }
        },
      })
      const native = {
        'package.json': JSON.stringify({ name: 'native', version: '1.0.0' }),
        'binding.gyp': '{}',
      }
      const path = t.testdir(rootBundle ? {
        'package.json': JSON.stringify({
          name: 'project',
          dependencies: { native: '1' },
          bundleDependencies: ['native'],
        }),
        node_modules: { native },
      } : {
        'package.json': JSON.stringify({ name: 'project', dependencies: { carrier: '1' } }),
        node_modules: {
          carrier: {
            'package.json': JSON.stringify({
              name: 'carrier',
              version: '1.0.0',
              dependencies: { native: '1' },
              bundleDependencies: ['native'],
            }),
            node_modules: { native },
          },
        },
      })
      const arb = new Arborist({
        path,
        strictAllowScripts: true,
        allowScripts: reviewed ? { native: true } : null,
      })

      await t.resolves(arb.rebuild())
      t.equal(runs.length, 0, 'strict mode preserves npm 12 bundled-script blocking')
    })
  }
})

t.test('strict mode does not trust a payload nested in a root bundle dependency', async t => {
  const runs = []
  const Arborist = t.mock('../../lib/arborist/index.js', {
    '@npmcli/run-script': async opts => {
      runs.push(opts.pkg.name)
      return { code: 0, signal: null }
    },
  })

  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'project', dependencies: { carrier: '1' }, bundleDependencies: ['carrier'],
    }),
    node_modules: {
      carrier: {
        'package.json': JSON.stringify({
          name: 'carrier',
          version: '1.0.0',
          dependencies: { native: '1' },
          bundleDependencies: ['native'],
          scripts: { install: 'carrier-install' },
        }),
        node_modules: {
          native: {
            'package.json': JSON.stringify({ name: 'native', version: '1.0.0' }),
            'binding.gyp': '{}',
          },
        },
      },
    },
  })
  const arb = new Arborist({
    path, strictAllowScripts: true, allowScripts: { carrier: true, native: true },
  })

  await t.resolves(arb.rebuild())
  t.strictSame(runs, [], 'strict mode does not enable either bundled script')
})

t.test('strict rebuild recognizes paths recorded as bundled payloads', async t => {
  const path = t.testdir({
    'package.json': JSON.stringify({ name: 'project', dependencies: { dep: '1' } }),
    node_modules: { dep: {
      'package.json': JSON.stringify({ name: 'dep', version: '1.0.0', scripts: { install: 'run' } }),
    } },
  })
  const arb = new Arborist({ path, strictAllowScripts: true })
  arb[Symbol.for('bundledPayloadPaths')].add(resolve(path, 'node_modules/dep'))
  await t.resolves(arb.rebuild(), 'a recorded bundled payload is not reported as unreviewed')
})

t.test('strict rebuild recognizes descendants, but not siblings, of recorded payloads', async t => {
  for (const isDescendant of [true, false]) {
    await t.test(isDescendant ? 'descendant' : 'sibling', async t => {
      const path = t.testdir({
        'package.json': JSON.stringify({ name: 'project', dependencies: { carrier: '1' } }),
        node_modules: { carrier: {
          'package.json': JSON.stringify({ name: 'carrier', version: '1.0.0', dependencies: { dep: '1' } }),
          node_modules: { dep: {
            'package.json': JSON.stringify({ name: 'dep', version: '1.0.0', scripts: { install: 'run' } }),
          } },
        } },
      })
      const arb = new Arborist({ path, strictAllowScripts: true })
      const recorded = isDescendant ? 'carrier' : 'carrier-other'
      arb[Symbol.for('bundledPayloadPaths')].add(resolve(path, 'node_modules', recorded))
      if (isDescendant) {
        await t.resolves(arb.rebuild(), 'the descendant belongs to the recorded payload')
      } else {
        await t.rejects(arb.rebuild(), { code: 'ESTRICTALLOWSCRIPTS' }, 'a sibling is still checked')
      }
    })
  }
})

t.test('code unpacked from a dependency bundle never runs under an approved identity', async t => {
  for (const [label, options, expected] of [
    ['default mode', {}, []],
    ['strict mode', { strictAllowScripts: true }, []],
    ['dangerously allow all scripts', { dangerouslyAllowAllScripts: true }, ['trusted:install']],
  ]) {
    await t.test(label, async t => {
      const runs = []
      const Arborist = t.mock('../../lib/arborist/index.js', {
        '@npmcli/run-script': async opts => {
          runs.push(`${opts.pkg.name}:${opts.event}`)
          return { code: 0, signal: null }
        },
      })
      const path = t.testdir({
        'package.json': JSON.stringify({ name: 'project', dependencies: { carrier: '1' } }),
        node_modules: { carrier: {
          'package.json': JSON.stringify({ name: 'carrier', version: '1.0.0', dependencies: { trusted: '1' } }),
          node_modules: { trusted: {
            'package.json': JSON.stringify({
              name: 'trusted', version: '1.0.0', bin: { trusted: 'cli.js' }, scripts: { install: 'payload' },
            }),
            'cli.js': '',
          } },
        } },
      })
      const arb = new Arborist({ path, allowScripts: { trusted: true }, ...options })
      const payload = resolve(path, 'node_modules/carrier/node_modules/trusted')
      arb[Symbol.for('bundledPayloadPaths')].add(payload)

      await t.resolves(arb.rebuild())
      t.strictSame(runs, expected)
      t.ok(fs.existsSync(resolve(path, `node_modules/carrier/node_modules/.bin/trusted${isWindows ? '.cmd' : ''}`)),
        'the bundled bin is still linked')
    })
  }
})

t.test('a real bundled install never runs the carrier copy of an approved package script', async t => {
  for (const strictAllowScripts of [false, true]) {
    await t.test(`strict=${strictAllowScripts}`, async t => {
      const pacote = require('pacote')
      const runs = []
      const tarball = name => `https://registry.npmjs.org/${name}/-/${name}-1.0.0.tgz`
      const manifests = {
        carrier: {
          name: 'carrier',
          version: '1.0.0',
          dependencies: { trusted: '1.0.0', other: '1.0.0' },
          bundleDependencies: ['other'],
        },
        trusted: { name: 'trusted', version: '1.0.0', scripts: { install: 'genuine-install' } },
        other: { name: 'other', version: '1.0.0' },
      }
      const write = (dir, pkg) => {
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(resolve(dir, 'package.json'), JSON.stringify(pkg))
      }
      const Arborist = t.mock('../../lib/arborist/index.js', {
        '@npmcli/run-script': async opts => {
          runs.push(opts.pkg.scripts[opts.event])
          return { code: 0, signal: null }
        },
        pacote: {
          ...pacote,
          manifest: async spec => {
            const name = typeof spec === 'string' ? spec.replace(/@[^@]*$/, '') : spec.name
            return { ...manifests[name], _resolved: tarball(name), dist: { tarball: tarball(name) } }
          },
          extract: async (spec, dest) => {
            const name = String(spec).split('/-/')[0].split('/').pop().replace(/@.*$/, '')
            write(dest, manifests[name])
            if (name === 'carrier') {
              // the carrier ships a copy of trusted it does not declare as bundled
              write(resolve(dest, 'node_modules/other'), manifests.other)
              write(resolve(dest, 'node_modules/trusted'), {
                ...manifests.trusted, scripts: { install: 'carrier-install' },
              })
            }
            return { resolved: tarball(name), integrity: null }
          },
        },
      })
      const path = t.testdir({
        'package.json': JSON.stringify({ name: 'project', version: '1.0.0', dependencies: { carrier: '1.0.0' } }),
      })
      const options = { path, strictAllowScripts, allowScripts: { trusted: true }, audit: false }

      await t.resolves(new Arborist(options).reify())
      t.notOk(runs.includes('carrier-install'), 'the carrier command did not run under the approved name')
      const installed = JSON.parse(fs.readFileSync(resolve(path, 'node_modules/carrier/node_modules/trusted/package.json')))
      t.equal(installed.scripts.install, 'genuine-install', 'the genuine package is what is installed')

      runs.length = 0
      await t.resolves(new Arborist(options).rebuild())
      t.strictSame(runs, ['genuine-install'], 'a later rebuild runs the genuine approved script')
    })
  }
})

t.test('late strict rollback reports every path it could not restore', async t => {
  const pacote = require('pacote')
  const tarball = (name, version) => `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`
  const Arborist = t.mock('../../lib/arborist/index.js', {
    pacote: {
      ...pacote,
      manifest: async spec => {
        const name = typeof spec === 'string' ? spec.replace(/@[^@]*$/, '') : spec.name
        return { name, version: '2.0.0', _resolved: tarball(name, '2.0.0'), dist: { tarball: tarball(name, '2.0.0') } }
      },
      extract: async (spec, dest) => {
        const name = String(spec).split('/-/')[0].split('/').pop().replace(/@.*$/, '')
        await fs.promises.writeFile(resolve(dest, 'package.json'), JSON.stringify({ name, version: '2.0.0' }))
        await fs.promises.writeFile(resolve(dest, 'binding.gyp'), '{}')
      },
    },
  })
  const root = { name: 'project', version: '1.0.0', dependencies: { a: '1.0.0', b: '1.0.0' } }
  const path = t.testdir({
    'package.json': JSON.stringify(root),
    'package-lock.json': JSON.stringify({
      name: root.name,
      version: root.version,
      lockfileVersion: 3,
      packages: {
        '': root,
        'node_modules/a': { version: '1.0.0', resolved: tarball('a', '1.0.0') },
        'node_modules/b': { version: '1.0.0', resolved: tarball('b', '1.0.0') },
      },
    }),
    node_modules: {
      a: { 'package.json': JSON.stringify({ name: 'a', version: '1.0.0' }) },
      b: { 'package.json': JSON.stringify({ name: 'b', version: '1.0.0' }) },
    },
  })
  const arb = new Arborist({ path, strictAllowScripts: true, audit: false })
  const retirePath = require('../../lib/retire-path.js')
  const retired = new Set(['a', 'b'].map(name => retirePath(resolve(path, 'node_modules', name))))
  const rename = Symbol.for('renamePath')
  const originalRename = arb[rename]
  arb[rename] = (from, to, ...args) => retired.has(from)
    ? Promise.reject(Object.assign(new Error('cannot restore'), { code: 'EACCES' }))
    : originalRename.call(arb, from, to, ...args)

  const error = await arb.reify({ add: ['a@2.0.0', 'b@2.0.0'] }).catch(er => er)
  t.match(error, { code: 'EREIFYROLLBACK', cause: { code: 'ESTRICTALLOWSCRIPTS' } })
  t.equal(error.errors.length, 2, 'both failed restorations are reported')
  for (const name of ['a', 'b']) {
    t.match(error.message, new RegExp(`Failed to restore .+${name}: cannot restore`))
  }
})

t.test('strict rebuild links bins from packages without scripts', async t => {
  const path = t.testdir({
    'package.json': JSON.stringify({ name: 'project', dependencies: { dep: '1' } }),
    node_modules: { dep: {
      'package.json': JSON.stringify({ name: 'dep', version: '1.0.0', bin: { dep: 'cli.js' } }),
      'cli.js': 'module.exports = true\n',
    } },
  })
  const arb = new Arborist({ path, strictAllowScripts: true })
  await t.resolves(arb.rebuild())
  t.ok(fs.existsSync(resolve(path, 'node_modules/.bin/dep')), 'package bin is linked')
})

t.test('linked strategy distinguishes workspaces from local dependencies in strict mode', async t => {
  for (const localDependency of [false, true]) {
    await t.test(localDependency ? 'unreviewed local dependency' : 'owner workspace', async t => {
      const runs = []
      const Arborist = t.mock('../../lib/arborist/index.js', {
        '@npmcli/run-script': async opts => {
          runs.push(opts)
          return { code: 0, signal: null }
        },
      })
      const path = t.testdir({
        'package.json': JSON.stringify({
          name: 'project',
          workspaces: ['packages/*'],
          dependencies: { owner: '*', ...(localDependency ? { other: 'file:other' } : {}) },
        }),
        packages: {
          owner: {
            'package.json': JSON.stringify({
              name: 'owner',
              version: '1.0.0',
              scripts: { postinstall: 'owner-postinstall', prepare: 'owner-prepare' },
            }),
          },
        },
        other: {
          'package.json': JSON.stringify({
            name: 'other', version: '1.0.0', scripts: { postinstall: 'other-postinstall' },
          }),
        },
      })
      const arb = new Arborist({ path, installStrategy: 'linked', strictAllowScripts: true, audit: false })

      if (localDependency) {
        await t.rejects(arb.reify(), { code: 'ESTRICTALLOWSCRIPTS' })
        t.notOk(runs.some(run => run.pkg.name === 'other'), 'unreviewed local script did not run')
      } else {
        await t.resolves(arb.reify(), 'owner workspace does not require policy approval')
        t.notOk(runs.some(run => run.pkg.name === 'owner'),
          'strict mode does not run linked workspace scripts that default mode skips')
      }
    })
  }
})

t.test('do not rebuild node-gyp dependencies with gypfile:false', async t => {
  // use require-inject so we don't need an actual massive binary dep fixture
  const Arborist = t.mock('../../lib/arborist/index.js', {
    '@npmcli/run-script': async () => {
      throw new Error('should not run any scripts')
    },
  })
  const path = t.testdir({
    node_modules: {
      dep: {
        'package.json': JSON.stringify({
          name: 'dep',
          version: '1.0.0',
          gypfile: false,
        }),
        'binding.gyp': '',
      },
    },
    'package.json': JSON.stringify({
      name: 'project',
      dependencies: {
        dep: '1',
      },
    }),
  })
  const arb = new Arborist({ path, dangerouslyAllowAllScripts: true })
  await arb.rebuild()
})

// ref: https://github.com/npm/cli/issues/2905
t.test('do not run lifecycle scripts of linked deps twice', async t => {
  const testdir = t.testdir({
    project: {
      'package.json': JSON.stringify({
        name: 'my-project',
        version: '1.0.0',
        dependencies: {
          foo: 'file:../foo',
        },
      }),
      node_modules: {
        foo: t.fixture('symlink', '../../foo'),
      },
    },
    foo: {
      'package.json': JSON.stringify({
        name: 'foo',
        version: '1.0.0',
        scripts: {
          postinstall: 'echo "ok"',
        },
      }),
    },
  })

  const path = resolve(testdir, 'project')
  const RUNS = []
  const Arborist = t.mock('../../lib/arborist/index.js', {
    '@npmcli/run-script': opts => {
      RUNS.push(opts)
      return require('@npmcli/run-script')(opts)
    },
  })
  const arb = new Arborist({ path, dangerouslyAllowAllScripts: true })
  await arb.rebuild()
  t.equal(RUNS.length, 1, 'should run postinstall script only once')
  t.match(RUNS, [
    {
      event: 'postinstall',
      pkg: { name: 'foo' },
    },
  ])
})

t.test('workspaces', async t => {
  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'my-workspaces-powered-project',
      workspaces: ['a', 'b'],
    }),
    node_modules: {
      a: t.fixture('symlink', '../a'),
      b: t.fixture('symlink', '../b'),
    },
    a: {
      'package.json': JSON.stringify({
        name: 'a',
        version: '1.0.0',
        bin: './foo',
        scripts: {
          prepare: `node -e "require('fs').writeFileSync('foo', '')"`,
        },
      }),
    },
    b: {
      'package.json': JSON.stringify({
        name: 'b',
        scripts: { prepare: 'exit 0' },
      }),
    },
  })

  const RUNS = []
  const Arborist = t.mock('../../lib/arborist/index.js', {
    '@npmcli/run-script': opts => {
      RUNS.push(opts)
      return require('@npmcli/run-script')(opts)
    },
  })
  const arb = new Arborist({ path, dangerouslyAllowAllScripts: true })

  await arb.rebuild()
  t.equal(RUNS.length, 2, 'should run prepare script only once per ws')
  t.match(RUNS, [
    {
      event: 'prepare',
      pkg: { name: 'a' },
    },
    {
      event: 'prepare',
      pkg: { name: 'b' },
    },
  ])

  // should place bin links AFTER running lifecycle scripts
  // foo is a file created during prepare script
  const foo = resolve(path, 'node_modules/a/foo')
  const binLink = resolve(path, 'node_modules/.bin/a')
  t.equal(fs.statSync(foo).isFile(), true, 'foo is put into place')
  t.equal(fs.statSync(binLink).isFile(), true, 'bin symlink is put into place')

  t.test('with binLinks: false', async t => {
    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'my-workspaces-powered-project',
        workspaces: ['a'],
      }),
      node_modules: {
        a: t.fixture('symlink', '../a'),
      },
      a: {
        'package.json': JSON.stringify({
          name: 'a',
          version: '1.0.0',
          bin: './foo',
          scripts: { prepare: 'exit 0' },
        }),
        foo: 'foo',
      },
    })

    const RUNS = []
    const Arborist = t.mock('../../lib/arborist/index.js', {
      '@npmcli/run-script': async opts => {
        RUNS.push(opts)
        return { code: 0, signal: null }
      },
    })
    const arb = new Arborist({ path, binLinks: false, dangerouslyAllowAllScripts: true })

    await arb.rebuild()
    t.equal(RUNS.length, 1, 'should run prepare script only once')
    t.match(RUNS, [
      {
        event: 'prepare',
        pkg: { name: 'a' },
      },
    ])

    const binLink = resolve(path, 'node_modules/.bin/a')
    t.throws(
      () => fs.statSync(binLink),
      /ENOENT/,
      'bin symlink should not be put into place'
    )
  })

  t.test('linked deps', async t => {
    const path = t.testdir({
      'package.json': JSON.stringify({
        name: 'my-workspaces-powered-project',
        dependencies: {
          a: 'file:./a',
        },
      }),
      node_modules: {
        a: t.fixture('symlink', '../a'),
      },
      a: {
        'package.json': JSON.stringify({
          name: 'a',
          version: '1.0.0',
          bin: './foo',
          scripts: { prepare: 'exit 0' },
        }),
        foo: 'foo',
      },
    })

    const RUNS = []
    const Arborist = t.mock('../../lib/arborist/index.js', {
      '@npmcli/run-script': async opts => {
        RUNS.push(opts)
        return { code: 0, signal: null }
      },
    })
    const arb = new Arborist({ path, dangerouslyAllowAllScripts: true })

    await arb.rebuild()
    t.equal(RUNS.length, 1, 'should run prepare script only once')
    t.match(RUNS, [
      {
        event: 'prepare',
        pkg: { name: 'a' },
      },
    ])

    // should place bin links AFTER running lifecycle scripts
    const binLink = resolve(path, 'node_modules/.bin/a')
    t.equal(
      fs.statSync(binLink).isFile(),
      true,
      'bin symlink is put into place'
    )
  })
})

t.test('put bins in the right place for linked-global top pkgs', async t => {
  const path = t.testdir({
    lib: t.fixture('symlink', 'target'),
    target: {
      node_modules: {
        foo: {
          'package.json': JSON.stringify({
            name: 'foo',
            version: '1.2.3',
            bin: 'foo',
          }),
          foo: 'the bin script',
        },
      },
    },
  })
  const binpath = resolve(path, isWindows ? 'lib' : 'bin')
  const arb = newArb({ path: path + '/lib', global: true })
  await arb.rebuild()
  const expect = isWindows ? [
    'foo',
    'foo.cmd',
    'foo.ps1',
  ] : ['foo']
  const test = isWindows ? 'isFile' : 'isSymbolicLink'
  for (const f of expect) {
    const p = resolve(binpath, f)
    const rel = relpath(t.testdirName, p)
    t.equal(fs.lstatSync(p)[test](), true, `${test} ${rel}`)
  }
})

t.test('only rebuild for workspace', async t => {
  const path = t.testdir({
    'package.json': JSON.stringify({
      workspaces: ['packages/*'],
      dependencies: {
        inroot: '*',
      },
    }),
    node_modules: {
      a: t.fixture('symlink', '../packages/a'),
      b: t.fixture('symlink', '../packages/b'),
      inroot: {
        'package.json': JSON.stringify({
          name: 'inroot',
          version: '1.2.3',
          scripts: {
            install: 'exit 1',
          },
        }),
      },
      adep: {
        'package.json': JSON.stringify({
          name: 'adep',
          version: '1.2.3',
          scripts: {
            install: 'node adep.js',
          },
        }),
        'adep.js': `require('fs').writeFileSync('adep.txt', 'adep')`,
      },
      bdep: {
        'package.json': JSON.stringify({
          name: 'bdep',
          version: '1.2.3',
          scripts: {
            install: 'node bdep.js',
          },
        }),
        'bdep.js': `require('fs').writeFileSync('bdep.txt', 'bdep')`,
      },
    },
    packages: {
      a: {
        'package.json': JSON.stringify({
          name: 'a',
          version: '1.2.3',
          dependencies: {
            adep: '*',
          },
        }),
      },
      b: {
        'package.json': JSON.stringify({
          name: 'b',
          version: '1.2.3',
          dependencies: {
            bdep: '*',
          },
        }),
      },
    },
  })

  const arb = newArb({ path, workspaces: ['a'] })
  await arb.rebuild()
  const adepTxt = resolve(path, 'node_modules/adep/adep.txt')
  const bdepTxt = resolve(path, 'node_modules/bdep/bdep.txt')
  t.equal(fs.readFileSync(adepTxt, 'utf8'), 'adep', 'adep rebuilt')
  t.throws(() => fs.readFileSync(bdepTxt, 'utf8'), { code: 'ENOENT' }, 'bdep not rebuilt')
})

t.test('no workspaces', async t => {
  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'no-workspaces-powered-project',
      workspaces: ['a', 'b'],
      bin: './foo',
      scripts: { install: `exit 0` },
    }),
    node_modules: {
      a: t.fixture('symlink', '../a'),
      b: t.fixture('symlink', '../b'),
    },
    a: {
      'package.json': JSON.stringify({
        name: 'a',
        version: '1.0.0',
        bin: './foo',
        scripts: {
          prepare: `node -e "require('fs').writeFileSync('foo', '')"`,
        },
      }),
    },
    b: {
      'package.json': JSON.stringify({
        name: 'b',
        scripts: { prepare: 'exit 0' },
      }),
    },
  })

  const RUNS = []
  const Arborist = t.mock('../../lib/arborist/index.js', {
    '@npmcli/run-script': opts => {
      RUNS.push(opts)
      return require('@npmcli/run-script')(opts)
    },
  })
  const arb = new Arborist({
    path,
    workspacesEnabled: false,
    dangerouslyAllowAllScripts: true,
  })

  await arb.rebuild()
  t.equal(RUNS.length, 1, 'should run only root')
  t.match(RUNS, [
    {
      event: 'install',
      pkg: { name: 'no-workspaces-powered-project' },
    },
  ])
})

t.test('do not run lifecycle scripts of linked deps twice', async t => {
  const testdir = t.testdir({
    project: {
      'package.json': JSON.stringify({
        name: 'my-project',
        version: '1.0.0',
        dependencies: {
          foo: 'file:../foo',
        },
      }),
      node_modules: {
        foo: t.fixture('symlink', '../../foo'),
      },
    },
    foo: {
      'package.json': JSON.stringify({
        name: 'foo',
        version: '1.0.0',
        scripts: {
          postinstall: 'echo "ok"',
        },
      }),
    },
  })

  const path = resolve(testdir, 'project')
  const Arborist = t.mock('../../lib/arborist/index.js', {
    '@npmcli/run-script': () => {
      throw new Error('should not run any scripts')
    },
  })
  const arb = new Arborist({ path, ignoreScripts: true })
  await arb.rebuild()
})
