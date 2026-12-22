# Reference

How the plugin behaves in detail. To install and start, see the [README](../README.md).

- [Live preview](#live-preview)
- [Settings](#settings)
- [Deleting](#deleting)
- [Limits](#limits)
- [How it works](#how-it-works)
- [Security](#security)

## Live preview

A session's **Preview** view shows an app running on the boxd machine the conversation works on, beside the chat, like
a small browser: one bar (the port, the path, a **Public** chip that copies the link, reload, a new tab, and a menu with
Copy link, Change port and Close preview), then the app. Open it from the **+** beside the session's tabs; it also
opens by itself when the session's agents open a preview. Its tab shows the app's name: the one the opener gave, else
the page's title, else the port.

- With nothing open, the panel lists the ports something listens on now and suggests one. **Open preview** points the
  machine's main address (`https://<name>.boxd.sh`, or `https://<name>.<region>.boxd.sh` outside boxd's default
  region) at that port. **Anyone with the link can open your app**:
  the panel says so before you open it, and the **Public** chip says it after.
- A machine has one main address, so it previews one port at a time. Changing the port asks first. **Close preview**
  puts the address back to what it reached before (the port boxd finds itself, or the port it was pinned to), and so
  does removing the machine from Pi (Pi tries that again while boxd can't be reached).
- The app must listen on `0.0.0.0`. One on `127.0.0.1` only can't be reached from the address: Pi refuses to open it,
  or the panel shows the command to start it right. For a Vite dev server, allow boxd's hosts; hot reload then works in
  the panel as it does locally (tested with Vite 8):

  ```js
  // vite.config.js
  export default { server: { host: "0.0.0.0", allowedHosts: [".boxd.sh"] } };
  ```

- Nothing answering (the app stopped, or a 502) shows **Try again**. An app that forbids frames shows a new tab button.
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
session holds a boxd machine, the plugin tells its agents how: start the app on `0.0.0.0`, open it with
`public: true` (the preview is an open link), and say so to the person. Switch the tools off in **Settings → Agent
tools → Port forwards**, which also lists each machine's preview. Opening a preview from the panel needs Edit on the
machine; Pi's own Settings and tools follow Pi's port forward rules (an owner at Admin for people; Use on port forwards
and Work on the machine for agents).

## Settings

| Thing | Setting | What it does |
| --- | --- | --- |
| connection | API key | Kept in Pi's vault. Shown only as when it was saved. **Replace key** puts a new one there; machines reconnect with it. |
| connection | Org | The boxd org whose machines Pi uses and creates. Empty: the key's own machines. |
| connection | Region | Where Pi looks for and creates machines. Empty: boxd's default region. |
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
- A preview is a setting of the machine at boxd (its main address points at the port). If Pi loses its data before the
  preview is closed, put the address back yourself: `boxd machine proxy set-port --port=auto`.
- A fork of a machine with an open preview, or a machine made from a snapshot of one, keeps that setting: its own
  address points at the same port, and the copied app runs on in it, an open link that Pi doesn't list as a preview.
  On the copy, run `boxd machine proxy set-port --port=auto`, or stop the app there.
- While the address finds its port itself (boxd's default), boxd may point it at a common web port something listens
  on, such as 5173. Closing a preview puts back that setting, not a port.
- Restoring a checkpoint ends the commands Pi was running on the machine (the session says "the connection through
  the server closed"); kept terminals come back as they were at the checkpoint.
- One machine per thing. A new machine per session, made from a snapshot or a fork, is not in this version: Pi Roam's
  plugin API has no hook yet for a machine kind to make one at a session's start.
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
- The relay's socket is in a private folder (mode 0700) on Pi's server. Like Pi's own SSH sockets, it is no boundary
  between processes of the server's OS user.

See [SECURITY.md](../SECURITY.md) for reporting a problem.
