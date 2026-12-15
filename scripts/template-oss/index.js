const { relative, sep } = require('node:path')
const { CWD, pkg } = require('../util.js')

const dependencyNames = (manifest, includeDev = false) => Object.keys({
  ...manifest.dependencies,
  ...manifest.optionalDependencies,
  ...manifest.peerDependencies,
  ...(includeDev && manifest.devDependencies),
})

// Docs and smoke tests exercise the CLI source directly.
const cliSourceGlobs = {
  '@npmcli/docs': ['bin/**', 'lib/**'],
  '@npmcli/smoke-tests': ['bin/**', 'docs/**', 'index.js', 'lib/**'],
}

const getWorkspaceDependencyGlobs = async () => {
  const workspaces = await pkg.mapWorkspaces()
  const byName = new Map(workspaces.map(workspace => [workspace.name, workspace]))

  return Object.fromEntries(workspaces.map(({ name, pkg: manifest }) => {
    const seen = new Set([name])
    const pending = dependencyNames(manifest, true)
    const globs = []

    // Docs load CLI commands and smoke tests run the CLI from this checkout.
    if (name === '@npmcli/docs' || name === '@npmcli/smoke-tests') {
      pending.push(...dependencyNames(pkg))
    }

    while (pending.length) {
      const dependency = pending.pop()
      const workspace = byName.get(dependency)
      if (!workspace || seen.has(dependency)) {
        continue
      }

      seen.add(dependency)
      globs.push(`${relative(CWD, workspace.path).split(sep).join('/')}/**`)
      // Private test helpers can declare the packages they use in devDependencies.
      pending.push(...dependencyNames(workspace.pkg, workspace.pkg.private))
    }

    return [name, [...globs.sort(), ...(cliSourceGlobs[name] || [])]]
  }))
}

module.exports = getWorkspaceDependencyGlobs().then(workspaceDependencyGlobs => ({
  ...require('./branch-specific-config.js'),
  // Make workspaces use the global version of in workflows.
  // This is needed while workspaces and npm have different engines.
  // TODO: make npm and its workspaces always use the same engines and delete this.
  npm: 'npm',
  updateNpm: false,
  workspaceDependencyGlobs,
}))
