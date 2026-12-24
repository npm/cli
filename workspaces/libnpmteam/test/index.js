'use strict'

const { test } = require('tap')
const tnock = require('./fixtures/tnock.js')

const team = require('../lib/index.js')

const REG = 'http://localhost:1337'
const OPTS = {
  registry: REG,
}

test('create', async t => {
  tnock(t, REG).put(
    '/-/org/foo/team', { name: 'cli' }
  ).reply(201, { name: 'cli' })
  const ret = await team.create('@foo:cli', OPTS)
  t.same(ret, { name: 'cli' }, 'request succeeded')
})

test('create - no options', async t => {
  // NOTE: mocking real url, because no opts variable means `registry` value
  // will be defaulted to real registry url in `npm-registry-fetch`
  tnock(t, 'https://registry.npmjs.org')
    .put('/-/org/foo/team', { name: 'cli' })
    .reply(201, { name: 'cli' })

  const ret = await team.create('@foo:cli')
  t.same(ret, { name: 'cli' })
})

test('create bad entity name', async t => {
  await t.rejects(team.create('go away', OPTS))
})

test('create empty entity', async t => {
  await t.rejects(team.create(undefined, OPTS))
})

test('create w/ description', async t => {
  tnock(t, REG).put('/-/org/foo/team', {
    name: 'cli',
    description: 'just some cool folx',
  }).reply(201, { name: 'cli' })
  const ret = await team.create('@foo:cli', {
    ...OPTS,
    description: 'just some cool folx',
  })
  t.same(ret, { name: 'cli' }, 'no desc in return')
})

test('destroy', async t => {
  tnock(t, REG).delete(
    '/-/team/foo/cli'
  ).reply(204)
  await t.resolves(
    team.destroy('@foo:cli', OPTS),
    'request succeeded'
  )
})

test('destroy - no options', async t => {
  // NOTE: mocking real url, because no opts variable means `registry` value
  // will be defaulted to real registry url in `npm-registry-fetch`
  tnock(t, 'https://registry.npmjs.org')
    .delete('/-/team/foo/cli')
    .reply(204)

  await t.resolves(
    team.destroy('@foo:cli'),
    'request succeeded'
  )
})

test('add', async t => {
  tnock(t, REG).put(
    '/-/team/foo/cli/user', { user: 'zkat' }
  ).reply(201, {})
  const ret = await team.add('zkat', '@foo:cli', OPTS)
  t.ok(ret, 'request succeeded')
})

test('add - no options', async t => {
  // NOTE: mocking real url, because no opts variable means `registry` value
  // will be defaulted to real registry url in `npm-registry-fetch`
  tnock(t, 'https://registry.npmjs.org')
    .put('/-/team/foo/cli/user', { user: 'zkat' })
    .reply(201, {})

  const ret = await team.add('zkat', '@foo:cli')
  t.same(ret, {}, 'request succeeded')
})

test('rm', async t => {
  tnock(t, REG).delete(
    '/-/team/foo/cli/user', { user: 'zkat' }
  ).reply(204)
  await t.resolves(
    team.rm('zkat', '@foo:cli', OPTS),
    'request succeeded'
  )
})

test('rm - no options', async t => {
  // NOTE: mocking real url, because no opts variable means `registry` value
  // will be defaulted to real registry url in `npm-registry-fetch`
  tnock(t, 'https://registry.npmjs.org')
    .delete('/-/team/foo/cli/user', { user: 'zkat' })
    .reply(204)

  await t.resolves(
    team.rm('zkat', '@foo:cli'),
    'request succeeded'
  )
})

test('lsTeams', async t => {
  tnock(t, REG).get(
    '/-/org/foo/team?format=cli'
  ).reply(200, ['foo:bar', 'foo:cli'])
  const ret = await team.lsTeams('foo', OPTS)
  t.same(ret, ['foo:bar', 'foo:cli'], 'got teams')
})

test('lsTeams - no options', async t => {
  // NOTE: mocking real url, because no opts variable means `registry` value
  // will be defaulted to real registry url in `npm-registry-fetch`
  tnock(t, 'https://registry.npmjs.org')
    .get('/-/org/foo/team?format=cli')
    .reply(200, ['foo:bar', 'foo:cli'])

  const ret = await team.lsTeams('foo')
  t.same(ret, ['foo:bar', 'foo:cli'], 'got teams')
})

