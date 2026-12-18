const t = require('tap')
const timers = require('node:timers/promises')
const tmock = require('../../fixtures/tmock')
const mockLogs = require('../../fixtures/mock-logs')
const mockGlobals = require('@npmcli/mock-globals')
const { inspect } = require('node:util')

const mockDisplay = async (t, { mocks, load } = {}) => {
  const procLog = require('proc-log')

  const logs = mockLogs()

  const Display = tmock(t, '{LIB}/utils/display', mocks)
  const display = new Display(logs.streams)
  const displayLoad = async (opts) => display.load({
    loglevel: 'silly',
    stderrColor: false,
    stdoutColor: false,
    heading: 'npm',
    ...opts,
  })

  if (load !== false) {
    await displayLoad(load)
  }

  t.teardown(() => display.off())
  return {
    ...procLog,
    display,
    displayLoad,
    ...logs.logs,
  }
}

t.test('can log cleanly', async (t) => {
  const { log, logs } = await mockDisplay(t)

  log.error('', 'test\x00message')
  log.info('', 'fetch DELETE 200 https://registry.npmjs.org/-/user/token/npm_000000000000000000000000000000000000 477ms')
  t.match(logs.error, ['test^@message'])
  t.match(logs.info, ['fetch DELETE 200 https://registry.npmjs.org/-/user/token/npm_*** 477ms'])
})

t.test('can handle special eresolves', async (t) => {
  const explains = []
  const { log, logs } = await mockDisplay(t, {
    mocks: {
      '{LIB}/utils/explain-eresolve.js': {
        explain: (...args) => {
          explains.push(args)
          return 'EXPLAIN'
        },
      },
    },
  })

  log.warn('ERESOLVE', 'hello', { some: 'object' })
  t.strictSame(logs.warn, ['ERESOLVE hello', 'EXPLAIN'])
  t.match(explains, [[{ some: 'object' }, Function, 2]])
})

t.test('can buffer output when paused', async t => {
  const { displayLoad, outputs, output } = await mockDisplay(t, {
    load: false,
  })

  output.buffer('Message 1')
  output.standard('Message 2')

  t.strictSame(outputs, [])
  await displayLoad()
  t.strictSame(outputs, ['Message 1', 'Message 2'])
})

t.test('shows package progress by default when progress is enabled', async (t) => {
  const { log, logs, outputs, outputErrors, output, input } = await mockDisplay(t, {
    load: {
      progress: true,
    },
  })

  log.error('', 'before input')
  output.standard('before input')

  process.emit('progress', 'reify', { name: 'reify', value: 0, total: 101, done: false })
  process.emit('progress', 'reify:foo:node_modules/foo', { name: 'reify:foo', value: 100, total: 100, done: true })

  const end = input.start()
  log.error('', 'during input')
  output.standard('during input')
  end()

  process.emit('progress', 'reify', { name: 'reify', value: 1, total: 102, done: false })
  process.emit('progress', 'reify:bar:node_modules/bar', { name: 'reify:bar', value: 100, total: 100, done: true })
  process.emit('progress', 'reify', { name: 'reify', value: 102, total: 102, done: true })

  log.error('', 'after input')
  output.standard('after input')

  const err = outputErrors.join('')
  t.match(err, '📦 [1/1] foo')
  t.match(err, '📦 [2/2] bar')
  t.notMatch(err, /\n📦 \[1\/1\] foo\n/)
  t.strictSame(logs, ['error before input', 'error during input', 'error after input'])
  t.strictSame(outputs, ['before input', 'during input', 'after input'])
})

t.test('can show package progress', async (t) => {
  const { outputErrors, display, outputs } = await mockDisplay(t, {
    load: {
      progress: true,
    },
  })

  process.emit('progress', 'idealTree:foo', { name: 'idealTree:foo', actualValue: 1, actualTotal: 1, done: true })
  process.emit('progress', 'reify', { name: 'reify', value: 0, total: 102, done: false })
  process.emit('progress', 'reify:very-long-package-name:node_modules/very-long-package-name', {
    name: 'reify:very-long-package-name',
    actualValue: 1,
    actualTotal: 2,
    done: true,
  })
  process.emit('progress', 'reify:zod:node_modules/zod', { name: 'reify:zod', actualValue: 2, actualTotal: 2, done: true })
  // duplicate completion should be ignored
  process.emit('progress', 'reify:zod:node_modules/zod', { name: 'reify:zod', actualValue: 2, actualTotal: 2, done: true })
  process.emit('progress', 'reify', { name: 'reify', value: 102, total: 102, done: true })

  const err = outputErrors.join('')
  t.match(err, '📦 [1/2] very-long-package-name')
  t.match(err, '📦 [2/2] zod')
  t.notMatch(err, '[1/2] very-long-package-name\n')
  t.notMatch(err, '[2/2] zod\n')
  t.notMatch(err, '[3/')
  t.notMatch(err, 'idealTree')
  t.notMatch(err, 'very-long-package-namezod')
  t.strictSame(outputs, [])

  // ensure progress handler is finalized/clean
  display.off()
})

