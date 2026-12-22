# Reference

How the plugin behaves in detail. To install and start, see the [README](../README.md).

- [Live preview](#live-preview)
- [Forks and snapshots](#forks-and-snapshots)
- [Machines agents make](#machines-agents-make)
- [Settings](#settings)
- [Deleting](#deleting)
- [Limits](#limits)
- [How it works](#how-it-works)
- [Security](#security)

## Live preview

A session's **Preview** view shows an app running on the boxd machine the conversation works on, beside the chat, like
a small browser: one bar (the port, the path, the link's chip, reload, a new tab, and a menu with Copy link, Change port
and Close preview), then the app. Open it from the **+** beside the session's tabs; it also opens by itself when the
session's agents open a preview. Its tab shows the app's name: the one the opener gave, else the page's title, else the
port.

- With nothing open, the panel lists the ports something listens on now and suggests one. **Open preview** opens it
  **private**: the machine's main address (`https://<name>.boxd.sh`, or `https://<name>.<region>.boxd.sh` outside
  boxd's default region) points at Pi's gate on the machine, which lets a request through to the app only with the
  preview's key. The app may listen on `127.0.0.1` or `0.0.0.0`: the gate reaches it on the machine's loopback, and
  tells the app its host is `localhost:<port>`, so a Vite dev server needs no `allowedHosts` (tested with Vite 8, hot
  reload included). The gate passes `X-Forwarded-Host` and `X-Forwarded-Proto` on.
- The bar's lock chip, **Private**, has a menu: **Copy private link** (anyone with this link can open the app until you
  close the preview), **New link** (a new key: the old link and every page opened with it stop working), and **Make
  public**. The link is `https://<address>/__boxd-pi/open#<key>`: the key after `#` never reaches a server or a
  `Referer`. The gate trades it once for a cookie (`__Host-`, `HttpOnly`, `Secure`, `SameSite=None`, `Partitioned`) and
  shows the app.
- **Make public** asks once, then points the address at the app's port: an open link, as before private previews. The
  chip shows a globe and **Public**; the menu then has **Make private** (with a new key). A public app must listen on
  `0.0.0.0`; Pi refuses one on `127.0.0.1` only. For a Vite dev server, allow boxd's hosts:

  ```js
  // vite.config.js
  export default { server: { host: "0.0.0.0", allowedHosts: [".boxd.sh"] } };
  ```

- Browsers: the frame works in Chromium (also with third-party cookies blocked) and Firefox. WebKit (Safari) keeps the
  gate's cookie out of the frame; the panel says so and offers **Open in new tab**, where the private link works.
  Tested with Playwright's Chromium 161, Firefox 162 and WebKit 27.2 on Linux.
- A machine has one main address, so it previews one port at a time. Changing the port asks first (a private preview
  gets a new key). **Close preview** puts the address back to what it reached before (the port boxd finds itself, or the
  port it was pinned to), stops the gate and removes it, and so does removing the machine from Pi (Pi tries that again
  while boxd can't be reached). After a close, no link of that preview opens anything.
- While a private preview is open, the main address reaches only the gate: a server on `0.0.0.0` on a common web port
  is no longer reachable there (boxd's own port finding is off until the close). Named addresses of the machine (made
  with `boxd machine proxy new`; Pi never makes one) reach their ports as before, with no gate in front. The gate's own
  port (47830) listens on every address of the machine, as boxd's address needs; on a machine with an org network,
  machines there can reach it, and it still asks for the key. An app on `0.0.0.0` stays reachable on those other
  addresses without the gate: keep a private app on `127.0.0.1`.

- Nothing answering (the app stopped, or a 502) shows **Try again**. While the panel shows that and the page is
  visible, it looks again every 2 s for 30 s, so an app that is still starting shows by itself. It never looks while
  the machine sleeps, and it stops on close or a switch of port. An app that forbids frames shows a new tab button.
- The key lives in the memory of Pi's server only. After a server restart a private preview gets a new key the next
  time its panel shows: the old link stops working. Hibernation, a reboot and a checkpoint restore of the machine keep
  the gate: it runs under systemd, starts again at boot, and the panel puts it right (its file, its settings, running)
  every time it checks the preview.
- On a machine you attached (one Pi didn't create), opening a preview changes a setting of that machine, so the panel
  asks first. Agents can't open a preview there.
- While the machine sleeps, the panel shows **This machine is asleep** and **Wake**: Pi wakes it through boxd's API, then
  loads the app, so boxd's browser check never shows in the panel. Visitors who open the link while it sleeps get that
  check first. Pi never turns boxd's bot protection off.
- If the address asks for a boxd sign-in (the machine's own setting or the org's default), the panel can't show it:
  boxd's sign-in page refuses to load in a frame. It offers the new tab. Pi never changes the sign-in setting.
- A preview left open keeps the machine awake while the app keeps a connection open (a dev server's hot reload does):
  with Vite's page open, a machine set to hibernate after 2 minutes stayed awake for 12; with no page open it hibernated
  after 2.

Agents use Pi's port forward tools (`pi__ports__forwards__list`, `open`, `close`) on the machine they work on. While a
session holds a boxd machine, the plugin tells its agents how: start the app, open it (private), and tell the person it
is in the panel. An agent never gets the key: its tool answers the address alone and `public: false`. An agent's
`public: true` keeps the preview private and asks the person in the panel (**Make public** or **Keep private**); only a
person makes a preview public. In Pi's Settings, a person's public switch makes it public or private. Switch the tools off in **Settings → Agent
tools → Port forwards**, which also lists each machine's preview. Opening a preview from the panel needs Edit on the
machine; Pi's own Settings and tools follow Pi's port forward rules (an owner at Admin for people; Use on port forwards
and Work on the machine for agents).

## Forks and snapshots

- **Fork this machine** (a machine's Settings; Edit on the machine and on its connection) makes a new machine thing
  at the same place. boxd copies the machine's memory and disk, so programs running there keep running in the fork,
  and a preview's app with them. Pi asks first and says so; a fork of a machine Pi didn't make is made only after
  that yes. The fork is isolated (also when the source isn't), gets its own name (`pi-roam-` and ten hex digits) and its own labels, the source's hibernate time, and the
  delete-after you give (empty: none, whatever the source's timer). A sleeping source stays asleep: boxd forks it as it
  is. One that is going to sleep is forked once it sleeps.
- The fork's main address is its own, and boxd would carry over the port the source's address pointed at. Pi points
  it back at the port boxd finds, then lists in the fork's Settings what listens in it. A server on `0.0.0.0` on a
  common web port (such as 3000) is open there, as on any machine.
- A private preview stays the source's: the copy's gate is stopped and removed. When the source's preview was private
  and an app in the copy listens on `0.0.0.0` on a port boxd would find by itself, the copy's address stays on the
  gate's port, where nothing answers, so that app is not published; its Settings say so. The source's preview keeps
  working. The same holds for a machine made from a snapshot.
- **Save a snapshot** (Edit) asks for a name and wakes the machine (a snapshot needs it running). Its Settings show
  the seconds until it is ready (a few seconds on the machines I tested), also after a server restart. One at a time
  per machine, and one save at a time per connection. Pi never saves over a snapshot that exists. A save whose answer
  was lost is still known as this Pi's, so it can be deleted.
  A snapshot holds the machine's memory and files, secrets included; anyone in your boxd org who can see snapshots
  can make a machine from it.
- **Create from a snapshot** is the third choice when you add a machine: the org's snapshots in the region, each with
  its size and date. The machine has the snapshot's size, is isolated, gets its own name and labels, and no
  delete-after unless you give one. The first
  machine made from a new snapshot can take a few seconds more; its Settings say it is being created.
- The connection's Settings list the org's snapshots. **Delete** shows only on one this Pi saved, for a person with
  **Delete snapshots** (Admin), after they type its name.
- A fork, and a machine made from a snapshot, count as created by Pi: **Delete the machine at boxd** works on each of
  them, by its own id and label, never on its source.

## Machines agents make

**Agents can create machines** is a switch in the boxd connection's Settings, off by default. With it on, a session's
agents working on a boxd machine of that connection get four tools (behind code mode):

| Tool | What it does |
| --- | --- |
| `boxd__machines__machine__list` | What agents may make, and the machines agents made that still exist |
| `boxd__machines__machine__create` | A new machine (`size`, `hibernateAfterMinutes`) |
| `boxd__machines__machine__fork` | A fork of the machine the agent works on |
| `boxd__machines__machine__snapshot` | A snapshot of it (`name`), waiting until ready |

- Limits, set with the switch: the most machines agents made that exist at once (3), the most snapshots (3), the
  largest size (2 vCPU / 8 GB; a fork is refused when the machine it copies is larger) and the delete-after (24 hours;
  empty: never). Their machines are always isolated and always hibernate when idle
  (30 minutes unless the agent asks otherwise, or the source's time for a fork).
- The count is of machines agents made with that connection that boxd still has, also those removed from Pi, and of
  makes not finished yet (while their machine is being created, or its create failed and may be tried again). It is taken one make at a time, from what Pi stored and what boxd lists, so calls at the same
  time and a restart don't pass it. Over the maximum, the tool refuses and says what to do: work on a machine already made, or ask a person.
- Agents' snapshots have a maximum too: the most they saved with the connection that still exist (3). A person's
  snapshots don't count.
- Agents can't attach a machine, delete one, make one from a snapshot, or fork or snapshot a machine Pi didn't create.
  A retried call, or one whose answer was lost, makes no second machine.
- Each such machine shows **Made by an agent** in its Settings, with a link to the session.
- After a make, an agent can work there itself with Pi's `pi__sessions__session__configure({ location: { folder,
  machine } })`, or start a subagent there with `pi__subagents__tools__spawn({ ..., location: { folder, machine } })`,
  where `machine` is the make's answer. The plugin's how-to for agents says so.

## Settings

| Thing | Setting | What it does |
| --- | --- | --- |
| connection | API key | Kept in Pi's vault. Shown only as when it was saved. **Replace key** puts a new one there; machines reconnect with it. |
| connection | Org | The boxd org whose machines Pi uses and creates. Empty: the key's own machines. |
| connection | Region | Where Pi looks for and creates machines. Empty: boxd's default region. |
| connection | Agents can create machines | Off by default. Its maximum, size and delete-after: [Machines agents make](#machines-agents-make). |
| machine (create) | Size | 1 vCPU/4 GB, 2/8, 4/16 or 8/32. |
| machine (create) | Hibernate after idle | Minutes without use before boxd hibernates the machine (0: never). The next use wakes it. |
| machine (create) | Delete after | Hours after which boxd deletes the machine and its disk. Empty: never. |

A machine Pi creates is isolated (no org network, no metadata endpoint, no boxd CLI inside), has standby turned off,
and carries the labels `managed-by=pi-roam` and `pi-roam-thing=<the Pi thing's id>`. Its name is `pi-roam-` and ten hex
digits of a hash of the thing's id.

**A machine's HTTPS address is public.** Every boxd machine has one from the start, made of its name and region (for
example `https://<name>.nyc.boxd.sh`). Nobody has to ask for it. A server you or an agent start on the machine on
`0.0.0.0`, on the port the address forwards to, can be opened by anyone who has the address, with no sign-in. That
port is 8000, or a common web port boxd detects: on the machines I tested, a server on port 3000 was served. A server
on `127.0.0.1` can't be reached from outside. The name of a machine Pi creates ends in ten hex digits from a hash of
the thing's id, so its address is hard to guess from outside; anyone who can see the thing's id (in Pi, or in the
machine's labels at boxd) can work it out. An attached machine keeps the name it has.
To let only people with access to the machine through, turn on a boxd sign-in for the address
([Require a sign-in](https://docs.boxd.sh/guides/proxy-sign-in)):

```sh
boxd machine proxy set-auth --vm <name> --auth on
```

Who may do what: an Editor of a place adds connections and machines there and changes them (Edit). Creating or
attaching a machine needs Edit on the connection. Deleting a machine at boxd needs Admin. Using a machine follows Pi's
machine rule: people need Use, a session's agents need Work.

For operators, the server reads three environment variables: `BOXD_PI_ROAM_MACHINE_PREFIX` (the name prefix, default
`pi-roam-`), `BOXD_PI_ROAM_LABELS` (`key=value,key=value` added to every machine it creates) and
`BOXD_PI_ROAM_BASE_URL` (another boxd API endpoint). The boxd SDK also reads `BOXD_BASE_URL` and `BOXD_REGION` from the
server's environment: with an empty Region, a `BOXD_REGION` set there decides.

## Deleting

To remove everything: delete each machine you made at boxd (below), remove the machine things and the connection
from Pi (Delete under Manage; removing the connection removes its key from Pi's vault), then
`pi-roam plugin remove <the plugin's folder>`.

The plugin deletes a machine at boxd only when you ask: **Delete the machine at boxd** in the machine's Settings, after
you type its name. It does that only for a machine it created, by the machine's id, after checking at boxd that the
machine's `pi-roam-thing` label names this thing. That id is the one Pi's create made, or found by the name Pi planned
for it and the label. A fork, or a machine made from a snapshot, carries its source's labels but has its own name and
id, so Pi never takes it for the one it created. An attached machine is never deleted. If a machine thing is removed
while its machine is still being created, the plugin deletes that new machine at boxd once the create answers, since
nothing in Pi could reach it any more.

Removing a machine thing from Pi (Delete under Manage) keeps the machine at boxd. Removing a connection keeps every
machine too, and Pi can no longer delete the ones it created with it: delete those first.

## Limits

- Linux machines only (x86-64 and arm64), as boxd's are.
- Pi keeps one connection to each machine on its server, and one per session working there. A connection with nothing
  going on closes after half the machine's hibernate time (at least 15 s, at most 5 minutes) so boxd can hibernate the
  machine; the next command opens a new one. On a machine that never hibernates, connections stay open. pi-env's HTTP
  helper (for requests sent from the machine) doesn't keep a connection open; it starts again at the next request. A running command, an open terminal or a file watch keeps it open.
- What keeps a machine awake, as boxd counts it: an open connection. A session working on the machine holds a watch on
  its skills folders while the session's worker runs (Pi ends an unused worker after 5 minutes), so a machine with a
  session on it hibernates about 5 minutes later than its idle time says. Opening the machine's Settings wakes it:
  Pi's Terminals list there reads the machine.
  Kept terminals live on in the machine through a close.
- A request sent in the very moment a connection closes for idleness can fail as lost; the next one works.
- A fork of a machine, or a machine made from a snapshot of one, is a copy with its memory: the programs running on
  the source and its kept terminals go on running on the copy. Attached in Pi, it works as any machine, and Pi never
  offers to delete it. Pi keeps each machine's terminals by its boxd machine id, so a copy (and a copy of a copy)
  lists only the terminals opened on it, and nothing done on its page reaches the source. The terminals it got from
  its source are not listed in Pi and Pi doesn't end them: their programs run on in the copy until you end them there.
  pi-env keeps a file for each kept terminal; in a terminal on the copy,
  `grep -H -o '"holder":[0-9]*\|"pid":[0-9]*\|@boxd:[^"]*' /tmp/pi-env-*/*/*.json` shows each one's holder, its program
  and the boxd machine id it was opened on. One with another id than the copy's came from its source. End it with `pkill -KILL -s <pid>; kill <holder>`.
- Terminals kept on the machine through another machine in Pi (an SSH host that is the same machine) are not listed in
  its Settings.
- The Preview panel shows addresses under `boxd.sh` only (Pi's page allows frames from `https://*.boxd.sh`). A custom
  domain opens in a new tab.
- A preview is a setting of the machine at boxd (its main address points at the port, or at the gate). If Pi loses its
  data before the preview is closed, put the address back yourself, and stop the gate:
  `boxd machine proxy set-port --port=auto`, then on the machine `sudo systemctl disable --now boxd-pi-gate`.
- A private preview needs Node.js on the machine (every boxd machine has it) and `sudo` for the gate's systemd unit.
- A fork or a snapshot's machine made outside Pi (with boxd's CLI or console) of a machine with an open preview keeps
  that setting: its own address points at the same port, or at the copied gate. A copied gate answers no key, the
  source's included: it serves only the address and host name it was set for, and a copy has its own. A public
  preview's copied app runs on in the copy, an open link. On such a copy, stop the app, or stop the gate
  (`sudo systemctl disable --now boxd-pi-gate`) and keep apps on `127.0.0.1` before you run `boxd machine proxy
  set-port --port=auto`. Copies made in Pi are handled by Pi ([Forks and snapshots](#forks-and-snapshots)).
- While the address finds its port itself (boxd's default), boxd may point it at a common web port something listens
  on, such as 5173. Closing a preview puts back that setting, not a port.
- Restoring a checkpoint ends the commands Pi was running on the machine (the session says "the connection through
  the server closed"); kept terminals come back as they were at the checkpoint.
- One machine per thing. A new machine made by itself at each session's start, from a snapshot or a fork, is not in
  this version: Pi Roam's plugin API has no hook yet for a machine kind to make one then. Agents can make one with
  their tools and move there.
- A session's worker that reads its output too slowly (more than 64 MiB behind) loses its connection instead of growing
  the server's memory.
- Every call to boxd has a time limit: 60 s, 180 s for a create, 120 s for a machine to run again after a wake or
  start, 90 s for pi-env to answer at a start.

## How it works

```
Pi server ──── boxd SDK (API key) ──── streaming exec: pi-env serve ──── the machine
    │                                         ▲
    └── relay (local socket, per-holder ticket)┘
           ▲
session worker (no key)
```

- **Connections.** Pi talks to a machine with pi-env, its own small helper, over one long-lived command started with
  boxd's streaming exec (stdin and stdout carry pi-env's frames, stderr its log). Before every start the command checks
  the helper's SHA-256; when it is missing or different, the plugin uploads the right one, checks it again and starts it.
- **Waking.** Each connection checks the machine first: it wakes a hibernated machine and starts a stopped one.
- **Idle.** The plugin follows pi-env's frames by their headers. With no open request and nothing but keepalives for
  the idle time, it closes the stream, because an open stream keeps a boxd machine awake.
- **Workers.** A session's worker asks the server for a target (a local socket and a ticket, only while its agents have
  Work on the machine) and connects through the server's relay. The server opens the stream to the machine with the
  key. The worker never gets the key. When the agents lose Work, their connections close; after 10 minutes without
  Work (the session ended) the ticket is released, and a worker that gets Work back asks for a new one.
- **One machine, one thing.** Attaching a machine another machine thing already holds is refused.
- **Private previews.** Pi points the machine's main address at its gate: one Node.js file, uploaded and checked by its
  SHA-256 (as pi-env is, and again by its systemd unit before every start), with its settings in a file only the
  machine's user reads (the app's port, the address, the host name, and the key's SHA-256). Pi makes the key (256
  random bits) for each preview opened and for New link, keeps it in the server's memory, and gives it only to the
  Preview panel of a person with Edit on the machine. The gate compares in constant time, strips its cookie and its
  paths before the app sees a request, limits headers to 16 KiB, times out, logs no request, and refuses other methods
  on its own paths.
- **Kept terminals.** pi-env keeps a terminal's program running on the machine under a scope Pi names. The plugin adds
  the machine's boxd id to every scope, so a fork or a machine made from a snapshot, which has its own id, never lists
  or reaches the terminals it got from its source. Hibernation, a checkpoint restore and a server restart keep the id,
  so a machine keeps its terminals through them.
- **Creating.** Pi creates the machine after the thing is made, and retries a failed try. Each try first looks for a
  machine with this thing's label and the name planned at the make, so a retry, or a create whose answer was lost,
  never makes a second machine, and never adopts a fork of the first.

## Security

- The API key is kept in Pi's vault (`pi.secrets`): encrypted with the vault's key, bound to the connection thing,
  removed with it. A person's key goes from their browser to Pi's server only to be staged under a handle that only
  they can use, for 15 minutes at most; a make or Replace key takes it from there into the vault. Pages, workers and the store see only the handle or the vault's token.
- In memory the key is on Pi's server only: in the boxd client of its connection, and for up to 15 minutes in the
  staging of a key a person typed (each Test connection stages it again). Session workers, which run the agents, never
  get it. The live tests check a real worker's environment, memory and Pi's data folder for it.
- Machines Pi creates are isolated. Agents run as the machine's user with that machine's access; give them a machine
  you would give them. A machine that isn't isolated (one you attach) has boxd's metadata endpoint, its `boxd` CLI and
  its connected services, signed in as the machine's owner: agents working there can use the owner's boxd account.
- A key must be at least 8 characters with no spaces. The plugin never lets the boxd SDK run without a key, which would
  make it read credentials from the server's environment (`BOXD_TOKEN`, `BOXD_API_KEY`, or on a boxd machine its
  metadata endpoint).
- A private preview's key is never in the store, a command's arguments, a file on the machine, an agent's tool answer
  or the transcript: the panel asks the server for the link, and the gate keeps only its SHA-256. The gate guards the
  machine's main address from the internet, not the machine from its own agents, who run as its user with sudo. The live tests check
  the machine's processes and the gate's settings for it.
- The relay's socket is in a private folder (mode 0700) on Pi's server. Like Pi's own SSH sockets, it is no boundary
  between processes of the server's OS user.

See [SECURITY.md](../SECURITY.md) for reporting a problem.
