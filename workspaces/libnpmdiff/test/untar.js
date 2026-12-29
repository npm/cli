const { resolve } = require('node:path')
const t = require('tap')
const pacote = require('pacote')
const tar = require('tar')
const formatDiff = require('../lib/format-diff.js')
const untar = require('../lib/untar.js')

t.test('untar simple package', async t => {
  const item =
    await pacote.tarball(resolve('./test/fixtures/simple-output-2.2.1.tgz'))

  const {
    files,
    refs,
  } = await untar({
    item,
    prefix: 'a/',
  })

  t.matchSnapshot([...files].join('\n'), 'should return list of filenames')
  t.matchSnapshot(
    [...refs.entries()].map(([k, v]) => `${k}: ${!!v}`).join('\n'),
    'should return map of filenames to its contents'
  )
  t.matchSnapshot(refs.get('a/LICENSE').content, 'should have read contents')
})

t.test('untar package with folders', async t => {
  const item =
    await pacote.tarball(resolve('./test/fixtures/archive.tgz'))

  const {
    files,
    refs,
  } = await untar({
    item,
    prefix: 'a/',
  })

  t.matchSnapshot([...files].join('\n'), 'should return list of filenames')
  t.matchSnapshot(
    [...refs.entries()].map(([k, v]) => `${k}: ${!!v}`).join('\n'),
    'should return map of filenames to its contents'
  )
  t.matchSnapshot(
    refs.get('a/lib/utils/b.js').content,
    'should have read contents'
  )
})

t.test('filter files', async t => {
  const item =
    await pacote.tarball(resolve('./test/fixtures/simple-output-2.2.1.tgz'))

  const {
    files,
    refs,
  } = await untar({
    item,
    prefix: 'a/',
  }, {
    diffFiles: [
      './LICENSE',
      'missing-file',
      'README.md',
    ],
  })

  t.matchSnapshot([...files].join('\n'), 'should return list of filenames')
  t.matchSnapshot(
    [...refs.entries()].map(([k, v]) => `${k}: ${!!v.content}`).join('\n'),
    'should return map of filenames with valid contents'
  )
})

t.test('filter files using glob expressions', async t => {
  const item =
    await pacote.tarball(resolve('./test/fixtures/archive.tgz'))
  const cwd = t.testdir({
    lib: {
      'index.js': '',
      utils: {
        '/b.js': '',
      },
    },
    'package-lock.json': '',
    'package.json': '',
    test: {
      '/index.js': '',
      utils: {
        'b.js': '',
      },
    },
  })

  const _cwd = process.cwd()
  process.chdir(cwd)
  t.teardown(() => {
    process.chdir(_cwd)
  })

  const {
    files,
    refs,
  } = await untar({
    item,
    prefix: 'a/',
  }, {
    diffFiles: [
      './lib/**',
      '*-lock.json',
      'test\\*', // windows-style sep should be normalized
    ],
  })

  t.matchSnapshot([...files].join('\n'), 'should return list of filenames')
  t.matchSnapshot(
    [...refs.entries()].map(([k, v]) => `${k}: ${!!v.content}`).join('\n'),
    'should return map of filenames with valid contents'
  )
})

t.test('match files by end of filename', async t => {
  const item =
    await pacote.tarball(resolve('./test/fixtures/archive.tgz'))

  const {
    files,
    refs,
  } = await untar({
    item,
    prefix: 'a/',
  }, {
    diffFiles: [
      '*.js',
    ],
  })

  t.matchSnapshot([...files].join('\n'), 'should return list of filenames')
  t.matchSnapshot(
    [...refs.entries()].map(([k, v]) => `${k}: ${!!v.content}`).join('\n'),
    'should return map of filenames with valid contents'
  )
})

t.test('filter files by exact filename', async t => {
  const item =
    await pacote.tarball(resolve('./test/fixtures/archive.tgz'))

  const {
    files,
    refs,
  } = await untar({
    item,
    prefix: 'a/',
  }, {
    diffFiles: [
      'index.js',
    ],
  })

  t.matchSnapshot([...files].join('\n'), 'should return no filenames')
  t.matchSnapshot(
    [...refs.entries()].map(([k, v]) => `${k}: ${!!v.content}`).join('\n'),
    'should return no filenames'
  )
})

