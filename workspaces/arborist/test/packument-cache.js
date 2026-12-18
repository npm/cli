const t = require('tap')
const { getHeapStatistics } = require('node:v8')
const PackumentCache = require('../lib/packument-cache.js')

t.test('evicts the least recently used packument when the cache is full', t => {
  // Each of these is charged 2,400 bytes. One fits in the 4 KiB
  // budget; retaining both would exceed it.
  const cache = new PackumentCache({
    heapFactor: 4096 / getHeapStatistics().heap_size_limit,
    maxEntryFactor: 1,
  })
  const first = { _contentLength: 1200 }
  const second = { _contentLength: 1200 }
  cache.set('first', first)
  t.equal(cache.get('first'), first, 'the first packument fits on its own')
  cache.set('second', second)
  t.notOk(cache.has('first'), 'the old packument is evicted')
  t.equal(cache.get('second'), second, 'the new packument is retained')
  t.end()
})
