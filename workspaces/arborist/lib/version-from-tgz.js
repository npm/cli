const semver = require('semver')
const { basename } = require('node:path')
const { URL } = require('node:url')

const decodeSegment = seg => {
  try {
    return decodeURIComponent(seg)
  } catch {
    return null
  }
}

const hasUnsafeChars = s => /[/\\\0]/.test(s)

const parseSegments = (segs, base) => {
  const lastSeg = segs.pop()
  if (!lastSeg) {
    return null
  }

  if (/%2f/i.test(lastSeg)) {
    const parts = lastSeg.split(/%2f/i)
    if (parts.length !== 2) {
      return null
    }
    const [rawScope, rawProject] = parts
    const scope = decodeSegment(rawScope)
    const project = decodeSegment(rawProject)
    if (!scope || !project || scope.charAt(0) !== '@') {
      return null
    }
    return versionFromBaseScopeName(base, scope, project)
  }

  const rawScope = segs.pop()
  const project = decodeSegment(lastSeg)
  const scope = rawScope === undefined ? undefined : decodeSegment(rawScope)
  if (!project || scope === null) {
    return null
  }
  return versionFromBaseScopeName(base, scope, project)
}

module.exports = (name, tgz) => {
  if (typeof tgz !== 'string' || !tgz) {
    return null
  }

  let base
  if (/^https?:\//i.test(tgz)) {
    let u
    try {
      u = new URL(tgz)
    } catch {
      return null
    }

    const pathSegs = u.pathname.split('/')
    const rawBase = pathSegs.pop()
    base = decodeSegment(rawBase)
    if (!base || hasUnsafeChars(base) || !base.endsWith('.tgz')) {
      return null
    }

    // registry url?  check for most likely pattern.
    // either /@foo/bar/-/bar-1.2.3.tgz or
    // /foo/-/foo-1.2.3.tgz, and fall through to
    // basename checking.  Note that registries can
    // be mounted below the root url, so /a/b/-/x/y/foo/-/foo-1.2.3.tgz
    // is a potential option.
    if (decodeSegment(pathSegs[pathSegs.length - 1]) === '-') {
      pathSegs.pop()
      return parseSegments(pathSegs, base)
    }
  } else {
    base = basename(tgz)
    if (!base.endsWith('.tgz')) {
      return null
    }
  }

  if (typeof name !== 'string' || !name) {
    return null
  }

  return parseSegments(name.split('/'), base)
}

const versionFromBaseScopeName = (base, scope, name) => {
  if (hasUnsafeChars(name) || !base.startsWith(name + '-')) {
    return null
  }

  if (scope !== undefined && hasUnsafeChars(scope)) {
    return null
  }

  const isScoped = scope && scope.charAt(0) === '@'
  if (isScoped && (scope.length === 1 || scope.includes('@', 1))) {
    return null
  }

  const parsed = semver.parse(base.substring(name.length + 1, base.length - 4))
  return parsed ? {
    name: isScoped ? `${scope}/${name}` : name,
    version: parsed.version,
  } : null
}
