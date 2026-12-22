# boxd machines

Give your [Pi Roam](https://github.com/earendil-works/pi/tree/main/apps/roam) agents their own cloud computer, and see
the app they build beside the chat.

![One prompt in Pi Roam forks a boxd machine three times. The original shows a small island in spring, the three forks show it in summer, autumn and winter, each in its own private preview](assets/four-seasons.webp)

*One prompt, three forks. Each season runs on its own boxd machine, with its own private preview.*

By default, Pi Roam's agents work on the computer Pi runs on. This plugin adds
[boxd](https://boxd.sh?ref=boxd-pi-roam) machines as a place to work: full Linux VMs in the cloud, each with its own
disk. The agents' commands and files, your terminals and the Files view all run there.

- **Ready in about a second.** Create a machine from Pi's Settings, or use one you already have.
- **Sleeps when nobody uses it.** The machine hibernates with its programs in memory. The next command wakes it in about
  0.3 seconds.
- **Live preview.** Ask the agent to show you the app. It opens in a panel beside the chat, private to you, and hot
  reload works.
- **No SSH.** You need one boxd API key. It stays on Pi's server, and agents never get it.

## Install

You need Node.js 26.15.1 or newer. Check it first with `node -v`.

```sh
npm install -g --ignore-scripts @earendil-works/pi-roam@latest
pi-roam
```

Open the link it prints. It works once; run `pi-roam` again for a new one. With Pi running, add the plugin from a
second terminal:

```sh
pi-roam plugin install npm:boxd-pi-roam
```

If you get `command not found: pi-roam`, your Node is too old: update it and install again.

<details>
<summary>Install from git or a folder</summary>

```sh
pi-roam plugin install git:github.com/boxd-sh/boxd-pi-roam
```

```sh
git clone https://github.com/boxd-sh/boxd-pi-roam.git
cd boxd-pi-roam
npm install --ignore-scripts
pi-roam plugin install "$PWD"
```

</details>

## Quick start

A new Pi first asks for a model provider, because sessions need one. Then:

1. **Get an API key** from the [boxd console](https://app.boxd.sh/keys?ref=boxd-pi-roam), or run
   `boxd auth keys create pi-roam`.
2. **Connect boxd.** In the Coding app, open **Settings** (the gear at the bottom of the sidebar), then **New here** and
   **boxd connection**. Paste the key, fill in your org and region (such as `fra` or `nyc`), press
   **Test connection**, and make it.
3. **Add a machine.** **New here**, **Machines**, **boxd machine**. Create a new one, or pick one you have.
4. **Start a session on it.** In a new session, open **Work …** above the message box, then **Choose a folder…**, and pick your machine.

Now ask for something you can look at:

> Build a small web app and show me the preview.

## Live preview

The agent starts the app on the machine and opens it beside the chat. You can open one yourself too: press **+** beside
the session's tabs, choose **Preview**, and pick the port.

A preview is private: the machine's address opens the app only with its private link. Keep the app on `127.0.0.1`, and
no other address reaches it; a Vite dev server needs no settings. The lock **Private** in the bar has
**Copy private link** (anyone with it can open the app until you close the preview) and **New link** (the old link stops
working).

![A shop app the agent built, open in the preview beside the chat, with the Private menu open: Copy private link, New link, Make public](assets/preview.webp)

To let anyone with the address in, choose **Make public** there. An agent can only ask for it; you confirm in the panel.
A public app must listen on `0.0.0.0`. For a Vite dev server:

```js
// vite.config.js
export default { server: { host: "0.0.0.0", allowedHosts: [".boxd.sh"] } };
```

> [!IMPORTANT]
> Every boxd machine has a public address. Without a preview, a server on `0.0.0.0` on a common web port, such as 3000,
> can be reached there. While a private preview is open, the address reaches only the preview. Named addresses you made
> at boxd are not behind it. To let only people with access to the machine in,
> [require a boxd sign-in](https://docs.boxd.sh/guides/proxy-sign-in). The app then opens in its own tab.

Safari and other WebKit browsers keep the preview's cookie out of the panel: the panel offers **Open in new tab**.

A machine previews one port at a time. A preview of an app with hot reload keeps the machine awake while it is open.

## Forks, snapshots and agents

### Forks

**Fork this machine**, in a machine's Settings, makes a copy: memory, files and running programs.
The fork has its own public address, pointed back at the port boxd finds. Its Settings say what still listens.

![The Fork this machine part of a machine's Settings, asking to confirm, with an optional delete-after time](assets/fork.webp)

Only the machine is copied, not the chat. Secrets on the machine are copied too. Each fork is billed as its own machine.

### Snapshots

**Save a snapshot** is in a machine's Settings too. **Create from a snapshot** is the third choice when you add a
machine.
A snapshot holds the machine's memory and files, secrets included.

![Adding a boxd machine from a snapshot: three snapshots of the shop app with their sizes and dates](assets/snapshot.webp)

### Agents

**Agents can create machines** is a switch on the boxd connection, off by default. Agents then create, fork and
snapshot machines, up to a maximum (3 machines, 3 snapshots by default), isolated, hibernating, deleted after
24 hours by default.
They can't delete any. Each shows "Made by an agent" with its session.

![The Agents can create machines switch on the boxd connection, with its limits](assets/agents.webp)

Ask for a fork, and the agent makes it and moves its session there:

![An agent asked to fork the machine and try the new checkout there: its steps fork the machine and move the session, and its answer says the original is untouched](assets/agent-fork.webp)

## Good to know

- **Deleting.** The plugin deletes a machine only when you ask for it in the machine's Settings and type its name, and
  only a machine it created. The one exception: remove a machine from Pi while it is still being created, and the
  plugin deletes it. Otherwise, removing a machine from Pi keeps it at boxd, where you keep paying for it.
- **Your key.** It is kept in Pi's vault, on Pi's server. The sessions that run the agents never get it.
- **Machines you attach.** The ones Pi creates are isolated from your boxd account. A machine you attach may not be: on
  one that isn't isolated, agents can use its owner's boxd account.
- **Costs.** Machines are billed by boxd. A hibernated machine costs only its disk. See
  [pricing](https://boxd.sh/pricing?ref=boxd-pi-roam).
- **Not possible yet.** A fresh machine for every session: Pi Roam has no hook for it.

I tested version 0.1.0 with Pi Roam 1.11.0 on Linux. I haven't tested it on macOS or Windows yet. Pi Roam is new, and
its plugin API may still change.

## When something goes wrong

Failures show in the Settings of the connection or the machine, with boxd's own words under Details.

| You see | What happened | What to do |
| --- | --- | --- |
| boxd refused the API key | The key is wrong, incomplete or revoked | Replace the key |
| The key may not do this | The key has no access to that org or region | Check the org and region, and that the key belongs to that org |
| boxd has no such machine | The machine was deleted at boxd | Remove the thing, or attach another machine |
| That machine is already a machine in Pi | Another machine thing holds it | Use that one, or pick another machine |
| Pi can't reach boxd right now | No connection from Pi's server to boxd | Check the server's internet connection, try again |
| boxd did not answer in time | A call took more than 60 s (180 s for a create) | Try again in a minute |
| boxd asked Pi to slow down | Rate limit | Wait a minute |
| The machine failed at boxd | The machine's status at boxd is `failed` | Start it from the boxd console |
| Pi could not start its helper (pi-env) | pi-env would not start on the machine | Read the details; Refresh and try again |
| The connection's key is missing from Pi's vault | The vault lost the value (a restore without its key) | Replace the key |
| The create failed | boxd refused the create (quota, size, rate limit) | Fix the cause, then **Try again** in the machine's Settings |

A machine that can't be reached shows as unavailable in Pi's machine lists until the next connect works.

## More

- [Reference](docs/reference.md): every setting, limits, how it works, and what happens with forks, snapshots and
  checkpoints
- [Development](docs/development.md): checks and live tests
- [Security](SECURITY.md): how to report a problem
- [Changelog](CHANGELOG.md)

MIT licensed. See [LICENSE](LICENSE).
