const t = require('tap')
const { existsSync } = require('node:fs')
const { resolve } = require('node:path')
const PackageJson = require('@npmcli/package-json')
const realRunScript = require('@npmcli/run-script')

const mockRunScript = async (t, mocks, { level = 0 } = {}) => {
  const mockedRunScript = t.mock('../lib/run-script.js', mocks)
  const { Chalk } = await import('chalk')

  const outputs = []
  const handleOutput = (_level, msg) => {
    if (_level === 'standard') {
      outputs.push(msg)
    }
  }
  process.on('output', handleOutput)
  t.teardown(() => process.off('output', handleOutput))

  const logs = []
  const handleLog = (_level, title, msg) => {
    logs.push(`${_level} ${title} ${msg}`)
  }
  process.on('log', handleLog)
  t.teardown(() => process.off('log', handleLog))

  const runScript = (opts) => mockedRunScript({
    args: [],
    call: '',
    path: '',
    runPath: '',
    shell: process.platform === 'win32'
      ? process.env.ComSpec || 'cmd'
      : process.env.SHELL || 'sh',
    ...opts,
    flatOptions: { chalk: new Chalk({ level }), ...opts?.flatOptions },
  })
  return { runScript, outputs, logs }
}

t.test('no package.json', async t => {
  t.plan(1)

  const path = t.testdir({
    'package.json': JSON.stringify({
      name: 'pkg',
    }),
  })
  const { runScript } = await mockRunScript(t, {
    'ci-info': { isCI: false },
    '@npmcli/run-script': async () => {
      t.ok('should call run-script')
    },
    '../lib/no-tty.js': () => false,
  })

  await runScript({ path })
})

t.test('colorized interactive mode msg', async t => {
  t.plan(2)

  const { runScript, outputs } = await mockRunScript(t, {
    'ci-info': { isCI: false },
    '@npmcli/run-script': async () => {
      t.ok('should call run-script')
    },
    '../lib/no-tty.js': () => false,
  }, { level: 3 })

  await runScript({
    runPath: '/foo/',
  })
  t.matchSnapshot(outputs.join('\n'), 'should print colorized output')
})

t.test('no color interactive mode msg', async t => {
  t.plan(2)

  const { runScript, outputs } = await mockRunScript(t, {
    'ci-info': { isCI: false },
    '@npmcli/run-script': async () => {
      t.ok('should call run-script')
    },
    '../lib/no-tty.js': () => false,
  })

  await runScript({
    runPath: '/foo/',
  })
  t.matchSnapshot(outputs.join('\n'), 'should print non-colorized output')
})

t.test('no tty', async t => {
  t.plan(1)

  const { runScript } = await mockRunScript(t, {
    'ci-info': { isCI: false },
    '@npmcli/run-script': async () => {
      t.ok('should call run-script')
    },
    '../lib/no-tty.js': () => true,
  })

  await runScript()
})

t.test('ci env', async t => {
  const { runScript, logs } = await mockRunScript(t, {
    'ci-info': { isCI: true },
    '@npmcli/run-script': async () => {
      throw new Error('should not call run-script')
    },
    '../lib/no-tty.js': () => false,

  })

  await runScript()

  t.equal(logs[0], 'warn exec Interactive mode disabled in CI environment')
})

t.test('isWindows', async t => {
  const { runScript } = await mockRunScript(t, {
    'ci-info': { isCI: true },
    '@npmcli/run-script': async () => {
      t.ok('should call run-script')
    },
    '../lib/is-windows.js': true,
  })

  await runScript({ args: ['test'] })
  // need both arguments and no arguments for code coverage
  await runScript()
})

t.test('escapes executable name to neutralize shell metacharacters', async t => {
  let pkg
  const { runScript } = await mockRunScript(t, {
    'ci-info': { isCI: true },
    '@npmcli/run-script': async (opts) => {
      pkg = opts.pkg
    },
    '../lib/is-windows.js': false,
  })

  await runScript({ args: [`evil'; touch pwned #`] })
  t.equal(pkg.scripts.npx, `'evil'\\''; touch pwned #'`)
})

