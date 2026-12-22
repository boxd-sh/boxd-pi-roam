# Development

```sh
npm install --ignore-scripts
npm run format
npm run check        # tsc, Biome, pi-roam plugin check
npm test             # unit and server tests, a fake boxd; the connector on this computer with Pi's own pi-env
npm run test:page    # the page parts on Pi Roam's page stand-ins
```

Live tests run against real boxd and create billed machines there, so they run only when asked for
(`BOXD_PI_ROAM_LIVE=1`). They load the plugin from a folder installed as Pi installs plugins (`BOXD_PI_ROAM_PLUGIN_DIR`),
because the repository's own `node_modules` holds Pi Roam's built-in plugins:

```sh
BOXD_PI_ROAM_LIVE=1 BOXD_API_KEY=bxd_... BOXD_ORG=my-org BOXD_REGION=fra \
BOXD_PI_ROAM_PLUGIN_DIR=/path/to/installed/boxd-pi-roam \
BOXD_PI_ROAM_ATTACH=<an existing machine id> \
npm run test:live
```

They test the key, add a connection, create a machine, reach it as Files does (commands, files, the folder listing, a
terminal, an HTTP request from the machine), run an agent there with a scripted model (bash, read, write, edit), go on
after a hibernation and a server restart, run two sessions on two machines at once, let an idle machine hibernate while
Pi holds it, check that a session's worker never has the key, and delete each machine they created through the
plugin's own delete, also after a failed case. `copies.e2e.ts` forks a sleeping machine, saves a snapshot and makes a
machine from it, and lets an agent make machines within a connection's limits (ten at once too); it deletes every
machine and the snapshot it made, through the plugin. `npm run test:screens` takes screenshots of the Settings pages
(`PI_ROAM_BROWSER_TESTS=1 CHROMIUM_BIN=...`).

## Install a packed version

`pi-roam plugin install` takes no tarball. To install a packed one, unpack it and install its dependencies as Pi does
for npm and git sources:

```sh
tar -xzf boxd-pi-roam-0.1.0.tgz
cd package
npm install --omit=dev --legacy-peer-deps --ignore-scripts
pi-roam plugin install "$PWD"
```
