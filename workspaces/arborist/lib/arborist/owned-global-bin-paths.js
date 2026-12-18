const { readlink } = require('node:fs/promises')
const { dirname, resolve, sep } = require('node:path')
const { platform } = require('node:process')

module.exports = async ({ path, binPaths }) => {
  if (platform === 'win32') {
    // Windows uses command shims instead of symlinks.
    return binPaths
  }

  // A POSIX global bin name can be reused by another package.
  const prefix = path + sep
  const paths = await Promise.all(binPaths.map(async binPath => {
    try {
      const target = await readlink(binPath)
      return resolve(dirname(binPath), target).startsWith(prefix) ? binPath : null
    } catch (er) {
      if (er.code === 'ENOENT' || er.code === 'EINVAL') {
        return null
      }
      throw er
    }
  }))
  return paths.filter(Boolean)
}
