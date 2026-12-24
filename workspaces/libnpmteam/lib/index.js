'use strict'

const eu = encodeURIComponent
const npmFetch = require('npm-registry-fetch')
const validate = require('aproba')

const cmd = module.exports

cmd.create = async (entity, opts = {}) => {
  const { scope, team } = splitEntity(entity)
  validate('SSO', [scope, team, opts])
  const uri = `/-/org/${eu(scope)}/team`
  return npmFetch.json(uri, {
    ...getFetchOpts(scope, opts),
    method: 'PUT',
    body: { name: team, description: opts.description },
  })
}

cmd.destroy = async (entity, opts = {}) => {
  const { scope, team } = splitEntity(entity)
  validate('SSO', [scope, team, opts])
  const uri = `/-/team/${eu(scope)}/${eu(team)}`
  await npmFetch(uri, {
    ...getFetchOpts(scope, opts),
    method: 'DELETE',
    ignoreBody: true,
  })
  return true
}

cmd.add = async (user, entity, opts = {}) => {
  const { scope, team } = splitEntity(entity)
  validate('SSSO', [parseUser(user), scope, team, opts])
  const uri = `/-/team/${eu(scope)}/${eu(team)}/user`
  return npmFetch.json(uri, {
    ...getFetchOpts(scope, opts),
    method: 'PUT',
    body: { user },
  })
}

cmd.rm = async (user, entity, opts = {}) => {
  const { scope, team } = splitEntity(entity)
  validate('SSSO', [parseUser(user), scope, team, opts])
  const uri = `/-/team/${eu(scope)}/${eu(team)}/user`
  await npmFetch(uri, {
    ...getFetchOpts(scope, opts),
    method: 'DELETE',
    body: { user },
    ignoreBody: true,
  })
  return true
}

cmd.lsTeams = async (...args) => cmd.lsTeams.stream(...args).collect()

cmd.lsTeams.stream = (scope, opts = {}) => {
  scope = parseScope(scope)
  validate('SO', [scope, opts])
  const uri = `/-/org/${eu(scope)}/team`
  return npmFetch.json.stream(uri, '.*', {
    ...getFetchOpts(scope, opts),
    query: { format: 'cli' },
  })
}

cmd.lsUsers = async (...args) => cmd.lsUsers.stream(...args).collect()

cmd.lsUsers.stream = (entity, opts = {}) => {
  const { scope, team } = splitEntity(entity)
  validate('SSO', [scope, team, opts])
  const uri = `/-/team/${eu(scope)}/${eu(team)}/user`
  return npmFetch.json.stream(uri, '.*', {
    ...getFetchOpts(scope, opts),
    query: { format: 'cli' },
  })
}

cmd.edit = () => {
  throw new Error('edit is not implemented yet')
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

function isDotSegment (segment) {
  return segment === '.' || segment === '..'
}

function parseScope (scope) {
  const [, parsed] = (typeof scope === 'string' && scope.match(/^@?([^@:\s]+)$/)) || []
  return isDotSegment(parsed) ? undefined : parsed
}

function parseUser (user) {
  return typeof user === 'string' && !user.trim() ? undefined : user
}

function splitEntity (entity) {
  const [, scope, team] = (
    typeof entity === 'string' && entity.match(/^@?([^@:\s]+):([^@:\s]+)$/)
  ) || []
  if (isDotSegment(scope) || isDotSegment(team)) {
    return {}
  }
  return { scope, team }
}
