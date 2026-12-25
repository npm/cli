const { resolve, relative } = require('node:path')
const mapWorkspaces = require('@npmcli/map-workspaces')
const { log } = require('proc-log')
const { minimatch } = require('minimatch')
const pkgJson = require('@npmcli/package-json')

// minimatch wants forward slashes only for glob patterns
const globify = pattern => pattern.split('\\').join('/')

// Returns an Map of paths to workspaces indexed by workspace name
// { foo => '/path/to/foo' }
const getWorkspaces = async (filters, { path, includeWorkspaceRoot, relativeFrom }) => {
  // TODO we need a better error to be bubbled up here if this call fails
  const { content: pkg } = await pkgJson.normalize(path)
  const workspaces = await mapWorkspaces({ cwd: path, pkg })
  let res = new Map()
  if (includeWorkspaceRoot) {
    res.set(pkg.name, path)
  }

  if (!filters.length) {
    res = new Map([...res, ...workspaces])
  }

  const unmatched = new Set(filters)
  for (const filterArg of filters) {
    const filterPath = resolve(relativeFrom, filterArg)
    if (includeWorkspaceRoot && (filterArg === pkg.name || filterPath === path)) {
      unmatched.delete(filterArg)
    }
    for (const [workspaceName, workspacePath] of workspaces.entries()) {
      let relativePath = relative(relativeFrom, workspacePath)
      if (filterArg.startsWith('./')) {
        relativePath = `./${relativePath}`
      }
      const relativeFilter = relative(path, filterArg)
      if (filterArg === workspaceName
        || filterPath === workspacePath
        || minimatch(relativePath, `${globify(relativeFilter)}/*`)
        || minimatch(relativePath, `${globify(filterArg)}/*`)
      ) {
        unmatched.delete(filterArg)
        res.set(workspaceName, workspacePath)
      }
    }
  }

  if (unmatched.size) {
    const args = [...unmatched].map(filter => `--workspace=${filter}`).join(' ')
    const hint = 'Use a workspace name or path. Run `npm pkg get name --workspaces` to list workspaces.'
    if (!res.size) {
      throw new Error(`No workspaces found:\n  ${args}\n${hint}`)
    }
    log.warn('workspaces', `No workspaces found for ${args}. ${hint}`)
  } else if (!res.size) {
    throw new Error('No workspaces found!')
  }

  return res
}

module.exports = getWorkspaces
