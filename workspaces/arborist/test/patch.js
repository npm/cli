const t = require('tap')
const { readFileSync, existsSync } = require('node:fs')
const { resolve } = require('node:path')
const { createTwoFilesPatch } = require('diff')
const { applyPatchToDir, patchIntegrity } = require('../lib/patch.js')

// build a git-style unified diff for a single file change
const filePatch = (file, before, after) => {
  let p = createTwoFilesPatch(`a/${file}`, `b/${file}`, before, after, '', '')
    .replace('===================================================================\n', '')
  if (before === '') {
    p = p.replace(`--- a/${file}\t`, '--- /dev/null\t')
  }
  if (after === '') {
    p = p.replace(`+++ b/${file}\t`, '+++ /dev/null\t')
  }
  return p
}

t.test('modifies an existing file', async t => {
  const dir = t.testdir({ 'index.js': 'const v = 1\n' })
  await applyPatchToDir({ patch: filePatch('index.js', 'const v = 1\n', 'const v = 2\n'), cwd: dir })
  t.equal(readFileSync(resolve(dir, 'index.js'), 'utf8'), 'const v = 2\n')
})

t.test('creates a new file', async t => {
  const dir = t.testdir({ 'index.js': 'x\n' })
  await applyPatchToDir({ patch: filePatch('added.js', '', 'new\n'), cwd: dir })
  t.equal(readFileSync(resolve(dir, 'added.js'), 'utf8'), 'new\n')
})

t.test('deletes a file', async t => {
  const dir = t.testdir({ 'gone.js': 'bye\n' })
  await applyPatchToDir({ patch: filePatch('gone.js', 'bye\n', ''), cwd: dir })
  t.notOk(existsSync(resolve(dir, 'gone.js')), 'file removed')
})

t.test('creates nested directories for new files', async t => {
  const dir = t.testdir({})
  await applyPatchToDir({ patch: filePatch('lib/deep/x.js', '', 'deep\n'), cwd: dir })
  t.equal(readFileSync(resolve(dir, 'lib/deep/x.js'), 'utf8'), 'deep\n')
})

t.test('empty patch content is a no-op', async t => {
  const dir = t.testdir({ 'index.js': 'unchanged\n' })
  await applyPatchToDir({ patch: '', cwd: dir })
  t.equal(readFileSync(resolve(dir, 'index.js'), 'utf8'), 'unchanged\n')
})

t.test('throws on context drift (fuzz 0)', async t => {
  const dir = t.testdir({ 'index.js': 'totally different content\n' })
  await t.rejects(
    applyPatchToDir({ patch: filePatch('index.js', 'const v = 1\n', 'const v = 2\n'), cwd: dir }),
    { code: 'EPATCHFAILED' }
  )
})

t.test('refuses to write outside the package directory', async t => {
  const dir = t.testdir({ 'index.js': 'x\n' })
  await t.rejects(
    applyPatchToDir({ patch: filePatch('../escape.js', '', 'pwned\n'), cwd: dir }),
    { code: 'EPATCHUNSAFE' }
  )
})

t.test('refuses an absolute-path target', async t => {
  const dir = t.testdir({ 'index.js': 'x\n' })
  await t.rejects(
    applyPatchToDir({ patch: filePatch('/tmp/escape.js', '', 'pwned\n'), cwd: dir }),
    { code: 'EPATCHUNSAFE' }
  )
})

t.test('refuses to delete outside the package directory', async t => {
  const dir = t.testdir({ 'index.js': 'x\n' })
  await t.rejects(
    applyPatchToDir({ patch: filePatch('../escape.js', 'secret\n', ''), cwd: dir }),
    { code: 'EPATCHUNSAFE' }
  )
})

t.test('refuses to patch .git metadata targets', async t => {
  const dir = t.testdir({
    '.git': { config: '[core]\n' },
    sub: { '.git': { HEAD: 'ref: refs/heads/main\n' } },
  })
  const cases = [
    filePatch('.git/config', '[core]\n', '[core]\n\thooksPath = x\n'),
    filePatch('.GIT/hooks/post-checkout', '', '#!/bin/sh\n'),
    filePatch('sub/.git/HEAD', 'ref: refs/heads/main\n', ''),
    filePatch('GIT~1/config', '', 'bad\n'),
  ]
  for (const patch of cases) {
    await t.rejects(applyPatchToDir({ patch, cwd: dir }), { code: 'EPATCHUNSAFE' })
  }
  t.equal(readFileSync(resolve(dir, '.git', 'config'), 'utf8'), '[core]\n')
  t.ok(existsSync(resolve(dir, 'sub', '.git', 'HEAD')))
})