t.test('package progress uses single-line fallback rendering', async (t) => {
  const { PassThrough } = require('node:stream')
  const Display = tmock(t, '{LIB}/utils/display')
  const chunks = []
  const stderr = new PassThrough()
  stderr.isTTY = true
  stderr.write = (c) => {
    chunks.push(String(c))
    return true
  }
  const stdout = new PassThrough()
  stdout.isTTY = true
  stdout.write = () => true
  const display = new Display({ stderr, stdout })
  t.teardown(() => display.off())
  await display.load({
    progress: true,
    loglevel: 'notice',
    heading: 'npm',
    stdoutColor: false,
    stderrColor: false,
    unicode: true,
    timing: false,
    json: false,
  })

  process.emit('progress', 'reify', { value: 0, total: 102, done: false })
  process.emit('progress', 'reify:very-long-package-name', { name: 'reify:very-long-package-name', value: 100, total: 100, done: true })
  process.emit('progress', 'reify:zod', { name: 'reify:zod', value: 100, total: 100, done: true })
  process.emit('progress', 'reify', { value: 102, total: 102, done: true })

  const out = chunks.join('')
  t.match(out, /\r📦 \[1\/2\] very-long-package-name/)
  t.match(out, /\r📦 \[2\/2\] zod/)
  t.notMatch(out, /very-long-package-name\n/)
  // stale chars from longer name are overwritten with spaces on fallback terminals
  t.match(out, /zod\s+/)
  t.ok(!out.includes('very-long-package-namezod'))
})

t.test('package progress ignores invalid events and duplicates', async (t) => {
  const { outputErrors, display } = await mockDisplay(t, { load: { progress: true } })

  process.emit('progress', 123, { done: true })
  process.emit('progress', 'reify:foo', null)
  process.emit('progress', 'reify:foo', { name: 'reify:foo', done: false })
  process.emit('progress', 'idealTree:foo', { name: 'idealTree:foo', done: true })
  process.emit('progress', 'reify', { value: 0, total: 102, done: false })
  process.emit('progress', 'reify:foo', { name: 'reify:foo', value: 100, total: 100, done: true })
  process.emit('progress', 'reify:foo', { name: 'reify:foo', value: 100, total: 100, done: true })
  process.emit('progress', 'reify', { value: 102, total: 102, done: true })
  // after completion inactive state ignores package updates
  process.emit('progress', 'reify:bar', { name: 'reify:bar', value: 100, total: 100, done: true })

  const err = outputErrors.join('')
  t.match(err, '📦 [1/2] foo')
  t.notMatch(err, 'bar')
  t.notMatch(err, 'idealTree')
  display.off()
})

t.test('package progress reload resets active state and off clears line', async (t) => {
  const { outputErrors, display } = await mockDisplay(t, { load: { progress: true } })

  process.emit('progress', 'reify', { value: 0, total: 101, done: false })
  process.emit('progress', 'reify:foo', { name: 'reify:foo', value: 100, total: 100, done: true })
  // reload while active exercises disable+enable/reset path
  await display.load({ progress: true, loglevel: 'silly', stderrColor: false, stdoutColor: false, heading: 'npm' })
  process.emit('progress', 'reify', { value: 0, total: 101, done: false })
  process.emit('progress', 'reify:bar', { name: 'reify:bar', value: 100, total: 100, done: true })
  display.off()

  const err = outputErrors.join('')
  t.match(err, 'foo')
  t.match(err, 'bar')
})