t.test('isNotWindows', async t => {
  const { runScript } = await mockRunScript(t, {
    'ci-info': { isCI: true },
    '@npmcli/run-script': async () => {
      t.ok('should call run-script')
    },
    '../lib/is-windows.js': false,
  })

  await runScript({ args: ['test'] })
  // need both arguments and no arguments for code coverage
  await runScript()
})

t.test('escapes cmd.exe executable tokens', async t => {
  for (const scriptShell of ['cmd', 'CMD.EXE', 'C:\\Windows\\System32\\cmd.exe']) {
    const { runScript } = await mockRunScript(t, {
      '@npmcli/run-script': async ({ pkg, args }) => {
        t.equal(pkg.scripts.npx, '^"bin^&echo^ injected^"')
        t.same(args, ['an argument', 'literal&argument'])
      },
      '../lib/is-windows.js': false,
    })
    await runScript({
      args: ['bin&echo injected', 'an argument', 'literal&argument'],
      scriptShell,
    })
  }
})

t.test('defaults to cmd when ComSpec is unavailable on Windows', async t => {
  const comSpec = process.env.ComSpec
  delete process.env.ComSpec
  t.teardown(() => {
    if (comSpec === undefined) {
      delete process.env.ComSpec
    } else {
      process.env.ComSpec = comSpec
    }
  })

  const { runScript } = await mockRunScript(t, {
    '@npmcli/run-script': async ({ pkg }) => {
      t.equal(pkg.scripts.npx, '^"if^"')
    },
    '../lib/is-windows.js': true,
  })
  await runScript({ args: ['if'] })
})

t.test('cmd.exe quoting preserves paths and literal metacharacters', async t => {
  const cases = [
    ['if', '^"if^"'],
    ['two words', '^"two^ words^"'],
    ['C:\\Program Files\\bin.cmd', '^"C:\\Program^ Files\\bin.cmd^"'],
    ["bin'name", '^"bin\'name^"'],
    ['bin(^);,=@', '^"bin^(^^^)^;^,^=^@^"'],
  ]
  let script
  const { runScript } = await mockRunScript(t, {
    '@npmcli/run-script': async ({ pkg }) => {
      script = pkg.scripts.npx
    },
  })
  for (const [command, expected] of cases) {
    await runScript({ args: [command], scriptShell: 'cmd.exe' })
    t.equal(script, expected, command)
  }
})

