# OpenRig Status

[![CI](https://github.com/AwaNoodle/openrig-status/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/AwaNoodle/openrig-status/actions/workflows/ci.yml?query=branch%3Amain)
![Node.js 22](https://img.shields.io/badge/node-22-339933?logo=nodedotjs&logoColor=white)
![Docker](https://img.shields.io/badge/docker-ready-2496ED?logo=docker&logoColor=white)

A read-only status page for the local OpenRig install:

- **Running rigs**: the rigs the OpenRig daemon has, drawn with their pods, members and links,
  and each seat's status (working, idle, waiting for input, needs attention, stopped). Click a
  seat for its session, startup state, queue work, latest error and attach command.
- **Definitions**: the rig specs in OpenRig's spec folders, checked against the RigSpec rules.

Status is read when the page loads and when you press a section's refresh icon (each section
refreshes on its own); it does not update by itself. Either section can be collapsed from its
heading, and the page remembers that. Nothing in the page changes a rig.

## Run in Docker

```sh
mkdir -p ~/.openrig/specs   # first time only, if it does not exist yet
docker compose up -d --build
```

Then open http://127.0.0.1:8080 (or http://localhost:8080; other host names are refused).
Stop it with `docker compose down`.

The OpenRig daemon must be running on this machine (`rig daemon start`). The container reaches it
at `host.docker.internal:7433`; set `OPENRIG_DAEMON_URL` if yours uses another port (see
`~/.openrig/daemon.json`). Only read requests are sent, and resume tokens and captured terminal
text from the daemon are not passed to the page.

Two definition folders are mounted **read-only**:

| Sidebar section | Host folder (default) | Override with |
|---|---|---|
| Spec library | `~/.openrig/specs` (where `rig specs add` puts your specs) | `OPENRIG_SPECS_DIR` |
| Built-in rigs | `~/.local/lib/node_modules/@openrig/cli/daemon/specs/rigs` | `OPENRIG_BUILTIN_RIGS_DIR` |

If OpenRig is installed somewhere else, point at it:

```sh
OPENRIG_BUILTIN_RIGS_DIR="$(npm root -g)/@openrig/cli/daemon/specs/rigs" docker compose up -d
```

Both folders must exist; Docker refuses to start rather than creating them. Use
`RIG_EDITOR_PORT` to change the port. The page is only published on 127.0.0.1.

Any YAML file in those folders with a `pods` list is shown as a definition. The **YAML** tab shows
a rig's spec, with Copy and Download.

## Development

```sh
npm install
npm test
```

- `public/`: the page itself (HTML, CSS and browser scripts), served as-is.
- `server/`: the Node server that serves `public/` and reads the daemon and spec folders.
- `tests/`: `node --test` suites for both.

`node server/server.js` runs the server locally. Set `OPENRIG_DAEMON_URL` (for example
`http://127.0.0.1:7433`) and `RIG_FOLDERS` to a JSON list such as
`[{"id":"library","label":"Spec library","path":"/abs/path"}]`.