t.test('package progress does not render on non-tty stderr without cursor methods', async (t) => {
  const { PassThrough } = require('node:stream')
  const Display = tmock(t, '{LIB}/utils/display')
  const chunks = []
  const stderr = new PassThrough()
  stderr.isTTY = false
  stderr.write = (c) => { chunks.push(String(c)); return true }
  const stdout = new PassThrough()
  stdout.isTTY = true
  stdout.write = () => true
  const display = new Display({ stderr, stdout })
  t.teardown(() => display.off())
  await display.load({ progress: true, loglevel: 'notice', heading: 'npm', stdoutColor: false, stderrColor: false, unicode: true, timing: false, json: false })
  process.emit('progress', 'reify', { value: 0, total: 101, done: false })
  process.emit('progress', 'reify:foo', { name: 'reify:foo', value: 100, total: 100, done: true })
  process.emit('progress', 'reify', { value: 101, total: 101, done: true })
  t.equal(chunks.join(''), '')
})

t.test('handles log throwing', async (t) => {
  class ThrowInspect {
    #crashes = 0;

    [inspect.custom] () {
      throw new Error(`Crashed ${++this.#crashes}`)
    }
  }

  const errors = []
  mockGlobals(t, { 'console.error': (...msg) => errors.push(msg) })

  const { log, logs } = await mockDisplay(t)

  log.error('woah', new ThrowInspect())

  t.strictSame(logs.error, [])
  t.equal(errors.length, 1)
  t.match(errors[0], [
    'attempt to log crashed',
    new Error('Crashed 1'),
    new Error('Crashed 2'),
  ])
})

t.test('incorrect levels', async t => {
  const { outputs } = await mockDisplay(t)
  process.emit('output', 'not a real level')
  t.strictSame(outputs, [], 'output is ignored')
})

t.test('notice deduplication', async t => {
  const { log, logs, display } = await mockDisplay(t, {
    load: { loglevel: 'notice' },
  })

  // Log the same notice multiple times - should be deduplicated
  log.notice('', 'This is a duplicate notice')
  log.notice('', 'This is a duplicate notice')
  log.notice('', 'This is a duplicate notice')

  // Should only appear once in logs
  t.equal(logs.notice.length, 1, 'notice appears only once')
  t.strictSame(logs.notice, ['This is a duplicate notice'])

  // Different notice should appear
  log.notice('', 'This is a different notice')
  t.equal(logs.notice.length, 2, 'different notice is shown')
  t.strictSame(logs.notice, [
    'This is a duplicate notice',
    'This is a different notice',
  ])

  // Same notice with different title should appear
  log.notice('title', 'This is a duplicate notice')
  t.equal(logs.notice.length, 3, 'notice with different title is shown')
  t.match(logs.notice[2], /title.*This is a duplicate notice/)

  // Log the first notice again - should still be deduplicated
  log.notice('', 'This is a duplicate notice')
  t.equal(logs.notice.length, 3, 'original notice still deduplicated')

  // Call off() to simulate end of command and clear deduplication
  display.off()

  // Create a new display instance to simulate a new command
  const logsResult = mockLogs()
  const Display = tmock(t, '{LIB}/utils/display')
  const display2 = new Display(logsResult.streams)
  await display2.load({
    loglevel: 'silly',
    stderrColor: false,
    stdoutColor: false,
    heading: 'npm',
  })
  t.teardown(() => display2.off())

  // Log the same notice again - should appear since deduplication was cleared
  log.notice('', 'This is a duplicate notice')
  t.equal(logsResult.logs.logs.notice.length, 1, 'notice appears after display.off() clears deduplication')
  t.strictSame(logsResult.logs.logs.notice, ['This is a duplicate notice'])
})

t.test('notice deduplication does not apply in verbose mode', async t => {
  const { log, logs } = await mockDisplay(t, {
    load: { loglevel: 'verbose' },
  })

  // Log the same notice multiple times in verbose mode
  log.notice('', 'Repeated notice')
  log.notice('', 'Repeated notice')
  log.notice('', 'Repeated notice')

  // Should appear all three times in verbose mode
  t.equal(logs.notice.length, 3, 'all notices appear in verbose mode')
  t.strictSame(logs.notice, [
    'Repeated notice',
    'Repeated notice',
    'Repeated notice',
  ])
})

