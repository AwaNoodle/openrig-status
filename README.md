# Rig Editor

A browser editor for OpenRig rig specs. View the rigs in your OpenRig folders, and create
or edit your own rigs in the browser.

## Run in Docker

```sh
mkdir -p ~/.openrig/specs   # first time only, if it does not exist yet
docker compose up -d --build
```

Then open http://127.0.0.1:8080 (or http://localhost:8080; other host names are refused). Stop it with `docker compose down`.

Two folders are mounted **read-only** and listed in the sidebar:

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

Any YAML file in those folders with a `pods` list is shown as a rig. Reload the page to
pick up changes to the files. Folder rigs are view-only: use **Make an editable copy** to
edit one in the browser, then **YAML → Download** to save it as a spec file.

## Rigs in the browser

Rigs you create or copy are saved in the browser's local storage, seeded with OpenRig's
example rigs. Opening `index.html` directly (without Docker) works too, without the
folder sections.

## Development

```sh
npm install
npm test
```

`node server/server.js` runs the server locally; set `RIG_FOLDERS` to a JSON list such as
`[{"id":"library","label":"Spec library","path":"/abs/path"}]`.
