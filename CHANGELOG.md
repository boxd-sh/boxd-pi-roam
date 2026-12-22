# Changelog

## [0.1.0] (unreleased)

### Added

- Private previews, by default: the machine's main address points at a small gate on the machine that lets a request
  through to the app only with the preview's key, HTTP and WebSocket, on the machine's loopback (an app on `127.0.0.1`
  works; a Vite dev server needs no settings). The key is new for every preview, kept in the server's memory, and only
  the person's Preview panel gets it: a lock chip, **Private**, with Copy private link, New link and Make public.
  WebKit, which keeps the gate's cookie out of a frame, gets Open in new tab. An agent's `public: true` asks the person
  in the panel. Pi's port forwards show a private preview as `public: false`. Previews opened before this stay open
  links and show as Public.

- Needs Pi Roam 1.11.0 or newer, from npm. HTTP requests from a machine work with the pi-env it ships.
- boxd connection: an API key kept in Pi's vault, an org and a region, with Test connection.
- boxd machine: attach an existing machine, or create one (isolated, labelled, with a size, an idle hibernation and an
  optional delete-after). Delete at boxd for a machine the plugin created, after its name is typed. A retried create
  finds its machine by the name it planned and its label, never a fork or a machine made from a snapshot.
- The connector: wakes or starts the machine, puts pi-env there (checked by its SHA-256 before every start) and
  connects over boxd's streaming exec. Idle connections close so machines can hibernate.
- Live preview: a session's Preview view shows an app on the machine at its main address, beside the chat (one bar
  over the app; Wake while the machine sleeps; the ports listening now). Pi's port forwards (Settings, the agents'
  tools) work on boxd machines, and agents get a short how-to. One port at a time, an open link, the address put back
  on close.
- Kept terminals are kept apart by the boxd machine id: a fork, or a machine made from a snapshot, lists only the
  terminals opened on it, and nothing on its page reaches its source's.
- Session workers reach machines through the server's relay and never get the key.
- A machine's Settings say when it hibernates and what wakes it, in place of a Hibernate now button (the page itself
  woke the machine again). A machine already in Pi can't be attached a second
  time. A session's relay ticket is released once its agents have had no Work on the machine for 10 minutes.
- A blank or spaced API key is refused, so the boxd SDK never reads the server's own credentials. A create boxd
  rate-limits or refuses for quota ends in failed (Try again) instead of being retried. A machine whose thing is
  removed while its create runs is deleted at boxd. A created machine's name is recorded as soon as boxd made it. A
  delete at boxd cut short can be run again. The page says what an attached machine that isn't isolated gives agents,
  and that removing a connection leaves Pi unable to delete the machines it created with it.
- Fork this machine, in a machine's Settings: a new machine with its memory, files and running programs, isolated,
  with its own name and labels, the source's hibernate time and the delete-after asked for. A sleeping source stays
  asleep. The fork's address goes back to the port boxd finds, and its Settings say what still listens in it.
- Snapshots: Save a snapshot in a machine's Settings (it shows its progress until ready), Create from a snapshot when
  making a machine, and the org's snapshots in the connection's Settings, where Pi deletes only the ones it saved.
- Agents can create machines, a switch on the connection (off by default): agents create, fork and snapshot machines
  within a maximum, a size and a delete-after. Their machines are isolated, always hibernate, and show the session
  that made them. Agents can't delete machines.
- A fork, or a machine made from a snapshot, of a machine with a private preview: its copy of the gate is stopped and
  removed, and its address shows no app.
- The preview's gate keeps a quiet event stream open: only an app's answer to a request has a time limit.
