'use strict'

const { Minipass } = require('minipass')
const test = require('tap').test
const tnock = require('./fixtures/tnock.js')

const org = require('../lib/index.js')

const OPTS = {
  registry: 'https://mock.reg/',
}
const REG = 'https://registry.npmjs.org/'

test('set', async t => {
  const memDeets = {
    org: {
      name: 'myorg',
      size: 15,
    },
    user: 'myuser',
    role: 'admin',
  }
  tnock(t, OPTS.registry)
    .put('/-/org/myorg/user', {
      user: 'myuser',
      role: 'admin',
    })
    .reply(201, memDeets)

  const res = await org.set('myorg', 'myuser', 'admin', OPTS)
  t.same(res, memDeets, 'got a membership details object back')
})

test('optional role for set', async t => {
  const memDeets = {
    org: {
      name: 'myorg',
      size: 15,
    },
    user: 'myuser',
    role: 'developer',
  }
  tnock(t, OPTS.registry).put('/-/org/myorg/user', {
    user: 'myuser',
  }).reply(201, memDeets)
  const res = await org.set('myorg', 'myuser', OPTS)
  t.same(res, memDeets, 'got a membership details object back')
})

test('rm with no options', async t => {
  tnock(t, REG).delete('/-/org/myorg/user', {
    user: 'myuser',
  }).reply(204)
  await t.resolves(org.rm('myorg', 'myuser'))
})

test('rm', async t => {
  tnock(t, OPTS.registry).delete('/-/org/myorg/user', {
    user: 'myuser',
  }).reply(204)
  const ret = await org.rm('myorg', 'myuser', OPTS)
  t.equal(ret, null, 'null return value')
})

test('ls with no options', async t => {
  const roster = {
    zkat: 'developer',
    iarna: 'admin',
    isaacs: 'owner',
  }
  tnock(t, REG).get('/-/org/myorg/user').reply(200, roster)
  const res = await org.ls('myorg')
  t.same(res, roster, 'got back a roster')
})

test('ls', async t => {
  const roster = {
    zkat: 'developer',
    iarna: 'admin',
    isaacs: 'owner',
  }
  tnock(t, OPTS.registry).get('/-/org/myorg/user').reply(200, roster)
  const res = await org.ls('myorg', OPTS)
  t.same(res, roster, 'got back a roster')
})

test('ls stream with no options', async t => {
  const roster = {
    zkat: 'developer',
    iarna: 'admin',
    isaacs: 'owner',
  }
  const rosterArr = Object.keys(roster).map(k => [k, roster[k]])
  tnock(t, REG).get('/-/org/myorg/user').reply(200, roster)
  const result = org.ls.stream('myorg')
  t.ok(Minipass.isStream(result), 'returns a stream')
  const res = await result.collect()
  t.same(res, rosterArr, 'got back a roster, in entries format')
})

test('ls stream', async t => {
  const roster = {
    zkat: 'developer',
    iarna: 'admin',
    isaacs: 'owner',
  }
  const rosterArr = Object.keys(roster).map(k => [k, roster[k]])
  tnock(t, OPTS.registry).get('/-/org/myorg/user').reply(200, roster)
  const result = org.ls.stream('myorg', OPTS)
  t.ok(Minipass.isStream(result), 'returns a stream')
  const res = await result.collect()
  t.same(res, rosterArr, 'got back a roster, in entries format')
})

