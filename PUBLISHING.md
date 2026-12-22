# Publishing

Nothing is published yet. This package depends on `@earendil-works/pi-roam` as a peer (`^` the version tested) and
a dev dependency (that version exactly).

1. `npm install --ignore-scripts`.
2. `npm run check`, `npm test`, `npm run test:page`.
3. The live tests against real boxd (docs/development.md), with the plugin installed from the packed package, and
   `test/live/screens.e2e.ts`; look at the screenshots.
4. `npm pack`, install the tarball in a fresh folder as Pi does (`npm install --omit=dev --legacy-peer-deps
   --ignore-scripts`), `pi-roam plugin install <that folder>` on a running Pi, and run the README's quick start.
5. Set the version in `package.json` and `plugin.json` (they must match) and the date in `CHANGELOG.md`.
6. `npm publish`, then tag `v<version>` and push the tag.
7. Then `pi-roam plugin install npm:boxd-pi-roam` on a fresh Pi and run the quick start once more.