t.test('Display.clean', async (t) => {
  const { output, outputs, clearOutput } = await mockDisplay(t)

  class CustomObj {
    #inspected

    constructor (val) {
      this.#inspected = val
    }

    [inspect.custom] () {
      return this.#inspected
    }
  }

  const tests = [
    [477, '477'],
    [null, 'null'],
    [NaN, 'NaN'],
    [true, 'true'],
    [undefined, 'undefined'],
    ['🚀', '🚀'],
    // Cover the bounds of each range and a few characters from inside each range
    // \x00 through \x1f
    ['hello\x00world', 'hello^@world'],
    ['hello\x07world', 'hello^Gworld'],
    ['hello\x1bworld', 'hello^[world'],
    ['hello\x1eworld', 'hello^^world'],
    ['hello\x1fworld', 'hello^_world'],
    // \x7f is C0
    ['hello\x7fworld', 'hello^?world'],
    // \x80 through \x9f
    ['hello\x80world', 'hello^@world'],
    ['hello\x87world', 'hello^Gworld'],
    ['hello\x9eworld', 'hello^^world'],
    ['hello\x9fworld', 'hello^_world'],
    // Allowed C0
    ['hello\tworld', 'hello\tworld'],
    ['hello\nworld', 'hello\nworld'],
    ['hello\vworld', 'hello\vworld'],
    ['hello\rworld', 'hello\rworld'],
    // Allowed SGR
    ['hello\x1b[38;5;254mworld', 'hello\x1b[38;5;254mworld'],
    ['hello\x1b[mworld', 'hello\x1b[mworld'],
    // Unallowed CSI / OSC
    ['hello\x1b[2Aworld', 'hello^[[2Aworld'],
    ['hello\x9b[2Aworld', 'hello^[[2Aworld'],
    ['hello\x9decho goodbye\x9cworld', 'hello^]echo goodbye^\\world'],
    // This is done twice to ensure we define inspect.custom as writable
    [{ test: 'object' }, "{ test: 'object' }"],
    // Make sure custom util.inspect doesn't bypass our cleaning
    [new CustomObj(NaN), 'NaN'],
    [new CustomObj(null), 'null'],
    [new CustomObj(477), '477'],
    [new CustomObj({ custom: 'rend\x00ering' }), "{ custom: 'rend\\x00ering' }"],
    [new CustomObj('custom\x00rendering'), 'custom^@rendering'],
    [new CustomObj(undefined), 'undefined'],
    // UTF-16 form of 8-bit C1
    ['hello\xc2\x9bworld', 'hello\xc2^[world'],
  ]

  for (const [dirty, clean] of tests) {
    output.standard(dirty)
    t.equal(outputs[0], clean)
    clearOutput()
  }
})

t.test('json output redacts by default', async t => {
  // Do not set redact: false globally in the json flush path of display.js.
  // If a command needs unredacted output (e.g. UUIDs), pass
  // { [META]: true, redact: false } at the call site via output.standard().
  const { META } = require('proc-log')
  const { output, outputs, clearOutput } = await mockDisplay(t)

  output.buffer({
    url: 'https://registry.npmjs.org/',
    id: '550e8400-e29b-41d4-a716-446655440000',
  })
  output.flush({ [META]: true, json: true })

  t.equal(outputs.length, 1, 'one output')
  const parsed = JSON.parse(outputs[0])
  t.equal(parsed.id, '***', 'uuid values are redacted in json output')

  // commands that need unredacted output should use output.standard
  // with redact: false at the call site instead of disabling globally
  clearOutput()
  output.standard(
    JSON.stringify({ id: '550e8400-e29b-41d4-a716-446655440000' }, null, 2),
    { [META]: true, redact: false }
  )
  const inlineParsed = JSON.parse(outputs[0])
  t.equal(inlineParsed.id, '550e8400-e29b-41d4-a716-446655440000',
    'inline redact: false preserves uuid values')
})

t.test('prompt functionality', async t => {
  t.test('regular prompt completion works', async t => {
    const { input } = await mockDisplay(t)

    const result = await input.read(() => Promise.resolve('user-input'))

    t.equal(result, 'user-input', 'should return the input result')
  })

  t.test('silent prompt completion works', async t => {
    const { input } = await mockDisplay(t)

    const result = await input.read(
      () => Promise.resolve('secret-password'),
      { silent: true }
    )

    t.equal(result, 'secret-password', 'should return the input result for silent prompts')
  })

  t.test('metadata is correctly passed through', async t => {
    const { input } = await mockDisplay(t)

    await input.read(
      () => Promise.resolve('result1'),
      { silent: false }
    )
    t.pass('should handle silent false option')

    await input.read(
      () => Promise.resolve('result2'),
      {}
    )
    t.pass('should handle empty options')

    await input.read(
      () => Promise.resolve('result3'),
      { silent: true }
    )
    t.pass('should handle silent true option')
  })
})
