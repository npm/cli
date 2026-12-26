const t = require('tap')
const { createServer } = require('node:http')
const { createHash } = require('node:crypto')
const { gzipSync } = require('node:zlib')
const { join } = require('node:path')
const { readFile } = require('node:fs/promises')
const { existsSync } = require('node:fs')
const { pack } = require('tar-stream')
const Arborist = require('../../lib/arborist')
const pacote = require('pacote')

const name = 'integrity-recovery-fixture'
const version = '1.0.0'
const pkg = { name, version }
const location = 'node_modules/' + name
const root = { name: 'project', version, dependencies: { [name]: version } }
const tarpath = '/' + name + '/-/' + name + '-' + version + '.tgz'

t.test('registry integrity repair lifecycle', async t => {
  const archivePack = pack()
  archivePack.entry({ name: 'package/package.json', mode: 0o644 }, JSON.stringify(pkg))
  archivePack.finalize()
  const chunks = []
  for await (const chunk of archivePack) {
    chunks.push(chunk)
  }
  const archive = gzipSync(Buffer.concat(chunks))
  const good = 'sha512-' + createHash('sha512').update(archive).digest('base64')
  const bad = 'sha512-' + Buffer.alloc(64).toString('base64')
  let mode = 'good'
  let requests = []
  const server = createServer((req, res) => {
    requests.push(req.url)
    if (req.url === '/' + name) {
      const dist = { tarball: registry + tarpath.slice(1) }
      if (mode !== 'missing') {
        dist.integrity = mode === 'wrong' ? bad : good
      }
      if (mode === 'other-url') {
        dist.tarball = registry + 'other.tgz'
      }
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({
        name,
        'dist-tags': { latest: version },
        versions: { [version]: { ...pkg, dist } },
      }))
    } else if (req.url === tarpath) {
      res.setHeader('content-type', 'application/octet-stream')
      res.end(archive)
    } else {
      res.statusCode = 404
      res.end('{}')
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.teardown(() => new Promise(resolve => server.close(resolve)))
  const registry = 'http://127.0.0.1:' + server.address().port + '/'
  const tarball = registry + tarpath.slice(1)

  const fixture = (t, entry = {}, warm = false) => {
    const lock = {
      ...root,
      lockfileVersion: 3,
      requires: true,
      packages: { '': root, [location]: { version, resolved: tarball, ...entry } },
    }
    const files = {
      'package.json': JSON.stringify(root),
      'package-lock.json': JSON.stringify(lock),
    }
    if (warm) {
      files.node_modules = {
        [name]: { 'package.json': JSON.stringify(pkg) },
        '.package-lock.json': JSON.stringify({
          lockfileVersion: 3,
          requires: true,
          packages: { [location]: { version, resolved: tarball, ...entry } },
        }),
      }
    }
    return t.testdir(files)
  }
  const lockEntry = async path => JSON.parse(await readFile(join(path, 'package-lock.json'))).packages[location]
  const run = async (path, opts = {}, response = 'good') => {
    requests = []
    mode = response
    const options = {
      path,
      cache: join(path, 'cache'),
      registry,
      save: true,
      audit: false,
      ignoreScripts: true,
      fetchRetries: 0,
      fetchTimeout: 5000,
      restoreMissingLockfileIntegrity: true,
      ...opts,
    }
    return new Arborist(options).reify(options)
  }

  const seedMetadata = async (path, response = 'good') => {
    mode = response
    await pacote.manifest(name + '@' + version, {
      registry,
      cache: join(path, 'cache'),
      fetchRetries: 0,
      fetchTimeout: 5000,
    })
  }

  await t.test('cold install does not fetch extra metadata for an existing resolved URL', async t => {
    const path = fixture(t)
    await run(path)
    t.same(await lockEntry(path), { version, resolved: tarball })
    t.same(requests, [tarpath])
    t.ok(existsSync(join(path, location, 'package.json')))
  })

  await t.test('cached registry metadata pins only after archive verification', async t => {
    const path = fixture(t)
    await seedMetadata(path)
    await run(path)
    t.same(await lockEntry(path), { version, resolved: tarball, integrity: good })
    t.same(requests, [tarpath], 'no additional registry metadata request')
    t.ok(existsSync(join(path, location, 'package.json')))
  })

  await t.test('missing resolved and integrity repaired together', async t => {
    const path = fixture(t, { resolved: undefined })
    await run(path)
    const entry = await lockEntry(path)
    t.equal(entry.resolved, tarball)
    t.equal(entry.integrity, good)
    t.same(requests, ['/' + name, tarpath])
  })

  await t.test('mismatch rejects installation and preserves lockfile', async t => {
    const path = fixture(t)
    await seedMetadata(path, 'wrong')
    const before = await readFile(join(path, 'package-lock.json'))
    await t.rejects(run(path, {}, 'wrong'), { code: 'EINTEGRITY' })
    t.same(await readFile(join(path, 'package-lock.json')), before)
    t.notOk(existsSync(join(path, location, 'package.json')))
  })

  await t.test('missing metadata or changed source does not fabricate a pin', async t => {
    for (const response of ['missing', 'other-url']) {
      await t.test(response, async t => {
        const path = fixture(t)
        await seedMetadata(path, response)
        await run(path, {}, response)
        t.same(await lockEntry(path), { version, resolved: tarball })
        t.same(requests, [tarpath])
      })
    }
  })

  await t.test('existing digest cannot be overwritten', async t => {
    const path = fixture(t, { integrity: bad })
    const before = await readFile(join(path, 'package-lock.json'))
    await t.rejects(run(path), { code: 'EINTEGRITY' })
    t.same(await readFile(join(path, 'package-lock.json')), before)
    t.notOk(requests.includes('/' + name), 'no recovery lookup')
  })

  await t.test('warm repair via explicit lockfile-only mode', async t => {
    const path = fixture(t, {}, true)
    const hidden = join(path, 'node_modules/.package-lock.json')
    const installed = join(path, location, 'package.json')
    const hiddenBefore = await readFile(hidden)
    const installedBefore = await readFile(installed)
    await run(path, { packageLockOnly: true })
    t.equal((await lockEntry(path)).integrity, good)
    t.same(requests, ['/' + name], 'no archive download')
    t.same(await readFile(hidden), hiddenBefore)
    t.same(await readFile(installed), installedBefore)
    await run(path, { packageLockOnly: true })
    t.same(requests, [], 'repeated metadata-only operation needs no fetch')
    t.same(await readFile(hidden), hiddenBefore, 'never promote prospective pins into installed cache')
    t.same(await readFile(installed), installedBefore)
    await run(path)
    t.ok(requests.includes(tarpath), 'real install verifies the archive')
    t.equal(JSON.parse(await readFile(hidden)).packages[location].integrity, good)
  })

  await t.test('metadata-only pin is not evidence that archive was verified', async t => {
    const path = fixture(t)
    await run(path, { packageLockOnly: true }, 'wrong')
    t.equal((await lockEntry(path)).integrity, bad)
    t.same(requests, ['/' + name])
    t.notOk(existsSync(join(path, location)))
    const before = await readFile(join(path, 'package-lock.json'))
    await t.rejects(run(path), { code: 'EINTEGRITY' })
    t.same(await readFile(join(path, 'package-lock.json')), before)
  })

  await t.test('dry-run and no-save do not backfill metadata', async t => {
    for (const opts of [{ packageLockOnly: true, dryRun: true }, { packageLockOnly: true, save: false }]) {
      await t.test(JSON.stringify(opts), async t => {
        const path = fixture(t)
        const before = await readFile(join(path, 'package-lock.json'))
        await run(path, opts)
        t.same(await readFile(join(path, 'package-lock.json')), before)
        t.same(requests, [])
      })
    }
  })
})
