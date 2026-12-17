# npm — A JavaScript Package Manager

<div align="center">
  <svg width="140" height="54" viewBox="0 0 18 7" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="npm logo">
    <path fill="#CB3837" d="M0,0h18v6H9v1H5V6H0V0z M1,5h2V2h1v3h1V1H1V5z M6,1v5h2V5h2V1H6z M8,2h1v2H8V2z M11,1v4h2V2h1v3h1V2h1v3h1V1H11z"/>
    <polygon fill="#FFFFFF" points="1,5 3,5 3,2 4,2 4,5 5,5 5,1 1,1"/>
    <path fill="#FFFFFF" d="M6,1v5h2V5h2V1H6z M9,4H8V2h1V4z"/>
    <polygon fill="#FFFFFF" points="11,1 11,5 13,5 13,2 14,2 14,5 15,5 15,2 16,2 16,5 17,5 17,1"/>
  </svg>
</div>

## Requirements

**`npm`** requires a currently supported version of [Node.js](https://nodejs.org/en/download/).
See the [Node.js releases](https://nodejs.org/en/about/previous-releases) page for a list of supported versions.

## Installation

**`npm`** comes bundled with [**`node`**](https://nodejs.org/) and most third-party distributions by default.
Download officially supported distributions at [nodejs.org/en/download](https://nodejs.org/en/download).

### Direct Download

Install **`npm`** directly from [**npmjs**.com](https://npmjs.com/) using the official `install.sh` script:

```bash
curl -qL [https://www.npmjs.com/install.sh](https://www.npmjs.com/install.sh) | sh

```

### Node Version Managers

Use a [node version manager](https://github.com/search?q=node+version+manager+archived%3Afalse&type=repositories&ref=advsearch) to install and switch between multiple versions of **`Node.js`** and **`npm`**.

## Usage

```bash
npm <command>

```

## Links & Resources

* **[Documentation](https://docs.npmjs.com/)** — Official guides and references for **npm** (or search locally via `npm help-search <query>`).
* **[Bug Tracker](https://github.com/npm/cli/issues)** — Search existing issues or report bugs in the CLI.
* **[Community Feedback & Discussions](https://github.com/orgs/community/discussions/categories/npm)** — Share ideas and discuss the npm registry, website, and CLI.
* **[RFCs](https://github.com/npm/rfcs)** — Propose and review specifications for the npm CLI API and design.
* **[Service Status](https://status.npmjs.org/)** — Check real-time uptime and incident reports for the website and registry.
* **[Project Status](https://npm.github.io/statusboard/)** — View the health of all maintained open-source projects in one place.
* **[Support](https://www.npmjs.com/support)** — [File a support ticket](https://www.npmjs.com/support) for issues with the **npm** [website](https://npmjs.com) or [registry](https://registry.npmjs.org).

## Registry Configuration

By default, `npm` uses the **npm Public Registry** at [https://registry.npmjs.org](https://registry.npmjs.org), which is governed by the [npm Terms of Use](https://npmjs.com/policies/terms).
You can also point `npm` to any compatible third-party registry; see [configuring third-party registries](https://docs.npmjs.com/cli/v7/using-npm/registry) for details.

## Branding FAQ

### Should it be written as "npm", "NPM", or "Npm"?

Always write **`npm`** in all lowercase.
Only capitalize it where all-caps styling is standard, such as `man` page headers.

### Does "npm" stand for "Node Package Manager"?

No—**`npm`** is not an acronym for "Node Package Manager."
Instead, it is a recursive backronymic abbreviation for **"npm is not an acronym"** (if the project had been named "ninaa," it would be an acronym).

The precursor to **`npm`** was a bash utility named **"pm"**, short for **"pkgmakeinst"**—a bash function used to install packages across different platforms.
If **`npm`** ever stood for anything, it was "node pm" or "new pm."
