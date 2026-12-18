const { execFile } = require('node:child_process')
const { readFile, writeFile } = require('node:fs/promises')
const { resolve } = require('node:path')
const { promisify } = require('node:util')
const t = require('tap')
const { bundledRoundtrip, leaf } =
  require('../../../workspaces/arborist/test/fixtures/bundled-roundtrip.js')
const exec = promisify(execFile)

const npm = resolve(__dirname, '../../../bin/npm-cli.js')
for (const scenario of [
  'root', 'workspace', 'hoisted sibling', 'strict script preflight',
  'unavailable optional bundle', 'unavailable required bundle',
]) {
  t.test(`bundled dependency round trip (${scenario})`, async t => {
    const workspace = scenario === 'workspace'
    const hoisted = scenario === 'hoisted sibling'
    const strict = scenario === 'strict script preflight'
    const unavailable = scenario.startsWith('unavailable')
    const optional = scenario === 'unavailable optional bundle'
    const { path, registry, loadedLeaf } = await bundledRoundtrip(t, {
      workspace, hoisted, unavailable, optional,
    })

    const run = (dir, command) => exec(process.execPath, [
      npm, command, strict ? '--strict-allow-scripts' : '--ignore-scripts',
      '--no-audit', '--no-fund', '--fetch-retries=0',
      '--registry=' + registry, '--cache=' + resolve(path, 'cache'),
      '--userconfig=' + resolve(path, 'user.npmrc'),
      '--globalconfig=' + resolve(path, 'global.npmrc'),
    ], {
      cwd: resolve(path, dir),
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_/i.test(key))),
      timeout: 90_000,
    })

    if (unavailable && !optional) {
      await t.rejects(run('install', 'install'), {
        code: 1,
        stderr: /npm error code E404/,
      }, 'a required unavailable bundle still fails')
      return
    }
    const expected = hoisted ? '1.0.0:1.0.0' : '1.0.0'
    await run('install', 'install')
    if (optional) {
      t.throws(() => loadedLeaf('install'), { code: 'MODULE_NOT_FOUND' }, 'install omits unavailable optional bundle')
    } else {
      t.equal(loadedLeaf('install'), expected, 'install uses the declared version')
    }
    const written = await readFile(resolve(path, 'install/package-lock.json'), 'utf8')
    const cleanLock = resolve(path, 'clean/package-lock.json')
    await writeFile(cleanLock, written)
    await run('clean', 'ci')
    t.equal(await readFile(cleanLock, 'utf8'), written, 'ci does not rewrite the lockfile')
    if (unavailable) {
      t.throws(() => loadedLeaf('clean'), { code: 'MODULE_NOT_FOUND' }, 'ci omits unavailable optional bundle')
      return
    }
    t.equal(loadedLeaf('clean'), expected, 'ci uses the declared version')

    const lock = JSON.parse(written)
    const entry = Object.keys(lock.packages).find(key => key.endsWith('/' + leaf) &&
      lock.packages[key].version === '1.0.0')
    t.ok(lock.packages[entry]?.integrity, 'the separately fetched dependency is pinned')
    delete lock.packages[entry]
    await writeFile(cleanLock, JSON.stringify(lock))
    await t.rejects(run('clean', 'ci'), {
      code: 1,
      stderr: /Missing: roundtrip-leaf@1\.0\.0 from lock file/,
    }, 'still rejects an incomplete lockfile')
  })
}
