// A virtual root stands in for a node of the real tree, and so does a node
// placed under one, as #loadPeerSet places a peer set: follow sourceReference
// to the real root, whose dependencies an override's $ reference names and
// whose path a relative override spec is resolved from.
const realRoot = node => {
  let root = node?.sourceReference?.root ?? node?.root
  while (root?.sourceReference) {
    root = root.sourceReference.root
  }
  return root
}

module.exports = realRoot
