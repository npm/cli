const { spawnSync } = require('node:child_process')
const { globSync } = require('glob')

const args = process.argv.slice(2)
if (!args.length) {
  // TAP 16's default walker can skip directories with duplicate numeric inodes.
  const files = globSync('test/**/*.js', {
    ignore: ['**/fixtures/**', '**/tap-testdir-*/**', '**/node_modules/**', '**/tap-snapshots/**'],
  }).sort()
  if (!files.length) {
    throw new Error('No root test files found')
  }
  process.stdout.write(`Discovered ${files.length} root test files\n`)
  args.push(...files)
}

const { error, status, signal } = spawnSync(process.execPath, [
  require.resolve('tap/bin/run.js'), ...args,
], { stdio: 'inherit' })

if (error) {
  throw error
}
if (signal) {
  process.stderr.write(`TAP terminated by ${signal}\n`)
}
process.exitCode = status ?? 1
