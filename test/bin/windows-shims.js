const t = require('tap')
const { spawnSync } = require('node:child_process')
const { resolve, join, extname, basename } = require('node:path')
const { readFileSync, chmodSync, readdirSync, statSync } = require('node:fs')
const Diff = require('diff')
const { moveRemove } = require('rimraf')
const { sync: which } = require('which')
const { version } = require('../../package.json')

const readNonJsFiles = (dir) => readdirSync(dir).reduce((acc, shim) => {
  const p = join(dir, shim)
  if (extname(p) !== '.js' && !statSync(p).isDirectory()) {
    acc[shim] = readFileSync(p, 'utf-8')
  }
  return acc
}, {})

const ROOT = resolve(__dirname, '../..')
const BIN = join(ROOT, 'bin')
const SHIMS = readNonJsFiles(BIN)
const NODE_GYP = readNonJsFiles(join(BIN, 'node-gyp-bin'))
const SHIM_EXTS = [...new Set(Object.keys(SHIMS).map(p => extname(p)))]
const PACKAGE_NAME = 'test'
const PACKAGE_VERSION = '1.0.0'
const SCRIPT_NAME = 'args.js'
const STDIN_INPUT = 'shim input\r\nsecond line  '
const STDIN_CLI = `
  setTimeout(() => {
    console.error('stdin fixture timed out')
    process.exit(1)
  }, 30_000).unref()
  let input = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', chunk => {
    input += chunk
  })
  process.stdin.on('end', () => {
    console.log(JSON.stringify({ args: process.argv.slice(2), input: input.replace(/\\r?\\n$/, '') }))
  })
`

t.test('shim contents', t => {
  // these scripts should be kept in sync so this tests the contents of each
  // and does a diff to ensure the only differences between them are necessary
  const diffFiles = (npm, npx) => Diff.diffChars(npm, npx)
    .filter(v => v.added || v.removed)
    .reduce((acc, v) => {
      if (v.value.length === 1) {
        acc.letters.add(v.value.toUpperCase())
      } else {
        acc.diff.push(v.value)
      }
      return acc
    }, { diff: [], letters: new Set() })

  t.plan(SHIM_EXTS.length)

  t.test('bash', t => {
    const { diff, letters } = diffFiles(SHIMS.npm, SHIMS.npx)
    t.strictSame(diff, [])
    t.strictSame([...letters], ['M', 'X'], 'all other changes are m->x')
    t.end()
  })

  t.test('cmd', t => {
    const { diff, letters } = diffFiles(SHIMS['npm.cmd'], SHIMS['npx.cmd'])
    t.strictSame(diff, [])
    t.strictSame([...letters], ['M', 'X'], 'all other changes are m->x')
    t.end()
  })

  t.test('pwsh', t => {
    const { diff, letters } = diffFiles(SHIMS['npm.ps1'], SHIMS['npx.ps1'])
    t.strictSame(diff, [])
    t.strictSame([...letters], ['M', 'X'], 'all other changes are m->x')
    t.notMatch(SHIMS['npm.ps1'], /Invoke-Expression/, 'does not evaluate commands')
    t.notMatch(SHIMS['npx.ps1'], /Invoke-Expression/, 'does not evaluate commands')
    t.match(SHIMS['npm.ps1'], /\[ScriptBlock\]::Create/, 'evaluates arguments without interpolating paths')
    t.match(SHIMS['npx.ps1'], /\[ScriptBlock\]::Create/, 'evaluates arguments without interpolating paths')
    t.end()
  })
})

t.test('node-gyp', t => {
  // these files need to exist to avoid breaking yarn 1.x

  for (const [key, file] of Object.entries(NODE_GYP)) {
    t.match(file, /npm_config_node_gyp/, `${key} contains env var`)
    t.match(
      file,
      /[\\/]\.\.[\\/]\.\.[\\/]node_modules[\\/]node-gyp[\\/]bin[\\/]node-gyp\.js/,
      `${key} contains path`
    )
  }

  t.end()
})

