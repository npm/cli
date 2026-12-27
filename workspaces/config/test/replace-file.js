const t = require('tap')
const fs = require('node:fs')
const { constants, devNull } = require('node:os')
const { basename, dirname, join } = require('node:path')

const windows = process.platform === 'win32'
const fail = (code, props) => async () => {
  throw Object.assign(new Error(code), { code, ...props })
}

const mockReplace = (t, mocks = {}) => {
  const calls = []
  const promises = { ...fs.promises, ...mocks }
  for (const name of ['chown', 'rename', 'writeFile']) {
    const original = promises[name]
    promises[name] = async (...args) => {
      calls.push([name, ...args])
      return original(...args)
    }
  }
  const replaceFile = t.mock('../lib/replace-file.js', { 'node:fs/promises': promises })
  return { replaceFile, calls, called: (name) => calls.filter(c => c[0] === name) }
}

const modeOf = (file) => fs.statSync(file).mode & 0o777

t.test('replaces a file', async t => {
  for (const mode of [0o600, 0o666]) {
    await t.test(mode.toString(8), async t => {
      const dir = t.testdir({ '.npmrc': 'old' })
      const file = join(dir, '.npmrc')
      const { replaceFile, called } = mockReplace(t)
      await replaceFile(file, 'new', mode)
      t.equal(fs.readFileSync(file, 'utf8'), 'new')
      t.strictSame(fs.readdirSync(dir), ['.npmrc'], 'leaves nothing else behind')
      if (!windows) {
        t.equal(modeOf(file), mode)
      }

      const [[, temp, , opts]] = called('writeFile')
      t.equal(dirname(temp), dirname(fs.realpathSync.native(file)))
      t.match(basename(temp), /^\..+\.swp$/)
      t.strictSame(opts, { flag: 'wx', mode: 0o600 })
      t.strictSame(called('rename').map(c => c[1]), [temp])
    })
  }
})

t.test('creates a file that is not there yet', async t => {
  const dir = t.testdir()
  const file = join(dir, 'npmrc')
  await mockReplace(t).replaceFile(file, 'new', 0o600)
  t.equal(fs.readFileSync(file, 'utf8'), 'new')
  t.strictSame(fs.readdirSync(dir), ['npmrc'])
  if (!windows) {
    t.equal(modeOf(file), 0o600)
  }
})

t.test('keeps the old file when the new content cannot be stored', async t => {
  const failures = {
    'full disk': ['ENOSPC', { syscall: 'write' }],
    'any other write error': ['ETIMEDOUT', { syscall: 'write' }],
    'error on close': ['EIO', { syscall: 'close' }],
    'no room to create the file': ['ENOSPC', { syscall: 'open' }],
  }
  if (constants.errno.EDQUOT) {
    failures['full quota'] = ['Unknown system error', {
      syscall: 'open',
      errno: -constants.errno.EDQUOT,
    }]
  }
  for (const [name, [code, props]] of Object.entries(failures)) {
    await t.test(name, async t => {
      const dir = t.testdir({ npmrc: 'old' })
      const file = join(dir, 'npmrc')
      const { replaceFile } = mockReplace(t, {
        writeFile: async (path, data, opts) => {
          await fs.promises.writeFile(path, data.slice(0, 1), opts)
          await fail(code, props)()
        },
      })
      await t.rejects(replaceFile(file, 'new', 0o600), { code })
      t.equal(fs.readFileSync(file, 'utf8'), 'old')
      t.strictSame(fs.readdirSync(dir), ['npmrc'], 'removes the part that was written')
    })
  }
})

t.test('writes through a symlink', { skip: windows && 'needs symlinks' }, async t => {
  const dir = t.testdir({
    dotfiles: { npmrc: 'old' },
    npmrc: t.fixture('symlink', 'dotfiles/npmrc'),
  })
  await mockReplace(t).replaceFile(join(dir, 'npmrc'), 'new', 0o600)
  t.ok(fs.lstatSync(join(dir, 'npmrc')).isSymbolicLink())
  t.equal(fs.readFileSync(join(dir, 'dotfiles/npmrc'), 'utf8'), 'new')
  t.strictSame(fs.readdirSync(join(dir, 'dotfiles')), ['npmrc'])
})

t.test('keeps a hard link', async t => {
  const dir = t.testdir({ npmrc: 'old' })
  const file = join(dir, 'npmrc')
  fs.linkSync(file, join(dir, 'linked'))
  await mockReplace(t).replaceFile(file, 'new', 0o600)
  t.equal(fs.readFileSync(file, 'utf8'), 'new')
  t.equal(fs.readFileSync(join(dir, 'linked'), 'utf8'), 'new')
})

t.test('does not replace a read-only file', {
  skip: process.getuid?.() === 0 && 'root can write to a read-only file',
}, async t => {
  const dir = t.testdir({ npmrc: 'old' })
  const file = join(dir, 'npmrc')
  fs.chmodSync(file, 0o444)
  await t.rejects(mockReplace(t).replaceFile(file, 'new', 0o600), { syscall: 'open' })
  t.equal(fs.readFileSync(file, 'utf8'), 'old')
  fs.chmodSync(file, 0o666)
})

t.test('writes to the file itself when it cannot be replaced', async t => {
  const failures = {
    'read-only directory': { writeFile: 'EACCES' },
    'read-only file system': { writeFile: 'EROFS' },
    'owner that cannot be set': { chown: 'EINVAL' },
    'bind mount': { rename: 'EBUSY' },
    'file in use on Windows': { rename: 'EPERM', rm: 'EPERM' },
  }
  for (const [name, codes] of Object.entries(failures)) {
    await t.test(name, async t => {
      const dir = t.testdir({ npmrc: 'old' })
      const file = join(dir, 'npmrc')
      const mocks = {
        // report another owner, so that chown is called
        stat: async (path) => Object.assign(await fs.promises.stat(path),
          path.endsWith('.swp') ? { uid: 1234 } : {}),
        chown: async () => {},
      }
      for (const [fn, code] of Object.entries(codes)) {
        mocks[fn] = async (path, ...args) =>
          path.endsWith('.swp') ? fail(code)() : fs.promises[fn](path, ...args)
      }
      await mockReplace(t, mocks).replaceFile(file, 'new', 0o600)
      t.equal(fs.readFileSync(file, 'utf8'), 'new')
    })
  }
})

t.test('never replaces something that is not a regular file', async t => {
  const { replaceFile, called } = mockReplace(t, {
    realpath: async (path) => path,
    open: async () => ({ close: async () => {} }),
    writeFile: async () => {},
    chmod: async () => {},
  })
  await replaceFile(devNull, 'new', 0o600)
  t.strictSame(called('rename'), [])
  t.strictSame(called('writeFile').map(c => c[1]), [devNull])
})

t.test('keeps the owner and the group of the file', async t => {
  for (const owner of [{ uid: 1234 }, { gid: 5678 }]) {
    await t.test(Object.keys(owner)[0], async t => {
      const dir = t.testdir({ npmrc: 'old' })
      const file = join(dir, 'npmrc')
      const { uid, gid } = { ...fs.statSync(file), ...owner }
      const { replaceFile, calls } = mockReplace(t, {
        chown: async () => {},
        stat: async (path) => Object.assign(await fs.promises.stat(path),
          path.endsWith('.swp') ? {} : owner),
      })
      await replaceFile(file, 'new', 0o600)
      t.match(calls, [['writeFile'], ['chown', /\.swp$/, uid, gid], ['rename']])
      t.equal(fs.readFileSync(file, 'utf8'), 'new')
    })
  }
})
