const { createHash } = require('node:crypto')
const { readFile } = require('node:fs/promises')
const { createServer } = require('node:http')
const { createRequire } = require('node:module')
const { dirname, resolve } = require('node:path')
const tar = require('tar')

const carrier = 'roundtrip-carrier'
const mid = 'roundtrip-middle'
const leaf = 'roundtrip-leaf'
const side = 'roundtrip-side'

const pack = async (root, name, version, files) => {
  const cwd = resolve(root, name + '-' + version)
  const file = resolve(root, name + '-' + version + '.tgz')
  await tar.c({ cwd, file, gzip: true, portable: true, prefix: 'package/' }, files)
  return readFile(file)
}

const bundledRoundtrip = async (t, {
  workspace = false,
  hoisted = false,
  unavailable = false,
  optional = false,
  metadataNoise = false,
  engineWarning = false,
} = {}) => {
  const dependencyType = optional ? 'optionalDependencies' : 'dependencies'
  const rootManifest = { name: 'roundtrip-project', version: '1.0.0', private: true }
  const dependencies = { [carrier]: '1.0.0' }
  const project = workspace
    ? {
      'package.json': JSON.stringify({ ...rootManifest, workspaces: ['app'] }),
      app: {
        'package.json': JSON.stringify({ name: 'roundtrip-app', version: '1.0.0', dependencies }),
      },
    }
    : { 'package.json': JSON.stringify({ ...rootManifest, [dependencyType]: dependencies }) }
  const carrierManifest = {
    name: carrier,
    version: '1.0.0',
    dependencies: { [mid]: '1.0.0', [leaf]: '2.0.0' },
    bundleDependencies: [mid, leaf],
  }
  const midManifest = { name: mid, version: '1.0.0', dependencies: { [leaf]: '1.0.0' } }
  if (engineWarning) {
    midManifest.engines = { node: '<1.0.0' }
  }
  const firstLeaf = { name: leaf, version: '1.0.0' }
  const secondLeaf = { name: leaf, version: '2.0.0' }
  const firstSide = { name: side, version: '1.0.0' }
  const secondSide = { name: side, version: '2.0.0' }
  if (hoisted) {
    firstLeaf.dependencies = { [side]: '1.0.0' }
    carrierManifest.dependencies[side] = '2.0.0'
    carrierManifest.bundleDependencies.push(side)
  }
  const path = t.testdir({
    install: project,
    clean: project,
    'user.npmrc': '',
    'global.npmrc': '',
    [carrier + '-1.0.0']: {
      'package.json': JSON.stringify(carrierManifest),
      ...(metadataNoise ? { examples: { 'package.json': '{}' } } : {}),
      node_modules: {
        ...(metadataNoise ? { 'package.json': '{}', '@example': { 'package.json': '{}' } } : {}),
        [mid]: { 'package.json': JSON.stringify(midManifest) },
        [leaf]: { 'package.json': JSON.stringify(secondLeaf) },
        ...(hoisted ? { [side]: { 'package.json': JSON.stringify(secondSide) } } : {}),
      },
    },
    [leaf + '-1.0.0']: { 'package.json': JSON.stringify(firstLeaf) },
    [leaf + '-2.0.0']: { 'package.json': JSON.stringify(secondLeaf) },
    ...(hoisted ? {
      [side + '-1.0.0']: { 'package.json': JSON.stringify(firstSide) },
      [side + '-2.0.0']: { 'package.json': JSON.stringify(secondSide) },
    } : {}),
  })
  const routes = new Map()
  const server = createServer((request, response) => {
    const route = routes.get(request.url)
    response.statusCode = route ? 200 : 404
    response.setHeader('content-type', route?.type || 'text/plain')
    response.end(route?.body || 'not found')
  })
  await new Promise((listen, reject) => server.listen(0, '127.0.0.1', listen).once('error', reject))
  t.teardown(() => new Promise(close => server.close(close)))
  const registry = `http://127.0.0.1:${server.address().port}`
  const packs = [carrierManifest, firstLeaf, secondLeaf]
  if (hoisted) {
    packs.push(firstSide, secondSide)
  }
  const archives = await Promise.all(packs.map(({ name, version }) => {
    const files = ['package.json']
    if (name === carrier) {
      files.push('node_modules')
      if (metadataNoise) {
        files.push('examples')
      }
    }
    return pack(path, name, version, files)
  }))
  const packuments = {}
  for (const [index, manifest] of packs.entries()) {
    const archive = archives[index]
    const { name, version } = manifest
    const url = `/${name}/-/${name}-${version}.tgz`
    if (!unavailable || name !== carrier) {
      routes.set(url, { type: 'application/octet-stream', body: archive })
    }
    packuments[name] ||= { name, 'dist-tags': {}, versions: {} }
    const document = packuments[name]
    document['dist-tags'].latest = version
    document.versions[version] = {
      ...manifest,
      dist: {
        tarball: registry + url,
        integrity: 'sha512-' + createHash('sha512').update(archive).digest('base64'),
      },
    }
  }
  for (const [name, packument] of Object.entries(packuments)) {
    routes.set('/' + name, { type: 'application/json', body: JSON.stringify(packument) })
  }

  const loadedLeaf = dir => {
    const root = createRequire(resolve(path, dir, workspace ? 'app/package.json' : 'package.json'))
    const fromCarrier = createRequire(root.resolve(carrier + '/package.json'))
    const fromMiddle = createRequire(fromCarrier.resolve(mid + '/package.json'))
    const leafPath = fromMiddle.resolve(leaf + '/package.json')
    const version = fromMiddle(leaf + '/package.json').version
    if (!hoisted) {
      return version
    }
    const fromLeaf = createRequire(leafPath)
    const sidePath = fromLeaf.resolve(side + '/package.json')
    t.equal(dirname(dirname(leafPath)), dirname(dirname(sidePath)), 'dependency is a sibling of its consumer')
    return version + ':' + fromLeaf(side + '/package.json').version
  }

  return { path, registry, loadedLeaf }
}

module.exports = { bundledRoundtrip, carrier, mid, leaf }
