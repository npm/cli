const t = require('tap')
const stripUrlCredentials = require('../../../lib/utils/strip-url-credentials.js')

t.test('removes credentials', t => {
  const cases = {
    'https://user:hunter2@example.com/a.tgz': 'https://example.com/a.tgz',
    'http://user:hunter2@example.com:8080/a.tgz': 'http://example.com:8080/a.tgz',
    'HTTPS://user:hunter2@example.com/a.tgz': 'HTTPS://example.com/a.tgz',
    'https://hunter2@example.com/a.tgz': 'https://example.com/a.tgz',
    'https://hunter2:@example.com/a.tgz': 'https://example.com/a.tgz',
    'https://user:hunt@er2@example.com/a.tgz': 'https://example.com/a.tgz',
    'git+https://user:hunter2@example.com/a.git#abc': 'git+https://example.com/a.git#abc',
    'git+https://hunter2:x-oauth-basic@github.com/a/b.git': 'git+https://github.com/a/b.git',
    'git+ssh://git:hunter2@example.com/a.git': 'git+ssh://git@example.com/a.git',
    'git+ssh://git:hunter2@example.com:a/b.git': 'git+ssh://git@example.com:a/b.git',
    'git://user:hunter2@example.com/a.git': 'git://user@example.com/a.git',
  }
  for (const [url, expected] of Object.entries(cases)) {
    t.equal(stripUrlCredentials(url), expected, url)
  }
  t.end()
})

t.test('returns everything else as it was given', t => {
  const values = [
    'https://registry.npmjs.org/@scope/a/-/a-1.0.0.tgz',
    'https://example.com:8080/a@1.0.0.tgz',
    'https://example.com?a=user:b@c',
    'https://example.com#user:b@c',
    'git+ssh://git@github.com/a/b.git#abc',
    'git+ssh://git@github.com:a/b.git',
    'git+ssh://git@github.com:a@b/c.git',
    'git@github.com:a/b.git',
    'file:../a@b',
    '',
    undefined,
  ]
  for (const value of values) {
    t.equal(stripUrlCredentials(value), value, String(value))
  }
  t.end()
})