t.test('refuses to patch node_modules targets', async t => {
  const dir = t.testdir({
    node_modules: { dep: { 'index.js': 'old\n' } },
    sub: { node_modules: { dep: { 'index.js': 'nested\n' } } },
  })
  const cases = [
    filePatch('node_modules/dep/index.js', 'old\n', 'new\n'),
    filePatch('Node_Modules/dep/index.js', '', 'new\n'),
    filePatch('sub/node_modules/dep/index.js', 'nested\n', ''),
  ]
  for (const patch of cases) {
    await t.rejects(applyPatchToDir({ patch, cwd: dir }), { code: 'EPATCHUNSAFE' })
  }
  t.equal(readFileSync(resolve(dir, 'node_modules', 'dep', 'index.js'), 'utf8'), 'old\n')
  t.ok(existsSync(resolve(dir, 'sub', 'node_modules', 'dep', 'index.js')))
})

t.test('refuses to patch root package.json but allows nested package.json', async t => {
  const dir = t.testdir({
    'package.json': '{"name":"pkg","version":"1.0.0"}\n',
    sub: { 'package.json': '{"private":true}\n' },
  })
  const rootCases = [
    filePatch('package.json', '{"name":"pkg","version":"1.0.0"}\n', '{"name":"pkg","version":"2.0.0"}\n'),
    filePatch('package.json', '', '{"name":"pkg"}\n'),
    filePatch('Package.json', '{"name":"pkg","version":"1.0.0"}\n', ''),
  ]
  for (const patch of rootCases) {
    await t.rejects(applyPatchToDir({ patch, cwd: dir }), { code: 'EPATCHUNSAFE' })
  }
  t.equal(readFileSync(resolve(dir, 'package.json'), 'utf8'), '{"name":"pkg","version":"1.0.0"}\n')

  await applyPatchToDir({
    patch: filePatch('sub/package.json', '{"private":true}\n', '{"private":false}\n'),
    cwd: dir,
  })
  t.equal(readFileSync(resolve(dir, 'sub', 'package.json'), 'utf8'), '{"private":false}\n')
})

t.test('delete fails when the file drifted from the diff', async t => {
  const dir = t.testdir({ 'gone.js': 'different content\n' })
  await t.rejects(
    applyPatchToDir({ patch: filePatch('gone.js', 'original\n', ''), cwd: dir }),
    { code: 'EPATCHFAILED' }
  )
})

t.test('delete fails when the target is missing', async t => {
  const dir = t.testdir({})
  await t.rejects(
    applyPatchToDir({ patch: filePatch('gone.js', 'original\n', ''), cwd: dir }),
    { code: 'EPATCHFAILED' }
  )
})

t.test('add fails when the file already exists', async t => {
  const dir = t.testdir({ 'added.js': 'already here\n' })
  await t.rejects(
    applyPatchToDir({ patch: filePatch('added.js', '', 'new\n'), cwd: dir }),
    { code: 'EPATCHFAILED' }
  )
})

t.test('modify fails when the target is missing', async t => {
  const dir = t.testdir({})
  await t.rejects(
    applyPatchToDir({ patch: filePatch('index.js', 'a\n', 'b\n'), cwd: dir }),
    { code: 'EPATCHFAILED' }
  )
})

t.test('re-codes a raw filesystem error as EPATCHFAILED', async t => {
  // "foo" exists as a file, so creating "foo/bar.js" makes mkdir throw a raw FS error
  const dir = t.testdir({ foo: 'i am a file, not a directory\n' })
  await t.rejects(
    applyPatchToDir({ patch: filePatch('foo/bar.js', '', 'new\n'), cwd: dir }),
    { code: 'EPATCHFAILED' }
  )
})

t.test('patchIntegrity is stable and content-addressed', t => {
  const a = patchIntegrity('hello')
  const b = patchIntegrity(Buffer.from('hello'))
  const c = patchIntegrity('world')
  t.equal(a, b, 'string and buffer match')
  t.match(a, /^sha512-/, 'is a sha512 SSRI')
  t.not(a, c, 'different content -> different hash')
  t.end()
})

t.test('round-trips a multi-file diff', async t => {
  const dir = t.testdir({ 'a.js': 'aaa\n', 'del.js': 'd\n' })
  const patch =
    filePatch('a.js', 'aaa\n', 'AAA\n') +
    filePatch('b.js', '', 'bbb\n') +
    filePatch('del.js', 'd\n', '')
  await applyPatchToDir({ patch, cwd: dir })
  t.equal(readFileSync(resolve(dir, 'a.js'), 'utf8'), 'AAA\n')
  t.equal(readFileSync(resolve(dir, 'b.js'), 'utf8'), 'bbb\n')
  t.notOk(existsSync(resolve(dir, 'del.js')))
})