t.test('run shims', t => {
  const path = join(t.testdir({
    "$(throw 'shim path evaluated')": {
      ...SHIMS,
      'node.exe': readFileSync(process.execPath),
      // simulate the state where one version of npm is installed
      // with node, but we should load the globally installed one
      'global-prefix': {
        node_modules: {
          npm: t.fixture('symlink', ROOT),
        },
      },
      // the real entry point of the shims, and a fake of the helper it uses to
      // find the global prefix: it ONLY returns the intended global prefix.
      // npm-prefix.js is the same, for the WSL path of the bash shims.
      node_modules: {
        npm: {
          bin: {
            'npm-shim.js': readFileSync(join(BIN, 'npm-shim.js'), 'utf-8'),
            'npm-prefix.js': `
              const { resolve } = require('path')
              console.log(process.env.NPM_SHIM_PREFIX || resolve(__dirname, '../../../global-prefix'))
            `,
            'npx-cli.js': `throw new Error('local npx should not be called')`,
            'npm-cli.js': `throw new Error('local npm should not be called')`,
          },
          lib: {
            cli: {
              'global-prefix.js': `
                const { resolve } = require('path')
                module.exports = async () =>
                  process.env.NPM_SHIM_PREFIX || resolve(__dirname, '../../../../global-prefix')
              `,
            },
          },
        },
      },
      // Test shim forwarding without run-script or npm exec consuming stdin.
      'stdin-prefix': {
        node_modules: {
          npm: {
            bin: {
              'npm-cli.js': STDIN_CLI,
              'npx-cli.js': STDIN_CLI,
            },
          },
        },
      },
      // test script returning all command line arguments
      [SCRIPT_NAME]: `#!/usr/bin/env node

        if (process.argv[2] === 'exit-7') {
          console.error('shim failure')
          process.exit(7)
        }
        process.argv.slice(2).forEach((arg) => console.log(arg))
      `,
      'stderr.js': `console.error('shim stderr')`,
      'fail.js': `console.error('shim failure')\nprocess.exit(7)`,
      // package.json for the test script
      'package.json': `
        {
          "name": "${PACKAGE_NAME}",
          "version": "${PACKAGE_VERSION}",
          "scripts": {
            "test": "node ${SCRIPT_NAME}",
            "stderr": "node stderr.js",
            "fail": "node fail.js"
          },
          "bin": "${SCRIPT_NAME}"
        }`,
    },
  }), "$(throw 'shim path evaluated')")

  // The removal of this fixture causes this test to fail when done with
  // the default tap removal. Using rimraf's `moveRemove` seems to make this
  // work reliably. Don't remove this line in the future without making sure
  // this test passes the full windows suite at least 3 consecutive times.
  t.teardown(() => moveRemove(join(path, 'node.exe')))

  const spawnPath = (cmd, args,
    { log, stdioString = true, file = false, prefix, ...opts } = {}) => {
    if (cmd.endsWith('bash.exe')) {
      // only cygwin *requires* the -l, but the others are ok with it
      args.unshift('-l')
    }
    const isPowerShell = cmd.toLowerCase().endsWith('powershell.exe') ||
      cmd.toLowerCase().endsWith('pwsh.exe')
    if (isPowerShell) {
      // pwsh *requires* the -Command, Windows PowerShell defaults to it
      // Explicitly propagate the script's exit code instead of the host's success/failure status.
      args = ['-NoProfile', '-NonInteractive', ...(file ? ['-File', ...args]
        : ['-Command', `${args.join(' ')}; exit $LASTEXITCODE`])]
    }
    const result = spawnSync(isPowerShell ? cmd : `"${cmd}"`, args, {
      // don't hit the registry for the update check
      env: {
        PATH: path,
        PATHEXT: process.env.PATHEXT,
        SystemRoot: process.env.SystemRoot,
        ComSpec: process.env.ComSpec,
        npm_config_update_notifier: 'false',
        npm_config_cache: join(path, 'cache'),
        NPM_SHIM_ARG: 'expanded value',
        NPM_SHIM_PREFIX: prefix,
      },
      cwd: path,
      windowsHide: true,
      shell: !isPowerShell,
      // Input is supplied inside -Command, not through the host's stdin.
      ...(isPowerShell ? { stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 } : {}),
      ...opts,
    })
    if (stdioString) {
      result.stdout = result.stdout?.toString()?.trim()
      result.stderr = result.stderr?.toString()?.trim()
    }
    return {
      status: result.status,
      signal: result.signal,
      stdout: result.stdout,
      stderr: result.stderr,
    }
  }

  const getWslVersion = (cmd) => {
    const defaultVersion = 1
    try {
      const opts = { shell: cmd, env: process.env }
      const wsl = spawnPath('wslpath', [`'${which('wsl')}'`], opts).stdout
      const distrosRaw = spawnPath(wsl, ['-l', '-v'], { ...opts, stdioString: false }).stdout
      const distros = spawnPath('iconv', ['-f', 'unicode'], { ...opts, input: distrosRaw }).stdout
      const distroArgs = distros
        .replace(/\r\n/g, '\n')
        .split('\n')
        .slice(1)
        .find(d => d.startsWith('*'))
        .replace(/\s+/g, ' ')
        .split(' ')
      return Number(distroArgs[distroArgs.length - 1]) || defaultVersion
    } catch {
      return defaultVersion
    }
  }

  for (const shim of Object.keys(SHIMS)) {
    chmodSync(join(path, shim), 0o755)
  }

  const {
    ProgramFiles = '/', SystemRoot = '/', NYC_CONFIG, WINDOWS_SHIMS_TEST, CYGWIN_ROOT,
  } = process.env
  const skipDefault = WINDOWS_SHIMS_TEST || process.platform === 'win32'
    ? null : 'test not relevant on platform'

  const shells = Object.entries({
    cmd: 'cmd',
    powershell: 'powershell',
    pwsh: 'pwsh',
    git: join(ProgramFiles, 'Git', 'bin', 'bash.exe'),
    'user git': join(ProgramFiles, 'Git', 'usr', 'bin', 'bash.exe'),
    wsl: join(SystemRoot, 'System32', 'bash.exe'),
    cygwin: CYGWIN_ROOT && join(CYGWIN_ROOT, 'bin', 'bash.exe'),
  }).map(([name, cmd]) => {
    let match = {}
    const skip = { reason: skipDefault, fail: WINDOWS_SHIMS_TEST }
    const isBash = name === 'cygwin' || cmd.endsWith('bash.exe')
    const testName = `${name} ${isBash ? 'bash' : ''}`.trim()

    if (!skip.reason && name === 'cygwin' && !CYGWIN_ROOT) {
      skip.reason = 'CYGWIN_ROOT is not set'
    }

    if (!skip.reason) {
      if (isBash) {
        try {
          // If WSL is installed, it *has* a bash.exe, but it fails if
          // there is no distro installed, so we need to detect that.
          if (spawnPath(cmd, ['-c', 'exit 0']).status !== 0) {
            throw new Error('not installed')
          }
          if (name === 'cygwin' && NYC_CONFIG) {
            throw new Error('does not play nicely with nyc')
          }
          // WSL version 1 does not work due to
          // https://github.com/microsoft/WSL/issues/2370
          if (name === 'wsl' && getWslVersion(cmd) === 1) {
            match = {
              status: 1,
              stderr: 'WSL 1 is not supported. Please upgrade to WSL 2 or above.',
              stdout: String,
            }
          }
        } catch (err) {
          skip.reason = err.message
        }
      } else {
        try {
          cmd = which(cmd)
        } catch {
          skip.reason = 'not installed'
        }
      }
    }

    return {
      match,
      cmd,
      name: testName,
      skip: {
        ...skip,
        reason: skip.reason ? `${testName} - ${skip.reason}` : null,
      },
    }
  })

  const matchCmd = (t, cmd, bin, match, params, expected, resultMatch = {},
    { file = false, pipelineInput, fullPath } = {}) => {
    const args = []
    const opts = {
      file,
      ...(pipelineInput ? {
        timeout: 60_000,
        prefix: join(path, 'stdin-prefix'),
      } : {}),
    }

    switch (basename(cmd).toLowerCase()) {
      case 'cmd.exe':
        cmd = `${bin}.cmd`
        break
      case 'bash.exe':
        // with a directory in $0 the shim starts node only once; without one
        // it finds npm through node, as a Cygwin login shell changes directory
        args.push(fullPath ? `"${join(path, bin).replaceAll('\\', '/')}"` : bin)
        break
      case 'powershell.exe':
      case 'pwsh.exe':
        if (pipelineInput) {
          args.push(`'${pipelineInput}' |`)
        }
        args.push(`${bin}.ps1`)
        break
      default:
        throw new Error('unknown shell')
    }

    const start = Date.now()
    const result = spawnPath(cmd, [...args, ...params], opts)
    const elapsed = Date.now() - start

    // run-script@11 emits its run banners as notice logs on stderr, e.g.
    // "npm notice run test@1.0.0 test". Strip them so we can assert on the
    // script's actual output.
    if (result.stderr) {
      result.stderr = result.stderr.toString()
        .split('\n')
        .filter(line => !line.startsWith('npm notice run'))
        .join('\n')
        .trim()
    }

    t.match(result, {
      status: 0,
      signal: null,
      stderr: '',
      stdout: expected,
      ...match,
      ...resultMatch,
    }, `${cmd} ${bin} ${params[0]} (${elapsed}ms)`)
  }

  // Array with command line parameters and expected output
  const tests = [
    { bin: 'npm', params: ['help'], expected: `npm@${version} ${ROOT}` },
    { bin: 'npx', params: ['--version'], expected: version },
    { bin: 'npm', params: ['test'], expected: '' },
    { bin: 'npm', params: [`test -- hello -p1 world -p2 "hello world" --q1=hello world --q2="hello world"`], expected: `hello\n-p1\nworld\n-p2\nhello world\n--q1=hello\nworld\n--q2=hello world` },
    { bin: 'npm', params: ['test -- a=1,b=2,c=3'], expected: `a=1,b=2,c=3` },
    { bin: 'npx', params: ['. -- a=1,b=2,c=3'], expected: `a=1,b=2,c=3` },
    { bin: 'npm', params: [`test -- 'hello world'`], expected: 'hello world', powershellOnly: true },
    { bin: 'npx', params: [`. -- 'hello world'`], expected: 'hello world', powershellOnly: true },
    { bin: 'npm', params: ['test -- $env:NPM_SHIM_ARG'], expected: 'expanded value', powershellOnly: true },
    { bin: 'npm', params: ['test -- hello` world'], expected: 'hello world', powershellOnly: true },
    { bin: 'npm', params: ['--version | ForEach-Object { "version=$_" }'], expected: `version=${version}`, powershellOnly: true },
    { bin: 'npm', params: ['run stderr 2> shim-error.txt; Get-Content shim-error.txt | Where-Object { $_ -eq "shim stderr" }'], expected: 'shim stderr', powershellOnly: true },
    { bin: 'npm', params: ['run fail'], expected: '', resultMatch: { status: 7, stderr: /shim failure/ }, powershellOnly: true },
    { bin: 'npx', params: ['. exit-7'], expected: '', resultMatch: { status: 7, stderr: /shim failure/ }, powershellOnly: true },
    { bin: 'npm', params: ['test', '--', 'hello world'], expected: 'hello world', spawnOpts: { file: true }, powershellOnly: true },
    { bin: 'npm', params: ['run', 'fail'], expected: '', resultMatch: { status: 7, stderr: /shim failure/ }, spawnOpts: { file: true }, powershellOnly: true },
    { bin: 'npx', params: ['.', 'exit-7'], expected: '', resultMatch: { status: 7, stderr: /shim failure/ }, spawnOpts: { file: true }, powershellOnly: true },
    { bin: 'npm', params: ['stdin'], expected: JSON.stringify({ args: ['stdin'], input: STDIN_INPUT }), spawnOpts: { pipelineInput: STDIN_INPUT }, powershellOnly: true },
    { bin: 'npx', params: ['stdin'], expected: JSON.stringify({ args: ['stdin'], input: STDIN_INPUT }), spawnOpts: { pipelineInput: STDIN_INPUT }, powershellOnly: true },
    { bin: 'npm', params: ['help'], expected: `npm@${version} ${ROOT}`, spawnOpts: { fullPath: true } },
    { bin: 'npx', params: ['--version'], expected: version, spawnOpts: { fullPath: true } },
  ]

  // ensure that all tests are either run or skipped
  t.plan(shells.length)

  for (const { cmd, skip, name, match } of shells) {
    t.test(name, t => {
      if (skip.reason) {
        if (skip.fail) {
          t.fail(skip.reason)
        } else {
          t.skip(skip.reason)
        }
        return t.end()
      }
      const shellTests = tests.filter(test => !test.powershellOnly || name === 'powershell' || name === 'pwsh')
      t.plan(shellTests.length)
      for (const { bin, params, expected, resultMatch, spawnOpts } of shellTests) {
        if (name === 'cygwin bash' && (
          (bin === 'npm' && params[0].startsWith('test')) ||
          (bin === 'npx' && params[0].startsWith('.'))
        )) {
          t.skip("`cygwin bash` doesn't respect option `{ cwd: path }` when calling `spawnSync`")
        } else if (spawnOpts?.fullPath && !['git bash', 'user git bash', 'cygwin bash'].includes(name)) {
          t.skip(`${name} runs the shim by name only`)
        } else {
          matchCmd(t, cmd, bin, match, params, expected, resultMatch, spawnOpts)
        }
      }
    })
  }
})
