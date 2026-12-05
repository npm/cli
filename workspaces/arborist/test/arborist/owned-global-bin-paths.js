const { basename, join, relative, resolve } = require('node:path')
const t = require('tap')

const bin = resolve('prefix', 'bin')
const packagePath = resolve('prefix', 'node_modules', 'owner')
const mock = (t, platform, readlink) => t.mock('../../lib/arborist/owned-global-bin-paths.js', {
  'node:process': { platform },
  'node:fs/promises': { readlink },
})

t.test('keeps Windows shims without reading links', async t => {
  const ownedGlobalBinPaths = mock(t, 'win32', () => t.fail('unexpected readlink'))
  const binPaths = [join(bin, 'command'), join(bin, 'command.cmd'), join(bin, 'command.ps1')]
  t.same(await ownedGlobalBinPaths({ path: packagePath, binPaths }), binPaths)
})

t.test('keeps only symlinks that target the package', async t => {
  const targets = {
    absolute: join(packagePath, 'cli.js'),
    relative: relative(bin, join(packagePath, 'cli.js')),
    other: join(packagePath + '-other', 'cli.js'),
  }
  const errors = { missing: 'ENOENT', regular: 'EINVAL' }
  const ownedGlobalBinPaths = mock(t, 'linux', async path => {
    const name = basename(path)
    if (errors[name]) {
      throw Object.assign(new Error(name), { code: errors[name] })
    }
    return targets[name]
  })
  const binPaths = ['absolute', 'relative', 'other', 'missing', 'regular'].map(name => join(bin, name))
  t.same(await ownedGlobalBinPaths({ path: packagePath, binPaths }), binPaths.slice(0, 2))
})

t.test('propagates unexpected readlink errors', async t => {
  const error = Object.assign(new Error('permission denied'), { code: 'EACCES' })
  const ownedGlobalBinPaths = mock(t, 'linux', async () => {
    throw error
  })
  await t.rejects(ownedGlobalBinPaths({ path: packagePath, binPaths: [join(bin, 'cmd')] }), error)
})