test('lsTeams error', async t => {
  tnock(t, REG).get(
    '/-/org/foo/team?format=cli'
  ).reply(500)
  await t.rejects(
    team.lsTeams('foo', OPTS),
    { code: 'E500' }
  )
})

test('lsTeams.stream', async t => {
  tnock(t, REG).get(
    '/-/org/foo/team?format=cli'
  ).reply(200, ['foo:bar', 'foo:cli'])
  const ret = await team.lsTeams.stream('foo', OPTS).collect()
  t.same(ret, ['foo:bar', 'foo:cli'], 'got teams')
})

test('lsTeams.stream - no options', async t => {
  // NOTE: mocking real url, because no opts variable means `registry` value
  // will be defaulted to real registry url in `npm-registry-fetch`
  tnock(t, 'https://registry.npmjs.org')
    .get('/-/org/foo/team?format=cli')
    .reply(200, ['foo:bar', 'foo:cli'])

  const ret = await team.lsTeams.stream('foo').collect()
  t.same(ret, ['foo:bar', 'foo:cli'], 'got teams')
})

test('lsUsers', async t => {
  tnock(t, REG).get(
    '/-/team/foo/cli/user?format=cli'
  ).reply(500)
  await t.rejects(
    team.lsUsers('@foo:cli', OPTS),
    { code: 'E500' }
  )
})

test('lsUsers - no options', async t => {
  // NOTE: mocking real url, because no opts variable means `registry` value
  // will be defaulted to real registry url in `npm-registry-fetch`
  tnock(t, 'https://registry.npmjs.org')
    .get('/-/team/foo/cli/user?format=cli')
    .reply(500)

  await t.rejects(
    team.lsUsers('@foo:cli'),
    { code: 'E500' }
  )
})

test('lsUsers error', async t => {
  tnock(t, REG).get(
    '/-/team/foo/cli/user?format=cli'
  ).reply(200, ['iarna', 'zkat'])
  const ret = await team.lsUsers('@foo:cli', OPTS)
  t.same(ret, ['iarna', 'zkat'], 'got team members')
})

test('lsUsers.stream', async t => {
  tnock(t, REG).get(
    '/-/team/foo/cli/user?format=cli'
  ).reply(200, ['iarna', 'zkat'])
  const ret = await team.lsUsers.stream('@foo:cli', OPTS).collect()
  t.same(ret, ['iarna', 'zkat'], 'got team members')
})

test('lsUsers.stream - no options', async t => {
  // NOTE: mocking real url, because no opts variable means `registry` value
  // will be defaulted to real registry url in `npm-registry-fetch`
  tnock(t, 'https://registry.npmjs.org')
    .get('/-/team/foo/cli/user?format=cli')
    .reply(200, ['iarna', 'zkat'])

  const ret = await team.lsUsers.stream('@foo:cli').collect()
  t.same(ret, ['iarna', 'zkat'], 'got team members')
})

test('edit', t => {
  t.throws(() => {
    team.edit()
  }, /not implemented/)
  t.end()
})

