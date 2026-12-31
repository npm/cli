// A token is often passed as the username of an http(s) url, so none of the userinfo is safe to keep there.
const HTTP_USERINFO = /^((?:git\+)?https?:\/\/)[^/?#]*@/i

// In other protocols the username is a login name that is part of the address, e.g. git+ssh://git@github.com, so only the password is removed.
const PASSWORD = /^([a-z][a-z0-9+.-]*:\/\/[^/?#:@]*):[^/?#]*@/i

// Removes credentials from a url that is going to be shared.
// This matches on the string instead of using `new URL()` so that scp-like git urls, which do not parse, are covered and every other url is returned exactly as it was given.
const stripUrlCredentials = (url) => {
  if (typeof url !== 'string') {
    return url
  }
  return url.replace(HTTP_USERINFO, '$1').replace(PASSWORD, '$1@')
}

module.exports = stripUrlCredentials
