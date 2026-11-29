const t = require('tap')
const formatSearchStream = require('../../../lib/utils/format-search-stream.js')

const chalk = {
  cyan: s => s,
  blue: s => s,
  yellow: s => s,
}

const getOutput = async (data, opts = {}) => {
  const stream = formatSearchStream({
    json: false,
    args: [],
    exclude: [],
    parseable: false,
    npm: { chalk },
    ...opts,
  })
  return await new Promise((resolve, reject) => {
    const chunks = []
    stream.on('data', c => chunks.push(String(c)))
    stream.on('error', reject)
    stream.on('end', () => resolve(chunks.join('')))
    stream.write(data)
    stream.end()
  })
}

const pkg = {
  name: 'pkg',
  description: '',
  maintainers: [{ username: 'maintainer' }],
  version: '1.0.0',
  date: null,
  publisher: { username: 'publisher' },
}

t.test('splits every separator in a string of keywords', async t => {
  const output = await getOutput({ ...pkg, keywords: 'alpha, beta,gamma' })
  t.match(output, 'Keywords: alpha beta gamma')
})

t.test('splits separators in longer keyword strings', async t => {
  const output = await getOutput({ ...pkg, keywords: 'one two,three four,five' })
  t.match(output, 'Keywords: one two three four five')
})
