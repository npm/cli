const t = require('tap')
const { join } = require('node:path')
const { readFile, writeFile } = require('node:fs/promises')
const { gzipSync } = require('node:zlib')
const tar = require('tar-stream')
const nock = require('nock')

const sha1 = '1111111111111111111111111111111111111111'
const sha2 = '2222222222222222222222222222222222222222'

const archive = async (cwd) => {
  const pack = tar.pack()
  pack.entry({ name: 'package/package.json' }, await readFile(join(cwd, 'package/package.json')))
  pack.finalize()
  const chunks = []
  for await (const chunk of pack) {
    chunks.push(chunk)
  }
  return gzipSync(Buffer.concat(chunks))
}

for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
  for (const refs of [['v1.0.0', 'v2.0.0'], ['old-branch', 'new-branch']]) {
    t.test(`${field}: update ${refs.join(' to ')} with allowGit=root`, async t => {
      const project = t.testdir({
        'package.json': JSON.stringify({ name: 'root', version: '1.0.0' }),
        archives: {
          old: { package: { 'package.json': JSON.stringify({ name: 'dep', version: '1.0.0' }) } },
          new: { package: { 'package.json': JSON.stringify({ name: 'dep', version: '2.0.0' }) } },
        },
      })
      const fetched = []
      const Arborist = t.mock('../..', {
        pacote: {
          ...require('pacote'),
          manifest: async (spec, options) => {
            fetched.push(spec.gitCommittish)
            t.equal(options._isRoot, true, 'resolves a direct dependency')
            const index = refs.indexOf(spec.gitCommittish)
            t.not(index, -1, 'resolves the requested ref')
            return {
              name: 'dep',
              version: `${index + 1}.0.0`,
              _from: `github:npm/dep#${spec.gitCommittish}`,
              _resolved: `git+ssh://git@github.com/npm/dep.git#${index ? sha2 : sha1}`,
            }
          },
        },
      })
      const server = nock('https://codeload.github.com')
        .get(`/npm/dep/tar.gz/${sha1}`)
        .reply(200, await archive(join(project, 'archives/old')))
        .get(`/npm/dep/tar.gz/${sha2}`)
        .reply(200, await archive(join(project, 'archives/new')))
      t.teardown(() => nock.cleanAll())
      const options = {
        path: project,
        cache: join(project, 'cache'),
        allowGit: 'root',
        ignoreScripts: true,
        audit: false,
      }
      for (const [index, ref] of refs.entries()) {
        const spec = `github:npm/dep#${ref}`
        await writeFile(join(project, 'package.json'), JSON.stringify({
          name: 'root', version: '1.0.0', [field]: { dep: spec },
        }))
        const arb = new Arborist(options)
        await arb.reify()
        const installed = JSON.parse(await readFile(join(project, 'node_modules/dep/package.json')))
        t.equal(installed.version, `${index + 1}.0.0`, 'installs the requested version')
        t.ok(arb.actualTree.edgesOut.get('dep').valid, 'root dependency remains valid')
        const lock = JSON.parse(await readFile(join(project, 'package-lock.json')))
        t.equal(lock.packages[''][field].dep, spec, 'saves the requested ref')
        t.match(lock.packages['node_modules/dep'].resolved, index ? sha2 : sha1, 'saves the resolved commit')
      }
      await new Arborist(options).reify()
      t.same(fetched, refs, 'unchanged ref reuses the lockfile without fetching')
      t.ok(server.isDone(), 'downloaded both revisions')
    })
  }
}

for (const allowGit of ['none', 'root']) {
  t.test(`allowGit=${allowGit} still rejects disallowed git dependencies`, async t => {
    const project = t.testdir({
      'package.json': JSON.stringify({
        name: 'root', version: '1.0.0', dependencies: { dep: 'github:npm/dep#v1.0.0' },
      }),
    })
    const fetched = []
    const Arborist = t.mock('../..', {
      pacote: {
        ...require('pacote'),
        manifest: async spec => {
          fetched.push(spec.name)
          return {
            name: 'dep',
            version: '1.0.0',
            _from: 'github:npm/dep#v1.0.0',
            _resolved: `git+ssh://git@github.com/npm/dep.git#${sha1}`,
            dependencies: { nested: 'github:npm/nested#main' },
          }
        },
      },
    })
    await t.rejects(new Arborist({
      path: project, cache: join(project, 'cache'), allowGit, audit: false, ignoreScripts: true,
    }).reify(), { code: 'EALLOWGIT' })
    t.same(fetched, allowGit === 'root' ? ['dep'] : [], 'does not fetch the disallowed dependency')
  })
}
