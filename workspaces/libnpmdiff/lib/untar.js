const tar = require('tar')
const { minimatch } = require('minimatch')

const normalizeSlashes = str => str.replace(/\\+/g, '/')

const matchesPath = (path, filter) =>
  !filter || path === filter || path.startsWith(filter.endsWith('/') ? filter : `${filter}/`)

const matches = (file, filter) => {
  const pattern = filter.replace(/^\.(?:\/+|$)/, '')
  if (matchesPath(file, pattern)) {
    return true
  }

  if (filter.startsWith('*') || filter.startsWith('./*')) {
    return minimatch(file, pattern, { matchBase: true })
  }

  // Anchor globs at the package root so {,lib}/ also matches the root.
  return minimatch(`./${file}`, `./${pattern}`)
}

// files and refs are mutating params
// filterFiles, item and prefix are read-only options
const untar = ({ files, refs }, { filterFiles, item, prefix }) => {
  tar.list({
    filter: (path, entry) => {
      const key = path.replace(/^[^/]+\/?/, '')
      const file = normalizeSlashes(key)
      if (
        entry.type === 'File' &&
        (!filterFiles.length || filterFiles.some(f => matches(file, f)))
      ) {
        files.add(key)

        // should skip reading file when using --name-only option
        let content
        try {
          content = entry.concat()
        } catch (e) {
          /* istanbul ignore next */
          throw Object.assign(
            new Error('failed to read files'),
            { code: 'EDIFFUNTAR' }
          )
        }

        refs.set(`${prefix}${key}`, {
          content,
          mode: `100${entry.mode.toString(8)}`,
        })
        return true
      }
    },
  })
    .on('error', /* istanbul ignore next */ e => {
      throw e
    })
    .end(item)
}

const readTarballs = async (tarballs, opts = {}) => {
  const files = new Set()
  const refs = new Map()
  const arr = [].concat(tarballs)

  const filterFiles = (opts.diffFiles || []).map(normalizeSlashes)

  for (const i of arr) {
    untar({
      files,
      refs,
    }, {
      item: i.item,
      prefix: i.prefix,
      filterFiles,
    })
  }

  // await to read all content from included files
  // TODO this feels like it could be one in one pass instead of three (values, map, forEach)
  const allRefs = [...refs.values()]
  const contents = await Promise.all(allRefs.map(async ref => ref.content))

  contents.forEach((content, index) => {
    allRefs[index].content = content.toString('utf8')
  })

  return {
    files,
    refs,
  }
}

module.exports = readTarballs
