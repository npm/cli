const { randomUUID } = require('node:crypto')
const {
  access,
  chmod,
  chown,
  constants,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} = require('node:fs/promises')
const { basename, dirname, join } = require('node:path')

// When one of these fails the content could not be stored.
// Writing to the file itself would most likely fail the same way, after emptying it.
const storing = new Set(['write', 'fsync', 'close'])

const findReplaceable = async (path) => {
  try {
    // follow symlinks, so that a linked file stays linked
    const target = await realpath(path)
    await access(target, constants.W_OK)
    const stats = await stat(target)
    // a device such as /dev/null must not be replaced, and a hard link would be broken
    return stats.isFile() && stats.nlink === 1 && { target, stats }
  } catch {
    return false
  }
}

// Write the new content to a temporary file and rename it over the old one, so a failed write (a full disk, for example) leaves the old file as it was.
// Where that isn't possible the file itself is written to.
const replaceFile = async (path, data, mode) => {
  const old = await findReplaceable(path)
  if (old) {
    // npm doesn't pack .*.swp files by default, should a crash leave this one behind
    const temp = join(dirname(old.target), `.${basename(old.target)}.${randomUUID()}.swp`)
    try {
      await writeFile(temp, data, { flag: 'wx', flush: true, mode: 0o600 })
      const { uid, gid } = await stat(temp)
      if (uid !== old.stats.uid || gid !== old.stats.gid) {
        await chown(temp, old.stats.uid, old.stats.gid)
      }
      await chmod(temp, mode)
      await rename(temp, old.target)
      return
    } catch (err) {
      await rm(temp, { force: true }).catch(() => {})
      if (storing.has(err.syscall)) {
        throw err
      }
    }
  }

  await writeFile(path, data)
  await chmod(path, mode)
}

module.exports = replaceFile
