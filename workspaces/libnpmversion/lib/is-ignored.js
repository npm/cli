const git = require('@npmcli/git')

// returns true if git refuses to add the package because of a .gitignore rule,
// for example when it is in a dist folder. any other error is left for later.
module.exports = opts =>
  git.spawn(['add', '--dry-run', `${opts.path}/package.json`], opts)
    .then(() => false, er => er.code === 1)