test('scoped registry routing', async t => {
  const SCOPED_REG = 'http://scoped.localhost:1338'
  const SCOPED_OPTS = {
    registry: REG,
    '@foo:registry': SCOPED_REG,
    '//scoped.localhost:1338/:_authToken': 'scoped-token',
    '//localhost:1337/:_authToken': 'default-token',
  }
  const scopedHeaders = {
    authorization: 'Bearer scoped-token',
    'npm-scope': 'foo',
  }

  await t.test('create', async t => {
    tnock(t, SCOPED_REG)
      .matchHeader('authorization', scopedHeaders.authorization)
      .matchHeader('npm-scope', scopedHeaders['npm-scope'])
      .put('/-/org/foo/team', { name: 'cli' })
      .reply(201, { name: 'cli' })
    const ret = await team.create('@foo:cli', SCOPED_OPTS)
    t.same(ret, { name: 'cli' }, 'routed create to scoped registry')
  })

  await t.test('destroy', async t => {
    tnock(t, SCOPED_REG)
      .matchHeader('authorization', scopedHeaders.authorization)
      .matchHeader('npm-scope', scopedHeaders['npm-scope'])
      .delete('/-/team/foo/cli')
      .reply(204)
    await t.resolves(team.destroy('@foo:cli', SCOPED_OPTS), 'routed destroy to scoped registry')
  })

  await t.test('add', async t => {
    tnock(t, SCOPED_REG)
      .matchHeader('authorization', scopedHeaders.authorization)
      .matchHeader('npm-scope', scopedHeaders['npm-scope'])
      .put('/-/team/foo/cli/user', { user: 'zkat' })
      .reply(201, {})
    const ret = await team.add('zkat', '@foo:cli', SCOPED_OPTS)
    t.same(ret, {}, 'routed add to scoped registry')
  })

  await t.test('rm', async t => {
    tnock(t, SCOPED_REG)
      .matchHeader('authorization', scopedHeaders.authorization)
      .matchHeader('npm-scope', scopedHeaders['npm-scope'])
      .delete('/-/team/foo/cli/user', { user: 'zkat' })
      .reply(204)
    await t.resolves(team.rm('zkat', '@foo:cli', SCOPED_OPTS), 'routed rm to scoped registry')
  })

  await t.test('lsTeams', async t => {
    tnock(t, SCOPED_REG)
      .matchHeader('authorization', scopedHeaders.authorization)
      .matchHeader('npm-scope', scopedHeaders['npm-scope'])
      .get('/-/org/foo/team?format=cli')
      .reply(200, ['foo:bar', 'foo:cli'])
    const ret = await team.lsTeams('@foo', SCOPED_OPTS)
    t.same(ret, ['foo:bar', 'foo:cli'], 'routed lsTeams to scoped registry')
  })

  await t.test('lsUsers', async t => {
    tnock(t, SCOPED_REG)
      .matchHeader('authorization', scopedHeaders.authorization)
      .matchHeader('npm-scope', scopedHeaders['npm-scope'])
      .get('/-/team/foo/cli/user?format=cli')
      .reply(200, ['iarna', 'zkat'])
    const ret = await team.lsUsers('@foo:cli', SCOPED_OPTS)
    t.same(ret, ['iarna', 'zkat'], 'routed lsUsers to scoped registry')
  })

  await t.test('ignores inherited scoped registry properties', async t => {
    const inheritedOpts = Object.assign(Object.create({ '@foo:registry': SCOPED_REG }), OPTS)
    tnock(t, REG)
      .matchHeader('npm-scope', 'foo')
      .get('/-/org/foo/team?format=cli')
      .reply(200, ['foo:cli'])
    const ret = await team.lsTeams('@foo', inheritedOpts)
    t.same(ret, ['foo:cli'], 'used default registry when scoped registry is inherited')
  })

  await t.test('ignores caller-supplied opts.spec', async t => {
    const OTHER_REG = 'http://other.localhost:1339'
    const specOpts = {
      ...SCOPED_OPTS,
      spec: '@other/pkg',
      '@other:registry': OTHER_REG,
      '//other.localhost:1339/:_authToken': 'other-token',
    }
    tnock(t, SCOPED_REG)
      .matchHeader('authorization', scopedHeaders.authorization)
      .matchHeader('npm-scope', scopedHeaders['npm-scope'])
      .get('/-/org/foo/team?format=cli')
      .reply(200, ['foo:cli'])
    const ret = await team.lsTeams('@foo', specOpts)
    t.same(ret, ['foo:cli'], 'ignored opts.spec and routed to @foo:registry')

    const defaultSpecOpts = {
      ...OPTS,
      spec: '@other/pkg',
      '@other:registry': OTHER_REG,
    }
    tnock(t, REG)
      .matchHeader('npm-scope', 'foo')
      .get('/-/team/foo/cli/user?format=cli')
      .reply(200, ['zkat'])
    const users = await team.lsUsers('@foo:cli', defaultSpecOpts)
    t.same(users, ['zkat'], 'ignored opts.spec and fell back to default registry')
  })
})

