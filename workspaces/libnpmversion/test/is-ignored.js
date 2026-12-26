const t = require('tap')
const { spawn } = require('@npmcli/git')
const isIgnored = require('../lib/is-ignored.js')

t.test('ask git if it would add the package', async t => {
  const pkg = { 'package.json': '{}' }
  const cwd = t.testdir({ '.gitignore': 'dist', dist: pkg, sub: pkg })
  await spawn(['init'], { cwd })

  t.equal(await isIgnored({ path: `${cwd}/sub`, cwd }), false)
  t.equal(await isIgnored({ path: `${cwd}/dist`, cwd }), true)

  await spawn(['add', '--force', 'dist'], { cwd })
  t.equal(await isIgnored({ path: `${cwd}/dist`, cwd }), true, 'tracked in an ignored folder')

  t.equal(await isIgnored({ path: `${cwd}/missing`, cwd }), false, 'other git errors')
})