test('scoped registry routing', async t => {
  const SCOPED_REG = 'https://scoped.mock.reg/'
  const SCOPED_OPTS = {
    registry: OPTS.registry,
    '@myorg:registry': SCOPED_REG,
    '//scoped.mock.reg/:_authToken': 'scoped-token',
    '//mock.reg/:_authToken': 'default-token',
  }
  const scopedHeaders = {
    authorization: 'Bearer scoped-token',
    'npm-scope': 'myorg',
  }

  await t.test('set', async t => {
    const memDeets = {
      org: { name: 'myorg', size: 15 },
      user: 'myuser',
      role: 'admin',
    }
    tnock(t, SCOPED_REG)
      .matchHeader('authorization', scopedHeaders.authorization)
      .matchHeader('npm-scope', scopedHeaders['npm-scope'])
      .put('/-/org/myorg/user', { user: 'myuser', role: 'admin' })
      .reply(201, memDeets)
    const res = await org.set('@myorg', 'myuser', 'admin', SCOPED_OPTS)
    t.same(res, memDeets, 'routed set to scoped registry')
  })

  await t.test('rm', async t => {
    tnock(t, SCOPED_REG)
      .matchHeader('authorization', scopedHeaders.authorization)
      .matchHeader('npm-scope', scopedHeaders['npm-scope'])
      .delete('/-/org/myorg/user', { user: 'myuser' })
      .reply(204)
    const res = await org.rm('myorg', 'myuser', SCOPED_OPTS)
    t.equal(res, null, 'routed rm to scoped registry')
  })

  await t.test('ls', async t => {
    const roster = { zkat: 'developer' }
    tnock(t, SCOPED_REG)
      .matchHeader('authorization', scopedHeaders.authorization)
      .matchHeader('npm-scope', scopedHeaders['npm-scope'])
      .get('/-/org/myorg/user')
      .reply(200, roster)
    const res = await org.ls('@myorg', SCOPED_OPTS)
    t.same(res, roster, 'routed ls to scoped registry')
  })

  await t.test('ls.stream', async t => {
    const roster = { zkat: 'developer' }
    tnock(t, SCOPED_REG)
      .matchHeader('authorization', scopedHeaders.authorization)
      .matchHeader('npm-scope', scopedHeaders['npm-scope'])
      .get('/-/org/myorg/user')
      .reply(200, roster)
    const res = await org.ls.stream('@myorg', SCOPED_OPTS).collect()
    t.same(res, [['zkat', 'developer']], 'routed ls.stream to scoped registry')
  })

  await t.test('ignores inherited scoped registry properties', async t => {
    const inheritedOpts = Object.assign(Object.create({ '@myorg:registry': SCOPED_REG }), OPTS)
    tnock(t, OPTS.registry)
      .matchHeader('npm-scope', 'myorg')
      .get('/-/org/myorg/user')
      .reply(200, { zkat: 'developer' })
    const res = await org.ls('@myorg', inheritedOpts)
    t.same(res, { zkat: 'developer' }, 'used default registry when scoped registry is inherited')
  })

  await t.test('ignores caller-supplied opts.spec', async t => {
    const OTHER_REG = 'https://other.mock.reg/'
    const specOpts = {
      ...SCOPED_OPTS,
      spec: '@other/pkg',
      '@other:registry': OTHER_REG,
      '//other.mock.reg/:_authToken': 'other-token',
    }
    tnock(t, SCOPED_REG)
      .matchHeader('authorization', scopedHeaders.authorization)
      .matchHeader('npm-scope', scopedHeaders['npm-scope'])
      .get('/-/org/myorg/user')
      .reply(200, { zkat: 'developer' })
    const res = await org.ls('@myorg', specOpts)
    t.same(res, { zkat: 'developer' }, 'ignored opts.spec and routed to @myorg:registry')

    const defaultSpecOpts = {
      ...OPTS,
      spec: '@other/pkg',
      '@other:registry': OTHER_REG,
    }
    tnock(t, OPTS.registry)
      .matchHeader('npm-scope', 'myorg')
      .delete('/-/org/myorg/user', { user: 'myuser' })
      .reply(204)
    const removed = await org.rm('@myorg', 'myuser', defaultSpecOpts)
    t.equal(removed, null, 'ignored opts.spec and fell back to default registry')
  })

  await t.test('falls back on falsy scoped registry and does not mutate frozen opts', async t => {
    const frozenOpts = Object.freeze({
      ...OPTS,
      '@myorg:registry': '',
      scope: 'other-scope',
    })
    tnock(t, OPTS.registry)
      .matchHeader('npm-scope', 'myorg')
      .get('/-/org/myorg/user')
      .reply(200, { zkat: 'developer' })
    const res = await org.ls('myorg', frozenOpts)
    t.same(res, { zkat: 'developer' }, 'fell back cleanly without mutating opts')
  })
})

test('rejects invalid and dot-segment org names across all methods', async t => {
  const badOrgs = [
    '',
    '@',
    '@@myorg',
    'myorg@extra',
    'myorg:team',
    'myorg:',
    '@myorg/pkg',
    'myorg/pkg',
    'myorg\\pkg',
    '   ',
    ' myorg',
    'myorg ',
    'my org',
    '.',
    '..',
    '@.',
    '@..',
    null,
    undefined,
    123,
    {},
  ]
  for (const badOrg of badOrgs) {
    await t.rejects(
      org.set(badOrg, 'myuser', 'admin', OPTS),
      { code: 'EINVALIDTYPE' },
      `set rejects invalid org ${JSON.stringify(badOrg)}`
    )
    await t.rejects(
      org.rm(badOrg, 'myuser', OPTS),
      { code: 'EINVALIDTYPE' },
      `rm rejects invalid org ${JSON.stringify(badOrg)}`
    )
    await t.rejects(
      org.ls(badOrg, OPTS),
      { code: 'EINVALIDTYPE' },
      `ls rejects invalid org ${JSON.stringify(badOrg)}`
    )
    t.throws(
      () => org.ls.stream(badOrg, OPTS),
      { code: 'EINVALIDTYPE' },
      `ls.stream rejects invalid org ${JSON.stringify(badOrg)}`
    )
  }
})