test('lsTeams strips leading @ and rejects invalid scopes', async t => {
  tnock(t, REG)
    .matchHeader('npm-scope', 'foo')
    .get('/-/org/foo/team?format=cli')
    .reply(200, ['foo:cli'])
  const ret = await team.lsTeams('@foo', OPTS)
  t.same(ret, ['foo:cli'], 'stripped leading @ from scope')

  const badScopes = [
    '', '@', '@@foo', 'foo:', 'foo:cli', '   ', '.', '..', '@.', '@..', undefined, 123,
  ]
  for (const badScope of badScopes) {
    await t.rejects(
      team.lsTeams(badScope, OPTS),
      { code: 'EINVALIDTYPE' },
      `lsTeams rejects invalid scope ${JSON.stringify(badScope)}`
    )
    t.throws(
      () => team.lsTeams.stream(badScope, OPTS),
      { code: 'EINVALIDTYPE' },
      `lsTeams.stream rejects invalid scope ${JSON.stringify(badScope)}`
    )
  }
})

test('rejects malformed entities across team methods', async t => {
  const badEntities = [
    '',
    '@foo:',
    'foo:',
    '@:cli',
    '@@foo:cli',
    ':cli',
    '@foo:   ',
    'org:team:extra',
    'org:@team',
    '@foo:.',
    '@foo:..',
    '@.:cli',
    '@..:cli',
    '.:cli',
    '..:cli',
    123,
  ]
  for (const badEntity of badEntities) {
    await t.rejects(
      team.create(badEntity, OPTS),
      { code: 'EINVALIDTYPE' },
      `create rejects ${JSON.stringify(badEntity)}`
    )
    await t.rejects(
      team.destroy(badEntity, OPTS),
      { code: 'EINVALIDTYPE' },
      `destroy rejects ${JSON.stringify(badEntity)}`
    )
    await t.rejects(
      team.add('zkat', badEntity, OPTS),
      { code: 'EINVALIDTYPE' },
      `add rejects ${JSON.stringify(badEntity)}`
    )
    await t.rejects(
      team.rm('zkat', badEntity, OPTS),
      { code: 'EINVALIDTYPE' },
      `rm rejects ${JSON.stringify(badEntity)}`
    )
    await t.rejects(
      team.lsUsers(badEntity, OPTS),
      { code: 'EINVALIDTYPE' },
      `lsUsers rejects ${JSON.stringify(badEntity)}`
    )
    t.throws(
      () => team.lsUsers.stream(badEntity, OPTS),
      { code: 'EINVALIDTYPE' },
      `lsUsers.stream rejects ${JSON.stringify(badEntity)}`
    )
  }
})

test('accepts valid dotted and hyphenated scope and team names', async t => {
  tnock(t, REG)
    .matchHeader('npm-scope', 'org-1.2_a')
    .put('/-/org/org-1.2_a/team', { name: 'team-3.4_b' })
    .reply(201, { name: 'team-3.4_b' })
  const created = await team.create('org-1.2_a:team-3.4_b', OPTS)
  t.same(created, { name: 'team-3.4_b' }, 'accepted dotted entity in create')

  tnock(t, REG)
    .matchHeader('npm-scope', 'org-1.2_a')
    .get('/-/org/org-1.2_a/team?format=cli')
    .reply(200, ['org-1.2_a:team-3.4_b'])
  const listed = await team.lsTeams('@org-1.2_a', OPTS)
  t.same(listed, ['org-1.2_a:team-3.4_b'], 'accepted dotted scope in lsTeams')
})

test('add and rm reject missing or invalid user', async t => {
  for (const badUser of ['', '   ', undefined]) {
    await t.rejects(
      team.add(badUser, '@foo:cli', OPTS),
      { code: 'EINVALIDTYPE' },
      `add rejects missing user ${JSON.stringify(badUser)}`
    )
    await t.rejects(
      team.rm(badUser, '@foo:cli', OPTS),
      { code: 'EINVALIDTYPE' },
      `rm rejects missing user ${JSON.stringify(badUser)}`
    )
  }

  await t.rejects(
    team.add(123, '@foo:cli', OPTS),
    { code: 'EINVALIDTYPE' },
    'add rejects non-string user'
  )
  await t.rejects(
    team.rm(123, '@foo:cli', OPTS),
    { code: 'EINVALIDTYPE' },
    'rm rejects non-string user'
  )
})
