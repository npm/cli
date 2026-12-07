const t = require('tap')
const tmock = require('../../fixtures/tmock')

t.test('workspace updates reuse a policy resolved before modifying manifests', async t => {
  let options
  const updateWorkspaces = tmock(t, '{LIB}/utils/update-workspaces.js', {
    '@npmcli/arborist': function (opts) {
      options = opts
      this.reify = async () => {}
    },
    '{LIB}/utils/resolve-allow-scripts.js': async () => {
      throw new Error('the prepared policy must not be resolved a second time')
    },
    '{LIB}/utils/reify-finish.js': async () => {},
  })
  await updateWorkspaces({
    config: { isDefault: () => true },
    flatOptions: { strictAllowScripts: true, workspacesUpdate: true },
    localPrefix: '/project',
    npm: {},
    workspaces: ['a'],
    scriptPolicy: { native: false },
  })
  t.strictSame(options.strictAllowScriptsPolicy, { native: false })
  t.equal(options.allowScripts, undefined, 'scripts run with the default-mode policy')
})

t.test('strict workspace updates review with the resolved project script policy', async t => {
  let options
  let reifyOptions
  const FakeArborist = function (opts) {
    options = opts
    this.reify = async reifyOpts => {
      reifyOptions = reifyOpts
    }
  }
  const updateWorkspaces = tmock(t, '{LIB}/utils/update-workspaces.js', {
    '@npmcli/arborist': FakeArborist,
    '{LIB}/utils/resolve-allow-scripts.js': async () => ({ policy: { native: true } }),
    '{LIB}/utils/reify-finish.js': async () => {},
  })

  await updateWorkspaces({
    config: { isDefault: () => true },
    flatOptions: { strictAllowScripts: true, workspacesUpdate: true },
    localPrefix: '/project',
    npm: {},
    workspaces: ['owner'],
  })
  t.strictSame(options.strictAllowScriptsPolicy, { native: true })
  t.strictSame(reifyOptions.strictAllowScriptsPolicy, { native: true })
  t.equal(options.allowScripts, undefined, 'scripts run with the default-mode policy')
})
