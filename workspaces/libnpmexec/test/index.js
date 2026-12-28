const t = require('tap')
const { setup } = require('./fixtures/setup.js')

t.test('no args', async t => {
  t.plan(1)

  const { exec } = setup(t, {
    mocks: {
      '../../lib/run-script': ({ args }) => {
        t.ok(args.length === 0, 'should call run-script with no args')
      },
    },
  })

  await exec()
})

t.test('separates the execution package metadata path from the install path', async t => {
  const paths = []
  const { exec } = setup(t, {
    mocks: {
      '../../lib/run-script': ({ path, runPath, flatOptions }) => {
        paths.push({ path, runPath })
        t.notOk('runPackagePath' in flatOptions, 'execution metadata path does not leak into flat options')
      },
    },
  })

  await exec({ path: '/project', runPath: '/project/nested' })
  await exec({ path: '/project', runPath: '/project/workspace', runPackagePath: '/project/workspace' })
  t.same(paths, [
    { path: '/project', runPath: '/project/nested' },
    { path: '/project/workspace', runPath: '/project/workspace' },
  ])
})