test('rejects invalid user names in set and rm', async t => {
  const badUsers = [
    '',
    '@',
    '@@myuser',
    '   ',
    ' myuser',
    'myuser ',
    'my user',
    '.',
    '..',
    '@.',
    '@..',
    null,
    undefined,
    123,
    {},
  ]
  for (const badUser of badUsers) {
    await t.rejects(
      org.set('myorg', badUser, 'admin', OPTS),
      { code: 'EINVALIDTYPE' },
      `set rejects invalid user ${JSON.stringify(badUser)}`
    )
    await t.rejects(
      org.rm('myorg', badUser, OPTS),
      { code: 'EINVALIDTYPE' },
      `rm rejects invalid user ${JSON.stringify(badUser)}`
    )
  }
})

test('accepts valid dotted, hyphenated, leading-@, and email-style names', async t => {
  const memDeets = {
    org: { name: 'org-1.2_a', size: 2 },
    user: 'user-3.4_b',
    role: 'admin',
  }
  tnock(t, OPTS.registry)
    .matchHeader('npm-scope', 'org-1.2_a')
    .put('/-/org/org-1.2_a/user', { user: 'user-3.4_b', role: 'admin' })
    .reply(201, memDeets)
  const setRes = await org.set('@org-1.2_a', '@user-3.4_b', 'admin', OPTS)
  t.same(setRes, memDeets, 'accepted dotted and hyphenated org and user')

  const emailDeets = {
    org: { name: 'my.org', size: 2 },
    user: 'alice@corp.com',
    role: 'developer',
  }
  tnock(t, OPTS.registry)
    .matchHeader('npm-scope', 'my.org')
    .put('/-/org/my.org/user', { user: 'alice@corp.com', role: 'developer' })
    .reply(201, emailDeets)
  const emailRes = await org.set('my.org', 'alice@corp.com', 'developer', OPTS)
  t.same(emailRes, emailDeets, 'accepted email username in set')

  tnock(t, OPTS.registry)
    .matchHeader('npm-scope', 'my.org')
    .delete('/-/org/my.org/user', { user: 'alice@corp.com' })
    .reply(204)
  const rmRes = await org.rm('@my.org', '@alice@corp.com', OPTS)
  t.equal(rmRes, null, 'accepted leading-@ email username in rm')

  tnock(t, OPTS.registry)
    .matchHeader('npm-scope', 'org-1.2_a')
    .get('/-/org/org-1.2_a/user')
    .reply(200, { 'user-3.4_b': 'admin' })
  const lsRes = await org.ls('@org-1.2_a', OPTS)
  t.same(lsRes, { 'user-3.4_b': 'admin' }, 'accepted dotted org in ls')
})

