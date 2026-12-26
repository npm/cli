const pacote = require('pacote')
const npa = require('npm-package-arg')
const { valid } = require('semver')
const { pickRegistry } = require('npm-registry-fetch')
const { getRegistryPackageNames } = require('./registry-package-name.js')

// A recovery pin must be explicitly supplied by the registry. Never treat a
// digest computed from a previously unpinned tarball as independent evidence.
const strongIntegrity = value => {
  const match = typeof value === 'string' &&
    /^(sha256|sha384|sha512)-([A-Za-z0-9+/]+={0,2})$/.exec(value)
  if (!match) {
    return null
  }
  const bytes = Buffer.from(match[2], 'base64')
  if (bytes.length !== Number(match[1].slice(3)) / 8 ||
      bytes.toString('base64') !== match[2]) {
    return null
  }
  return value
}

const registryTarball = (value, registry) => {
  try {
    const url = new URL(value)
    const base = new URL(registry)
    const prefix = base.pathname.endsWith('/') ? base.pathname : base.pathname + '/'
    if (!['https:', 'http:'].includes(url.protocol) ||
        url.origin !== base.origin || !url.pathname.startsWith(prefix) ||
        url.username || url.password || url.search || url.hash) {
      return null
    }
    return url.href
  } catch {
    return null
  }
}

// Propose a pin for an existing, unpinned registry entry. The caller either
// verifies an archive during extraction or explicitly generates lock metadata
// without installing it. A regular warm install may leave missing integrity unchanged.
module.exports = async (node, resolved, options, metadataOnly = false) => {
  if (!options.restoreMissingLockfileIntegrity || options.save === false ||
      options.global || options.dryRun ||
      (options.packageLockOnly && !metadataOnly) ||
      !options.usePackageLock || options.installStrategy === 'linked' ||
      node.integrity || node.isLink || node.isProjectRoot || node.isWorkspace ||
      node.inDepBundle || node.inBundle || node.extraneous || node.inert || node.patched ||
      !node.isRegistryDependency || !valid(node.version)) {
    return null
  }

  const meta = node.root?.meta
  const entry = meta?.data?.packages?.[node.location]
  if (!meta?.loadedFromDisk || meta.hiddenLockfile ||
      !(meta.originalLockfileVersion >= 2) ||
      !entry || entry.integrity || entry.inBundle || entry.link ||
      entry.version !== node.version || (entry.name && entry.name !== node.packageName) ||
      Boolean(entry.resolved) !== Boolean(node.resolved)) {
    return null
  }

  try {
    const names = getRegistryPackageNames(node)
    if (!names || names.size !== 1 || !names.has(node.packageName)) {
      return null
    }
    const spec = npa.resolve(node.packageName, node.version)
    if (!spec.registry || spec.type !== 'version') {
      return null
    }
    const registry = pickRegistry(spec, options)
    // An existing resolved value must identify a registry tarball. Never
    // replace a different tarball with one selected by current metadata.
    const expectedUrl = resolved && registryTarball(resolved, registry)
    if (node.resolved && (!expectedUrl || entry.resolved !== node.resolved)) {
      return null
    }
    const manifest = await pacote.manifest(spec, {
      ...options,
      resolved: null,
      integrity: null,
      // A regular install with a resolved URL does not normally need a
      // packument. Do not introduce a registry request just to repair it.
      // Explicit lockfile-only recovery may look up registry metadata.
      offline: options.offline || (!metadataOnly && !!node.resolved),
      // Best-effort repair must not multiply retries or make an otherwise
      // usable lockfile wait indefinitely for extra metadata.
      retry: { retries: 0 },
      timeout: Math.min(options.timeout || 10000, 10000),
    })
    if (manifest.name !== node.packageName || manifest.version !== node.version) {
      return null
    }
    const integrity = strongIntegrity(manifest.dist?.integrity)
    const tarball = registryTarball(manifest.dist?.tarball, registry)
    if (!integrity || !tarball || (expectedUrl && expectedUrl !== tarball)) {
      return null
    }
    return { integrity, resolved: tarball }
  } catch {
    // Metadata unavailable, malformed or outside the supported scope. The
    // entry remains unchanged.
    return null
  }
}
