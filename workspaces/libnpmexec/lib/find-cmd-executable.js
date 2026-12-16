const { delimiter, extname, resolve } = require('node:path')
const setPATH = require('@npmcli/run-script/lib/set-path.js')
const { fileExists } = require('./file-exists.js')

const unsafeForCmd = name =>
  /["%!]/.test(name) || [...name].some(c => c.charCodeAt(0) < 32)

// Windows environment variable names are case-insensitive. When an object has
// several spellings of one name, node passes the child the first in sort order.
const getEnv = (env, name) =>
  env[Object.keys(env).sort().find(key => key.toUpperCase() === name.toUpperCase())]

// cmd.exe ignores quotes in PATH, except that a delimiter inside them does not
// end the entry
const pathEntry = new RegExp(`(?:"[^"]*"?|[^"${delimiter}])+`, 'g')
const splitPath = path => (path.match(pathEntry) || []).map(dir => dir.replace(/"/g, ''))

// When cmd.exe runs a batch file by a quoted bare name that it found on PATH,
// %~dp0 inside the batch file resolves against the current directory instead
// of the batch file's own folder. Shims that read %~dp0 directly (such as the
// ones pnpm writes) then point at the wrong files. Resolving the name the way
// cmd.exe would and running it by absolute path avoids that, while keeping
// the executable name quoted. `env` is the environment given to
// @npmcli/run-script, before it adds its own directories to PATH.
const findCmdExecutable = async (name, { binPaths = [], runPath, env }) => {
  // cmd.exe only searches PATH for bare names
  if (/[\\/:]/.test(name)) {
    return name
  }

  const cwd = resolve(runPath)
  // the PATH @npmcli/run-script will run the script with, preceded by the
  // current directory, which cmd.exe searches first unless told not to
  const scriptEnv = setPATH(cwd, binPaths, { ...env })
  const dirs = [
    ...(getEnv(scriptEnv, 'NoDefaultCurrentDirectoryInExePath') === undefined ? [cwd] : []),
    ...splitPath(getEnv(scriptEnv, 'PATH') || ''),
  ].filter(Boolean)

  const exts = (getEnv(scriptEnv, 'PATHEXT') || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
  const ext = extname(name).toLowerCase()
  const candidates = exts.some(e => e.toLowerCase() === ext)
    ? [name]
    : exts.map(e => `${name}${e}`)

  for (const dir of dirs) {
    for (const candidate of candidates) {
      const file = resolve(cwd, dir, candidate)
      if (await fileExists(file)) {
        // fall back to the bare name rather than refusing to run a path that
        // cannot be quoted safely
        return unsafeForCmd(file) ? name : file
      }
    }
  }

  return name
}

module.exports = {
  findCmdExecutable,
  unsafeForCmd,
}