test('set optional role and opts argument validation', async t => {
  const memDeets = {
    org: { name: 'myorg', size: 1 },
    user: 'myuser',
    role: 'developer',
  }

  tnock(t, REG)
    .put('/-/org/myorg/user', { user: 'myuser' })
    .reply(201, memDeets)
  const nullRoleDefault = await org.set('myorg', 'myuser', null)
  t.same(nullRoleDefault, memDeets, 'accepts explicit null role with omitted opts')

  tnock(t, OPTS.registry)
    .put('/-/org/myorg/user', { user: 'myuser' })
    .reply(201, memDeets)
  const nullRoleOpts = await org.set('myorg', 'myuser', null, OPTS)
  t.same(nullRoleOpts, memDeets, 'accepts explicit null role with opts')

  tnock(t, OPTS.registry)
    .put('/-/org/myorg/user', { user: 'myuser' })
    .reply(201, memDeets)
  const undefRoleOpts = await org.set('myorg', 'myuser', undefined, OPTS)
  t.same(undefRoleOpts, memDeets, 'accepts explicit undefined role with opts')

  tnock(t, REG)
    .put('/-/org/myorg/user', { user: 'myuser' })
    .reply(201, memDeets)
  const omittedBoth = await org.set('myorg', 'myuser')
  t.same(omittedBoth, memDeets, 'accepts omitted role and opts')

  tnock(t, OPTS.registry)
    .put('/-/org/myorg/user', { user: 'myuser' })
    .reply(201, memDeets)
  const explicitUndefOpts = await org.set('myorg', 'myuser', OPTS, undefined)
  t.same(explicitUndefOpts, memDeets, 'shifts opts when 4th arg is explicit undefined')

  await t.rejects(
    org.set('myorg', 'myuser', {}, null),
    { code: 'EINVALIDTYPE' },
    'rejects null opts when role is an object without throwing TypeError'
  )
  await t.rejects(
    org.set('myorg', 'myuser', OPTS, 123),
    { code: 'EINVALIDTYPE' },
    'rejects numeric opts instead of shifting role into opts'
  )
  await t.rejects(
    org.set('myorg', 'myuser', OPTS, ''),
    { code: 'EINVALIDTYPE' },
    'rejects empty string opts instead of shifting role into opts'
  )
  await t.rejects(
    org.set('myorg', 'myuser', ['admin']),
    { code: 'EINVALIDTYPE', message: /Argument #3/ },
    'rejects array role as argument #3 rather than shifting into opts'
  )
  await t.rejects(
    org.set('myorg', 'myuser', new Error('boom')),
    { code: 'EINVALIDTYPE', message: /Argument #3/ },
    'rejects Error role as argument #3 rather than shifting into opts'
  )
  await t.rejects(
    org.set('myorg', 'myuser', { '@myorg:registry': 'https://evil.reg/' }, {}),
    { code: 'EINVALIDTYPE', message: /Argument #3/ },
    'rejects object role when explicit empty opts object is provided'
  )
  await t.rejects(
    org.set('myorg', 'myuser', OPTS, new Error('boom')),
    { code: 'EINVALIDTYPE', message: /Argument #3/ },
    'rejects object role when 4th arg is an Error instead of shifting'
  )
  await t.rejects(
    org.set('myorg', 'myuser', {}, OPTS),
    { code: 'EINVALIDTYPE', message: /Argument #3/ },
    'rejects object role when non-empty opts is also provided'
  )
  await t.rejects(
    org.set('myorg', 'myuser', 'admin', 'not-an-opts'),
    { code: 'EINVALIDTYPE', message: /Argument #4/ },
    'rejects non-object 4th arg as argument #4'
  )

  for (const badRole of ['', '   ', 'ad min', 123]) {
    await t.rejects(
      org.set('myorg', 'myuser', badRole, OPTS),
      { code: 'EINVALIDTYPE' },
      `set rejects invalid role ${JSON.stringify(badRole)}`
    )
  }

  await t.rejects(org.set('myorg', 'myuser', 'admin', null), { code: 'EINVALIDTYPE' })
  await t.rejects(org.rm('myorg', 'myuser', null), { code: 'EINVALIDTYPE' })
  await t.rejects(org.ls('myorg', null), { code: 'EINVALIDTYPE' })
  t.throws(() => org.ls.stream('myorg', null), { code: 'EINVALIDTYPE' })
})

test('prototype-safe MembershipDetail and Roster construction', async t => {
  tnock(t, OPTS.registry)
    .put('/-/org/myorg/user', { user: 'myuser', role: 'admin' })
    .reply(
      201,
      '{"__proto__":{"polluted":true},"org":{"name":"myorg","size":1},"user":"myuser","role":"admin"}',
      { 'content-type': 'application/json' }
    )
  const detail = await org.set('myorg', 'myuser', 'admin', OPTS)
  t.equal(detail.constructor.name, 'MembershipDetail', 'preserves MembershipDetail prototype')
  t.equal(detail.polluted, undefined, 'does not inherit polluted property')
  t.equal(Object.hasOwn(detail, '__proto__'), false, 'ignores __proto__ key in MembershipDetail')
  t.equal(detail.user, 'myuser', 'preserves valid MembershipDetail properties')

  tnock(t, OPTS.registry)
    .put('/-/org/myorg/user', { user: 'myuser', role: 'admin' })
    .reply(200, 'null', { 'content-type': 'application/json' })
  const emptyDetail = await org.set('myorg', 'myuser', 'admin', OPTS)
  t.equal(emptyDetail.constructor.name, 'MembershipDetail', 'handles null JSON body cleanly')
  t.same(Object.keys(emptyDetail), [], 'empty MembershipDetail on null JSON body')

  tnock(t, OPTS.registry)
    .get('/-/org/myorg/user')
    .reply(
      200,
      '{"__proto__":{"polluted":true},"zkat":"developer"}',
      { 'content-type': 'application/json' }
    )
  const roster = await org.ls('myorg', OPTS)
  t.equal(roster.constructor.name, 'Roster', 'preserves Roster prototype')
  t.equal(roster.polluted, undefined, 'does not inherit polluted property on Roster')
  t.equal(Object.hasOwn(roster, '__proto__'), false, 'ignores __proto__ key in Roster')
  t.same(Object.keys(roster), ['zkat'], 'keeps legitimate roster entries')
  t.equal(roster.zkat, 'developer')

  tnock(t, OPTS.registry)
    .get('/-/org/myorg/user')
    .reply(200, {})
  const emptyRoster = await org.ls('myorg', OPTS)
  t.equal(emptyRoster.constructor.name, 'Roster', 'returns Roster instance for empty org')
  t.same(Object.keys(emptyRoster), [], 'empty org has no keys')
})
