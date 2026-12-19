const { resolve } = require('node:path')

const t = require('tap')
const tar = require('tar')
const pacote = require('pacote')
pacote.tarball = () => {
  throw new Error('Failed to detect node_modules tarball')
}

const tarball = require('../lib/tarball.js')

const json = (obj) => `${JSON.stringify(obj, null, 2)}\n`

t.test('returns a tarball from node_modules', async t => {
  t.plan(2)

  const path = t.testdir({
    node_modules: {
      a: {
        'package.json': json({
          name: 'a',
          version: '1.0.0',
          bin: { a: 'index.js' },
        }),
        'index.js': '',
      },
    },
  })

  const _cwd = process.cwd()
  process.chdir(path)
  t.teardown(() => {
    process.chdir(_cwd)
  })

  const res = await tarball(
    { bin: { a: 'index.js' }, _resolved: resolve(path, 'node_modules/a') },
    { where: path }
  )
  tar.list({
    filter: p => {
      t.match(
        p,
        /package.json|index.js/,
        'should return tarball with expected files'
      )
    },
  }).on('error', e => {
    throw e
  }).end(res)
})

t.test('node_modules folder within a linked dir', async t => {
  const path = t.testdir({
    node_modules: {
      a: t.fixture('symlink', '../packages/a'),
    },
    packages: {
      a: {
        node_modules: {
          b: {
            'package.json': json({
              name: 'a',
              version: '1.0.0',
            }),
          },
        },
      },
    },
  })

  const link = await tarball({ _resolved: resolve(path, 'node_modules/a/node_modules/b') }, {})
  t.ok(link, 'should retrieve tarball from reading link')

  const target = await tarball({ _resolved: resolve(path, 'packages/a/node_modules/b') }, {})
  t.ok(target, 'should retrieve tarball from reading target')
})

t.test('pkg not in a node_modules folder', async t => {
  const path = t.testdir({
    packages: {
      a: {
        'package.json': json({
          name: 'a',
          version: '1.0.0',
        }),
      },
    },
  })

  t.throws(
    () => tarball({ _resolved: resolve(path, 'packages/a') }, {}),
    'should call regular pacote.tarball method instead'
  )
})

t.test('allowRemote carve-out for registry-mediated tarballs', async t => {
  const originalTarball = pacote.tarball
  let captured
  pacote.tarball = async (resolved, opts) => {
    captured = { resolved, opts }
    return Buffer.alloc(0)
  }
  t.teardown(() => {
    pacote.tarball = originalTarball
  })

  t.beforeEach(() => {
    captured = undefined
  })

  t.test('registry-typed _from sets allowRemote=all', async t => {
    await tarball({
      _from: 'abbrev@1.0.0',
      _resolved: 'https://registry.npmjs.org/abbrev/-/abbrev-1.0.0.tgz',
    }, {})
    t.equal(captured.opts.allowRemote, 'all')
  })

  t.test('registry-typed _from refuses a non-url _resolved', async t => {
    // pacote would re-parse a file: or directory value as a directory spec and
    // run that directory's prepare script. a windows absolute path still parses
    // as a url whose protocol is the drive letter, a bare relative path does not parse
    for (const _resolved of [
      'file:node_modules/evil/pkg',
      resolve('node_modules/evil/pkg'),
      'node_modules/evil/pkg',
    ]) {
      await t.rejects(
        tarball({ _from: 'evil@1.0.1', _resolved }, {}),
        { code: 'EINVALIDTARBALL' },
        `rejects ${_resolved}`
      )
      t.notOk(captured, 'pacote.tarball was not called')
    }
  })

  t.test('non-registry _from leaves allowRemote untouched', async t => {
    await tarball({
      _from: 'https://example.com/foo.tgz',
      _resolved: 'https://example.com/foo.tgz',
    }, {})
    t.notOk(captured.opts.allowRemote)
  })

  t.test('missing _from leaves allowRemote untouched', async t => {
    await tarball({
      _resolved: 'https://example.com/foo.tgz',
    }, {})
    t.notOk(captured.opts.allowRemote)
  })

  t.test('unparseable _from leaves allowRemote untouched', async t => {
    // npa throws on tags with reserved characters, exercising the catch branch
    await tarball({
      _from: '@',
      _resolved: 'https://example.com/foo.tgz',
    }, {})
    t.notOk(captured.opts.allowRemote)
  })
})
