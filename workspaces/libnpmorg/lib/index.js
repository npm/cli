'use strict'

const eu = encodeURIComponent
const npmFetch = require('npm-registry-fetch')
const validate = require('aproba')

// From https://github.com/npm/registry/blob/master/docs/orgs/memberships.md
const cmd = module.exports

class MembershipDetail {}
cmd.set = async (org, user, role, opts) => {
  if (opts === undefined) {
    if (isOptsObject(role)) {
      opts = role
      role = undefined
    } else {
      opts = {}
    }
  }
  const parsedOrg = parseOrg(org)
  const parsedUser = parseUser(user)
  const hasRole = role !== undefined && role !== null
  validate(hasRole ? 'SSSO' : 'SSZO', [parsedOrg, parsedUser, parseRole(role), opts])
  const ret = await npmFetch.json(`/-/org/${eu(parsedOrg)}/user`, {
    ...getFetchOpts(parsedOrg, opts),
    method: 'PUT',
    body: { user: parsedUser, role: role ?? undefined },
  })
  return assignEntries(new MembershipDetail(), Object.entries(ret || {}))
}

cmd.rm = async (org, user, opts = {}) => {
  const parsedOrg = parseOrg(org)
  const parsedUser = parseUser(user)
  validate('SSO', [parsedOrg, parsedUser, opts])
  await npmFetch(`/-/org/${eu(parsedOrg)}/user`, {
    ...getFetchOpts(parsedOrg, opts),
    method: 'DELETE',
    body: { user: parsedUser },
    ignoreBody: true,
  })
  return null
}

class Roster {}
cmd.ls = async (org, opts = {}) => {
  const data = await cmd.ls.stream(org, opts).collect()
  return assignEntries(new Roster(), data)
}

cmd.ls.stream = (org, opts = {}) => {
  const parsedOrg = parseOrg(org)
  validate('SO', [parsedOrg, opts])
  return npmFetch.json.stream(`/-/org/${eu(parsedOrg)}/user`, '*', {
    ...getFetchOpts(parsedOrg, opts),
    mapJSON: (value, [key]) => {
      return [key, value]
    },
  })
}

function getFetchOpts (scope, opts) {
  const scopeKey = `@${scope}:registry`
  const scopedRegistry = Object.hasOwn(opts, scopeKey) ? opts[scopeKey] : undefined
  return {
    ...opts,
    scope,
    spec: undefined,
    ...(scopedRegistry && { registry: scopedRegistry }),
  }
}

function isOptsObject (val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val) && !(val instanceof Error)
}

function isDotSegment (segment) {
  return segment === '.' || segment === '..'
}

function parseOrg (org) {
  const [, parsed] = (typeof org === 'string' && org.match(/^@?([^@:/\\\s]+)$/)) || []
  return isDotSegment(parsed) ? undefined : parsed
}

function parseUser (user) {
  const [, parsed] = (typeof user === 'string' && user.match(/^@?([^@\s]\S*)$/)) || []
  return isDotSegment(parsed) ? undefined : parsed
}

function parseRole (role) {
  return typeof role === 'string' && !/^\S+$/.test(role) ? undefined : role
}

function assignEntries (target, entries) {
  for (const [key, value] of entries) {
    if (key !== '__proto__') {
      Object.defineProperty(target, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      })
    }
  }
  return target
}
