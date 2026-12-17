const npa = require('npm-package-arg')
const depValid = require('./dep-valid.js')
const { trustedSpecName } = require('./release-age-exclude.js')

const carriedNames = new WeakMap()

// Registry tarball exemptions widen fetch policy, so derive trusted names
// from valid dependency specs rather than package metadata.
const getRegistryPackageNames = (node) => {
  if (carriedNames.has(node)) {
    return carriedNames.get(node)
  }
  if (!node.edgesIn || typeof node.edgesIn[Symbol.iterator] !== 'function') {
    return null
  }

  const names = new Set()
  const peerNames = new Set()
  const rootNames = new Set()
  const aliases = new Set()
  const inDepBundle = node.inDepBundle
  for (const edge of node.edgesIn) {
    if (!edge.valid) {
      continue
    }
    let spec
    try {
      let requested = inDepBundle ? edge.rawSpec : edge.spec
      if ((edge.overrides?.keySpec || edge.accept) &&
          !depValid(node, requested, null, edge.from)) {
        requested = depValid(node, edge.rawSpec, null, edge.from) ? edge.rawSpec : edge.accept
      }
      spec = npa.resolve(edge.name, requested)
    } catch {
      return null
    }
    if (!spec.registry) {
      return null
    }
    const name = trustedSpecName(spec)
    if (!name) {
      return null
    }
    if (spec.type === 'alias') {
      aliases.add(name)
    }
    // Ordinary peers constrain the installed slot, not an alias's target.
    // An explicit peer alias still selects a target whose registry must agree.
    if (edge.peer && spec.type !== 'alias') {
      peerNames.add(name)
    } else {
      names.add(name)
      if (edge.from?.isProjectRoot || edge.from?.isWorkspace) {
        rootNames.add(name)
      }
    }
  }

  // Root/workspace selections take precedence over ordinary transitive
  // requirements. Retain every explicit alias target so the caller can require
  // all selected names to share a registry under the current options.
  const selectedNames = rootNames.size ? rootNames : names.size ? names : peerNames
  if (!selectedNames.size) {
    return null
  }
  return new Set([...selectedNames, ...aliases])
}

const carryRegistryPackageNames = (from, to) => {
  carriedNames.set(to, getRegistryPackageNames(from))
}

const getRegistryPackageName = node => {
  const names = getRegistryPackageNames(node)
  return names?.size === 1 ? names.values().next().value : null
}

module.exports = { carryRegistryPackageNames, getRegistryPackageName, getRegistryPackageNames }
