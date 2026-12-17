const t = require('tap')
const { delimiter, dirname, parse, resolve, sep } = require('node:path')
const { findCmdExecutable, unsafeForCmd } = require('../lib/find-cmd-executable.js')

// an explicit PATHEXT keeps these tests independent of filesystem case sensitivity
const env = { PATH: '', PATHEXT: '.EXE;.CMD' }

t.test('unsafeForCmd', async t => {
  for (const name of ['bin%PATH%', 'bin!PATH!', 'bin"name', 'bin\nname', 'bin\0name']) {
    t.ok(unsafeForCmd(name), JSON.stringify(name))
  }
  for (const name of ['bin', 'two words', 'C:\\Program Files (x86)\\bin.cmd', 'bin&name']) {
    t.notOk(unsafeForCmd(name), JSON.stringify(name))
  }
})

t.test('leaves names that cmd.exe does not search PATH for alone', async t => {
  const runPath = t.testdir({ node_modules: { '.bin': { 'tool.CMD': '' } } })
  for (const name of ['./tool', '.\\tool', 'node_modules/.bin/tool', 'C:tool']) {
    t.equal(await findCmdExecutable(name, { runPath, env }), name)
  }
})

t.test('resolves a bin in node_modules/.bin of the run path', async t => {
  const runPath = t.testdir({ node_modules: { '.bin': { 'tool.CMD': '' } } })
  t.equal(
    await findCmdExecutable('tool', { runPath, env }),
    resolve(runPath, 'node_modules', '.bin', 'tool.CMD')
  )
})

t.test('resolves a bin in node_modules/.bin of an ancestor', async t => {
  const root = t.testdir({
    node_modules: { '.bin': { 'tool.CMD': '' } },
    packages: { a: {} },
  })
  t.equal(
    await findCmdExecutable('tool', { runPath: resolve(root, 'packages', 'a'), env }),
    resolve(root, 'node_modules', '.bin', 'tool.CMD')
  )
})

t.test('searches the current directory first, then binPaths, then PATH', async t => {
  const dir = t.testdir({
    cwd: { 'tool.CMD': '' },
    empty: {},
    bin: { 'tool.CMD': '' },
    path: { 'tool.CMD': '', 'other.EXE': '' },
  })
  const runPath = resolve(dir, 'cwd')
  const binPaths = [resolve(dir, 'bin')]
  const PATH = ['', resolve(dir, 'path')].join(delimiter)

  t.equal(
    await findCmdExecutable('tool', { binPaths, runPath, env: { ...env, PATH } }),
    resolve(runPath, 'tool.CMD'),
    'current directory wins'
  )
  t.equal(
    await findCmdExecutable('tool', {
      binPaths,
      runPath,
      env: { ...env, PATH, NoDefaultCurrentDirectoryInExePath: '' },
    }),
    resolve(dir, 'bin', 'tool.CMD'),
    'NoDefaultCurrentDirectoryInExePath skips the current directory'
  )
  t.equal(
    await findCmdExecutable('other', {
      binPaths,
      runPath: resolve(dir, 'empty'),
      env: { ...env, PATH },
    }),
    resolve(dir, 'path', 'other.EXE'),
    'falls through to PATH'
  )
})

t.test('prefers the node-gyp bundled with run-script over one on PATH', async t => {
  const dir = t.testdir({ 'node-gyp.cmd': '' })
  t.equal(
    await findCmdExecutable('node-gyp', {
      // outside this repo, whose node_modules/.bin also has a node-gyp
      runPath: parse(dir).root,
      env: { PATH: dir, PATHEXT: '.cmd' },
    }),
    resolve(dirname(require.resolve('@npmcli/run-script')), 'node-gyp-bin', 'node-gyp.cmd')
  )
})

t.test('handles quotes in PATH the way cmd.exe does', async t => {
  const delimited = `with${delimiter}delimiter`
  const dir = t.testdir({
    cwd: {},
    first: { 'tool.CMD': '' },
    [delimited]: { 'tool.CMD': '' },
    second: { 'tool.CMD': '' },
  })
  const entries = {
    first: [`"${resolve(dir, 'first')}"`, `${dir}${sep}"first"`],
    [delimited]: [`"${resolve(dir, delimited)}"`],
  }
  for (const [expected, quoted] of Object.entries(entries)) {
    for (const entry of quoted) {
      t.equal(
        await findCmdExecutable('tool', {
          runPath: resolve(dir, 'cwd'),
          env: { ...env, PATH: [entry, resolve(dir, 'second')].join(delimiter) },
        }),
        resolve(dir, expected, 'tool.CMD'),
        entry
      )
    }
  }
})

t.test('reads environment variables case-insensitively', async t => {
  const dir = t.testdir({
    cwd: { 'local.CMD': '' },
    path: { 'local.CMD': '', 'tool.EXE': '', 'tool.CMD': '' },
  })
  const opts = {
    runPath: resolve(dir, 'cwd'),
    env: {
      Path: resolve(dir, 'path'),
      PathExt: '.CMD;.EXE',
      NODEFAULTCURRENTDIRECTORYINEXEPATH: '1',
    },
  }
  t.equal(await findCmdExecutable('tool', opts), resolve(dir, 'path', 'tool.CMD'))
  t.equal(await findCmdExecutable('local', opts), resolve(dir, 'path', 'local.CMD'))
})

t.test('only searches the current directory when there is no PATH', async t => {
  const runPath = t.testdir({
    'local.CMD': '',
    // run-script only adds its directories to a PATH that already exists
    node_modules: { '.bin': { 'tool.CMD': '' } },
  })
  const opts = { runPath, env: { PATHEXT: '.CMD' } }
  t.equal(await findCmdExecutable('local', opts), resolve(runPath, 'local.CMD'))
  t.equal(await findCmdExecutable('tool', opts), 'tool')
})

t.test('tries PATHEXT extensions per directory, in order', async t => {
  const runPath = t.testdir({ 'tool.EXE': '', 'tool.CMD': '' })
  t.equal(await findCmdExecutable('tool', { runPath, env }), resolve(runPath, 'tool.EXE'))
})

t.test('uses the name as is when it already has a PATHEXT extension', async t => {
  const runPath = t.testdir({ 'tool.CMD': '', 'tool.CMD.EXE': '' })
  t.equal(await findCmdExecutable('tool.CMD', { runPath, env }), resolve(runPath, 'tool.CMD'))
})

t.test('defaults PATHEXT when it is not set', async t => {
  const runPath = t.testdir({ 'tool.CMD': '' })
  t.equal(await findCmdExecutable('tool', { runPath, env: { PATH: '' } }), resolve(runPath, 'tool.CMD'))
})

t.test('ignores directories that match a candidate name', async t => {
  const runPath = t.testdir({ 'tool.CMD': {} })
  t.equal(await findCmdExecutable('tool', { runPath, env }), 'tool')
})

t.test('keeps the bare name when nothing is found', async t => {
  const runPath = t.testdir()
  t.equal(await findCmdExecutable('missing', { runPath, env }), 'missing')
})

t.test('keeps the bare name when the resolved path cannot be quoted safely', async t => {
  const dir = t.testdir({ 'a%b': { 'tool.CMD': '' } })
  t.equal(await findCmdExecutable('tool', { runPath: resolve(dir, 'a%b'), env }), 'tool')
})
