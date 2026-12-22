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
session's worker can reach (the relay, its tickets, the machine rule), which machines it creates or deletes at boxd,
and the pi-env helper it puts on machines (its upload and its SHA-256 check).

Out of scope: Pi Roam itself, pi-env, and boxd's platform. Report those to Earendil and to boxd.

## Running agents safely

- Let Pi create machines for agents: they are isolated (no org network, no metadata endpoint, no boxd CLI inside).
- Give agents a machine you would give them. They run as the machine's user, with what that machine can reach.
- A machine's HTTPS address is public from the start. A server you or an agent start there on `0.0.0.0`, on the
  port the address forwards to (8000, or a common web port boxd detects, such as 3000), is open to anyone who has the
  address, with no sign-in. Keep servers on `127.0.0.1`, or turn on a boxd sign-in for the address
  ([Require a sign-in](https://docs.boxd.sh/guides/proxy-sign-in)). The address holds the machine's name. A machine Pi
  creates has ten hex digits from a hash of its thing's id in it: hard to guess from outside, not a secret.
- A preview (the session's Preview view, or an agent's port forward tool) makes an app an open link at the machine's
  main address: anyone with the link can open it. Pi says so before it opens one, asks first on a machine you attached,
  never opens one on an app bound to `127.0.0.1` only, never changes the address's sign-in setting, and puts the
  address back when the preview closes (if boxd can't be reached then, the preview stays listed until it can).
  Agents open one only by passing `public: true`; switch their port forward tools off where they shouldn't.
- The plugin lets Pi's page show `https://*.boxd.sh` in a frame (its CSP `frame-src`), so the Preview panel can show a
  machine's address. The app runs in that frame on its own origin, sandboxed, never Pi's.
- Use **Delete after** for machines that should not outlive a piece of work, and hibernation for the rest.
- Use a boxd API key for Pi alone, so you can revoke it without touching anything else.
