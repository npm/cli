const t = require('tap')
const mockGlobals = require('@npmcli/mock-globals')
const tmock = require('../fixtures/tmock')
const { spawnSync } = require('node:child_process')
const { resolve, join } = require('node:path')

const mockPrefix = async (t, globalPrefix) => {
  const logs = []
  const errors = []
  const exits = []
  mockGlobals(t, {
    'console.log': (...msg) => logs.push(msg),
    'console.error': (...msg) => errors.push(msg),
    'process.exit': (code) => exits.push(code),
  })
  tmock(t, '{BIN}/npm-prefix.js', { '{LIB}/cli/global-prefix.js': globalPrefix })
  await new Promise(r => setImmediate(r))
  return { logs, errors, exits }
}

t.test('prints the global prefix', async t => {
  const { logs, errors, exits } = await mockPrefix(t, async () => '/global/prefix')
  t.strictSame(logs, [['/global/prefix']])
  t.strictSame(errors, [])
  t.strictSame(exits, [])
})

t.test('exits 1 if the global prefix cannot be determined', async t => {
  const err = new Error('bad config')
  const { logs, errors, exits } = await mockPrefix(t, async () => {
    throw err
  })
  t.strictSame(logs, [])
  t.strictSame(errors, [[err]])
  t.strictSame(exits, [1])
})

const prefixScript = resolve(__dirname, '../../bin/npm-prefix.js')

t.test('shim prefix discovery ignores project-controlled configuration', async t => {
  for (const { projectConfig, source = 'default' } of [
    { projectConfig: 'prefix=./selected-cli' },
    { projectConfig: 'pre${UNSET_VAR?}fix=./selected-cli' },
    { projectConfig: 'userconfig=./other.npmrc' },
    { projectConfig: 'globalconfig=./other.npmrc' },
    { projectConfig: 'userconfig=./other.npmrc', source: 'user' },
    { projectConfig: 'globalconfig=./other.npmrc', source: 'global' },
    { projectConfig: 'userconfig=./other.npmrc', source: 'env' },
  ]) {
    await t.test(`${source} prefix with ${projectConfig}`, t => {
      const path = t.testdir()
      const defaultPrefix = join(path, 'default-prefix')
      const trustedPrefix = source === 'default' ? defaultPrefix : join(path, 'trusted-prefix')
      t.testdir({
        project: {
          node_modules: {},
          '.npmrc': projectConfig,
          'other.npmrc': 'prefix=./selected-cli',
        },
        home: {
          '.npmrc': source === 'user' ? `prefix=${trustedPrefix}` : '',
        },
        'default-prefix': {
          etc: {
            npmrc: source === 'global' ? `prefix=${trustedPrefix}` : '',
          },
        },
      })
      const result = spawnSync(process.execPath, [prefixScript], {
        cwd: join(path, 'project'),
        env: {
          HOME: join(path, 'home'),
          USERPROFILE: join(path, 'home'),
          PREFIX: defaultPrefix,
          ...(source === 'env' ? { npm_config_prefix: trustedPrefix } : {}),
        },
        encoding: 'utf8',
      })
      t.equal(result.status, 0, 'prefix discovery succeeds')
      t.equal(result.stderr, '', 'project configuration is not loaded')
      t.equal(result.stdout.trim(), trustedPrefix, 'only trusted configuration selects the CLI')
      t.end()
    })
  }
})
