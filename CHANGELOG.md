# Changelog

## [0.1.0] (unreleased)

### Added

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
