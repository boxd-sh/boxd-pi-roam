# Security

## Reporting a problem

Please report security problems privately: open a
[GitHub security advisory](https://github.com/boxd-sh/boxd-pi-roam/security/advisories/new) or write to
contact@boxd.sh. Please don't open a public issue for them. I answer within a few working days.

## Supported versions

| Version | Supported |
| --- | --- |
| 0.1.x | yes |

## Scope

In scope: how this plugin keeps the boxd API key (Pi's vault, the server's memory, the staging of a key), what a
session's worker can reach (the relay, its tickets, the machine rule), which machines and snapshots it creates or
deletes at boxd, the limits on machines agents make, the pi-env helper it puts on machines (its upload and its SHA-256
check), and the preview's gate (its key, its cookie, what it lets through to the app).

Out of scope: Pi Roam itself, pi-env, and boxd's platform. Report those to Earendil and to boxd.

## Running agents safely

- Let Pi create machines for agents: they are isolated (no org network, no metadata endpoint, no boxd CLI inside).
- Give agents a machine you would give them. They run as the machine's user, with what that machine can reach.
- A machine's HTTPS address is public from the start. A server you or an agent start there on `0.0.0.0`, on the
  port the address forwards to (8000, or a common web port boxd detects, such as 3000), is open to anyone who has the
  address, with no sign-in. Keep servers on `127.0.0.1`, or turn on a boxd sign-in for the address
  ([Require a sign-in](https://docs.boxd.sh/guides/proxy-sign-in)). The address holds the machine's name. A machine Pi
  creates has ten hex digits from a hash of its thing's id in it: hard to guess from outside, not a secret.
- A preview (the session's Preview view, or an agent's port forward tool) is private: the machine's main address points
  at Pi's gate on the machine, which lets a request through only with the preview's key. The key is 256 random bits,
  new for every preview and with New link, kept in the memory of Pi's server, and shown only in the Preview panel of a
  person with Edit on the machine. The machine gets its SHA-256 alone. Anyone with the private link can open the app
  until you close the preview or make a new link: share it as you would a password.
- A public preview makes the app an open link at the machine's main address: anyone with the address can open it. Only
  a person makes a preview public, in the panel (an agent can only ask) or in Pi's Settings. Pi asks first on a machine
  you attached, never makes an app bound to `127.0.0.1` only public, never changes the address's sign-in setting, and
  puts the address back when the preview closes (if boxd can't be reached then, the preview stays listed until it can).
  Switch agents' port forward tools off where they shouldn't open previews.
- While a private preview is open, the main address reaches only the gate. The gate guards that address, nothing else:
  an app on `0.0.0.0` is also reachable on the machine's other addresses (named addresses, exposed ports, the org
  network of a machine that has one). Keep a private app on `127.0.0.1`.
- The gate guards the address from the internet, not the machine from its agents. Agents run as the machine's user,
  with sudo: they could change the gate or, on a machine that isn't isolated, the address with boxd's CLI. Pi never
  gives them the key, and only a person makes a preview public in Pi.
- The plugin lets Pi's page show `https://*.boxd.sh` in a frame (its CSP `frame-src`), so the Preview panel can show a
  machine's address. The app runs in that frame on its own origin, sandboxed, never Pi's.
- A fork, or a machine made from a snapshot, holds its source's memory and files, secrets included, and its programs
  keep running. Forking needs Edit on the machine and on its connection; a machine Pi didn't make is forked only after
  the person said yes. A snapshot can be used by anyone in your boxd org who can see snapshots. Pi makes every fork isolated,
  even of a machine that isn't, and points a fork's address back at the port boxd finds, so a preview open on the
  source is not published by the fork. A server on `0.0.0.0` on a common web port is reachable there, as on any
  machine: the fork's Settings list what still listens.
- **Agents can create machines** is off until a person with Edit on the connection switches it on. Agents then create,
  fork and snapshot machines with it, never more than its maximum that still exist (counted from what Pi stored and
  what boxd has, one make at a time), never larger than its size (a fork of a larger machine is refused), always
  isolated, always hibernating, deleted after its delete-after. They can't attach, delete, or fork or snapshot a machine Pi didn't create. A person deletes
  their machines.
- Use **Delete after** for machines that should not outlive a piece of work, and hibernation for the rest.
- Use a boxd API key for Pi alone, so you can revoke it without touching anything else.