t.test('match literal paths at file and directory boundaries', async t => {
  const entries = {
    'index.esm.js': '',
    'index.esm.js.map': '',
    '[id].js': '',
    '!bang.js': '',
    '#hash.js': '',
    env: '',
    '.env': '',
    lib: { 'index.js': '' },
    'library.js': '',
  }
  const cwd = t.testdir(entries)
  const item = await tar.c({ cwd, prefix: 'package' }, Object.keys(entries)).concat()
  const match = async (...diffFiles) => {
    const { files } = await untar({ item, prefix: 'a/' }, { diffFiles })
    return [...files].sort()
  }

  t.same(await match('index.esm.js'), ['index.esm.js'])
  t.same(await match('index.esm.js*'), ['index.esm.js', 'index.esm.js.map'])
  t.same(await match('index.esm.js/'), [])
  t.same(await match('lib'), ['lib/index.js'])
  t.same(await match('./lib/'), ['lib/index.js'])
  t.same(await match('.\\lib\\'), ['lib/index.js'])
  t.same(await match('library.js'), ['library.js'])
  t.same(await match('package'), [])
  t.same(await match('package/lib'), [])
  t.same(await match('.'), await match())
  t.same(await match('./'), await match())

  t.same(await match('.env'), ['.env'])
  t.same(await match('env'), ['env'])
  t.same(await match('.env*'), ['.env'])
  t.same(await match('[id].js'), ['[id].js'])
  t.same(await match('!*.js'), ['!bang.js'])
  t.same(await match('#*.js'), ['#hash.js'])
  t.same(await match('{,lib}/index*.js'), ['index.esm.js', 'lib/index.js'])

  const root = ['!bang.js', '#hash.js', '[id].js', 'index.esm.js', 'library.js']
  t.same(await match('.//*.js'), root)
  t.same(await match('*.js'), [...root, 'lib/index.js'].sort())
  t.same(await match('./*.js'), [...root, 'lib/index.js'].sort())
})

t.test('filter the same package paths under different tarball prefixes', async t => {
  const entries = {
    'index.js': 'root',
    lib: { 'index.js': 'lib' },
    package: { lib: { 'index.js': 'nested' } },
  }
  const cwd = t.testdir(entries)
  const pack = prefix => tar.c({ cwd, prefix }, Object.keys(entries)).concat()
  const items = [
    { item: await pack('package'), prefix: 'a/' },
    { item: await pack('lib'), prefix: 'b/' },
  ]
  const versions = { a: '1.0.0', b: '2.0.0' }

  for (const [filter, path] of [
    ['lib', 'lib/index.js'],
    ['lib/index.js', 'lib/index.js'],
    ['lib/*.js', 'lib/index.js'],
    ['*/index.js', 'lib/index.js'],
    ['package', 'package/lib/index.js'],
    ['package/lib', 'package/lib/index.js'],
  ]) {
    const { files, refs } = await untar(items, { diffFiles: [filter] })
    t.same([...refs.keys()], [`a/${path}`, `b/${path}`], filter)
    t.equal(await formatDiff({ files, refs, versions }), '', filter)
  }
})

t.test('match files by simple folder name', async t => {
  const item =
    await pacote.tarball(resolve('./test/fixtures/archive.tgz'))

  const {
    files,
    refs,
  } = await untar({
    item,
    prefix: 'a/',
  }, {
    diffFiles: [
      'lib',
    ],
  })

  t.matchSnapshot([...files].join('\n'), 'should return list of filenames')
  t.matchSnapshot(
    [...refs.entries()].map(([k, v]) => `${k}: ${!!v.content}`).join('\n'),
    'should return map of filenames with valid contents'
  )
})

t.test('match files by simple folder name variation', async t => {
  const item =
    await pacote.tarball(resolve('./test/fixtures/archive.tgz'))

  const {
    files,
    refs,
  } = await untar({
    item,
    prefix: 'a/',
  }, {
    diffFiles: [
      './test/',
    ],
  })

  t.matchSnapshot([...files].join('\n'), 'should return list of filenames')
  t.matchSnapshot(
    [...refs.entries()].map(([k, v]) => `${k}: ${!!v.content}`).join('\n'),
    'should return map of filenames with valid contents'
  )
})

t.test('filter out all files', async t => {
  const item =
    await pacote.tarball(resolve('./test/fixtures/simple-output-2.2.1.tgz'))

  const {
    files,
    refs,
  } = await untar({
    item,
    prefix: 'a/',
  }, {
    diffFiles: [
      'non-matching-pattern',
    ],
  })

  t.equal(files.size, 0, 'should have no files')
  t.equal(refs.size, 0, 'should have no refs')
})