t.test('runs cmd.exe executables found on the bin path by absolute path on Windows', async t => {
  const pathExt = process.env.PATHEXT
  process.env.PATHEXT = '.CMD'
  t.teardown(() => {
    if (pathExt === undefined) {
      delete process.env.PATHEXT
    } else {
      process.env.PATHEXT = pathExt
    }
  })

  const path = t.testdir({ node_modules: { '.bin': { 'tool.CMD': '' } } })
  let script
  const { runScript } = await mockRunScript(t, {
    '@npmcli/run-script': async ({ pkg }) => {
      script = pkg.scripts.npx
    },
    '../lib/is-windows.js': true,
  })
  await runScript({ args: ['tool', '--version'], path, runPath: path, scriptShell: 'cmd.exe' })
  t.equal(
    script,
    `"${resolve(path, 'node_modules', '.bin', 'tool.CMD')}"`.replace(/[ ^&()<>|";,*?=@]/g, '^$&')
  )
})

t.test('looks up cmd.exe executables in the environment the script will run with', async t => {
  const dir = t.testdir({ cwd: {}, bin: { 'tool.EXE': '', 'tool.CMD': '' } })
  const runPath = resolve(dir, 'cwd')
  const env = { PATH: resolve(dir, 'bin'), PATHEXT: '.CMD;.EXE' }
  let options
  const { runScript } = await mockRunScript(t, {
    '@npmcli/run-script': async opts => {
      options = opts
    },
    '../lib/is-windows.js': true,
  })
  await runScript({
    args: ['tool'],
    flatOptions: { env },
    path: runPath,
    runPath,
    scriptShell: 'cmd.exe',
  })
  t.equal(
    options.pkg.scripts.npx,
    `"${resolve(dir, 'bin', 'tool.CMD')}"`.replace(/[ ^&()<>|";,*?=@]/g, '^$&')
  )
  t.same(options.env, env, 'env is passed on unchanged')
})

t.test('cmd.exe shims that use %~dp0 resolve their own folder', {
  skip: process.platform !== 'win32' && 'Windows only',
}, async t => {
  // pnpm writes shims like this, which read %~dp0 directly instead of through
  // cmd-shim's `CALL :find_dp0` (https://github.com/npm/cli/issues/10344)
  const path = t.testdir({
    node_modules: {
      '.bin': {
        'tool.cmd': '@node "%~dp0\\..\\tool\\bin\\tool.js" %*\r\n',
      },
      tool: {
        bin: { 'tool.js': 'console.log(JSON.stringify(process.argv.slice(2)))' },
      },
    },
  })
  const { runScript } = await mockRunScript(t, {
    '@npmcli/run-script': opts => realRunScript({ ...opts, stdio: 'pipe' }),
  })
  for (const args of [[], ['--version'], ['two words', 'literal&argument']]) {
    const result = await runScript({
      args: ['tool', ...args],
      path,
      runPath: path,
      scriptShell: 'cmd.exe',
    })
    t.same(JSON.parse(result.stdout), args)
  }
})

t.test('rejects cmd.exe executable tokens that cannot be quoted safely', async t => {
  const { runScript } = await mockRunScript(t, {
    '@npmcli/run-script': async () => t.fail('must not spawn'),
  })
  for (const command of [
    'bin%PATH%',
    'bin!PATH!',
    'bin" & echo injected',
    'bin\necho injected',
    'bin\recho injected',
    'bin\0name',
    'bin\tname',
  ]) {
    await t.rejects(runScript({ args: [command], scriptShell: 'cmd.exe' }), {
      code: 'EINVALIDCOMMAND',
      message: `Invalid executable name for cmd.exe: ${JSON.stringify(command)}`,
    })
  }
})

t.test('uses POSIX escaping for a POSIX shell on Windows', async t => {
  const { runScript } = await mockRunScript(t, {
    '@npmcli/run-script': async ({ pkg, args }) => {
      t.equal(pkg.scripts.npx, '\'bin$(echo injected)\'\\\'\'name\'')
      t.same(args, ["O'Brien"])
    },
    '../lib/is-windows.js': true,
  })
  await runScript({ args: ["bin$(echo injected)'name", "O'Brien"], scriptShell: 'bash' })
})

t.test('uses PowerShell invocation for PowerShell shells', async t => {
  for (const scriptShell of [
    'powershell',
    'pwsh.exe',
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    'C:/Program Files/PowerShell/7/pwsh.exe',
  ]) {
    const { runScript } = await mockRunScript(t, {
      '@npmcli/run-script': async ({ pkg, args }) => {
        t.equal(pkg.scripts.npx, "& 'bin''name; Write-Output injected' 'literal argument'")
        t.same(args, [], 'arguments must not receive POSIX escaping')
      },
    })
    await runScript({
      args: ["bin'name; Write-Output injected", 'literal argument'],
      scriptShell,
    })
  }
})

t.test('escapes Unicode PowerShell quote delimiters in normalized executable names', async t => {
  let script
  const { runScript } = await mockRunScript(t, {
    '@npmcli/run-script': async ({ pkg }) => {
      script = pkg.scripts.npx
    },
  })
  for (const quote of ['\u2018', '\u2019', '\u201a', '\u201b']) {
    const command = `bin${quote}; Write-Output unexpected; #`
    const pkg = await new PackageJson().fromContent({
      name: 'test',
      version: '1.0.0',
      bin: { [command]: 'bin.js' },
    }).normalize()
    t.same(Object.keys(pkg.content.bin), [command], 'name survives normalization')
    await runScript({ args: [command], scriptShell: 'pwsh' })
    t.equal(script, `& 'bin${quote}${quote}; Write-Output unexpected; #'`)
  }
})

t.test('uses PowerShell escaping for forwarded arguments', async t => {
  const { runScript } = await mockRunScript(t, {
    '@npmcli/run-script': async ({ pkg, args }) => {
      t.equal(pkg.scripts.npx, [
        "& 'tool'",
        "'O''Brien'",
        "'left\u2018\u2018quote'",
        "'right\u2019\u2019quote'",
        "'low\u201a\u201aquote'",
        "'reversed\u201b\u201bquote'",
        "''",
        "'literal$argument; & ` \"'",
        "'C:\\trailing\\'",
      ].join(' '))
      t.same(args, [], 'arguments must not receive POSIX escaping')
    },
  })
  await runScript({
    args: [
      'tool',
      "O'Brien",
      'left\u2018quote',
      'right\u2019quote',
      'low\u201aquote',
      'reversed\u201bquote',
      '',
      'literal$argument; & ` "',
      'C:\\trailing\\',
    ],
    scriptShell: 'powershell.exe',
  })
})

t.test('PowerShell executes inferred commands', {
  skip: process.platform !== 'win32' && 'Windows only',
}, async t => {
  const path = t.testdir()
  const args = ['two words', 'literal&argument', "O'Brien"]
  const { runScript } = await mockRunScript(t, {
    '@npmcli/run-script': opts => realRunScript({ ...opts, stdio: 'pipe' }),
  })
  const result = await runScript({
    args: [process.execPath, '-e', 'console.log(JSON.stringify(process.argv.slice(1)))', ...args],
    path,
    runPath: path,
    scriptShell: 'powershell.exe',
  })

  t.same(JSON.parse(result.stdout), args)
})

t.test('call remains a shell script and its arguments are not executable tokens', async t => {
  for (const scriptShell of ['sh', 'cmd.exe', 'powershell', 'pwsh.exe']) {
    const { runScript } = await mockRunScript(t, {
      '@npmcli/run-script': async ({ pkg, args }) => {
        t.equal(pkg.scripts.npx, 'echo first && echo second')
        t.same(args, ['an argument', '%literal%'])
      },
    })
    await runScript({
      call: 'echo first && echo second',
      args: ['an argument', '%literal%'],
      scriptShell,
    })
  }
})

t.test('normalized missing executable is not a shell script', async t => {
  const path = t.testdir()
  const windows = process.platform === 'win32'
  const commands = windows ? [
    'missing&echo injected>cli170-marker',
    'missing|echo injected>cli170-marker',
    'echo injected>cli170-marker',
  ] : [
    'missing$(echo injected>cli170-marker)',
    'missing`echo injected>cli170-marker`',
    "missing';echo injected>cli170-marker;#",
  ]
  const { runScript } = await mockRunScript(t, {
    '@npmcli/run-script': opts => realRunScript({ ...opts, stdio: 'pipe' }),
  })
  if (windows) {
    commands.push('%COMSPEC%', '!COMSPEC!')
  }
  for (const command of commands) {
    const pkg = await new PackageJson().fromContent({
      name: 'test',
      version: '1.0.0',
      bin: { [command]: 'bin.js' },
    }).normalize()
    t.same(Object.keys(pkg.content.bin), [command], 'payload survives normalization')
    await t.rejects(runScript({
      args: [command],
      path,
      runPath: path,
      scriptShell: windows ? 'cmd.exe' : 'sh',
    }), { code: /[%!]/.test(command) ? 'EINVALIDCOMMAND' : windows ? 1 : 127 })
    t.notOk(existsSync(resolve(path, 'cli170-marker')), 'no injected command ran')
  }
})

t.test('native executables receive literal arguments', async t => {
  const path = t.testdir()
  const args = ['two words', 'literal&argument', 'literal^argument', '"quoted"', "single'quote"]
  const { runScript } = await mockRunScript(t, {
    '@npmcli/run-script': opts => realRunScript({ ...opts, stdio: 'pipe' }),
  })
  const result = await runScript({
    args: [process.execPath, '-e', 'console.log(JSON.stringify(process.argv.slice(1)))', ...args],
    path,
    runPath: path,
    scriptShell: process.platform === 'win32' ? 'cmd.exe' : 'sh',
  })
  t.same(JSON.parse(result.stdout), args)
})
