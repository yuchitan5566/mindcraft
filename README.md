# Mindcraft chat room

A hackathon demo. People join a web chat room under their own names and send messages to an AI agent that lives in a Minecraft world; the agent responds by acting in the game.

This repository is the backend: a fork of [mindcraft](https://github.com/mindcraft-bots/mindcraft) (original documentation in [README.upstream.md](README.upstream.md)). The real chat room frontend is a separate project built by a teammate; `../mindcraft-chat` is only a local test frontend.

## How the pieces fit

```
Chat room frontend (teammate's)      Built-in web UI (admin)
            │                                 │
            └──────────── socket.io ──────────┤
                                              ▼
                              Control server (MindServer)
                                              │
                                              ▼
                              AI agent ── Gemini
                                              │
                         Simulated world  or  Minecraft server
```

## Decisions

**One AI agent runs at a time.** Chat room messages therefore never name an agent; the control server delivers them to the running one.

**The chat room carries only people's messages.** Agent replies are not sent to chat room clients; only the admin web UI shows them.

**Local development uses a simulated world.** No Minecraft game or server is installed on development machines, and running third-party server code locally was ruled out. The simulation replaces only the agent's Minecraft connection and keeps changing like the game, so the AI sees a believable, moving world; actions in the world fail.

**Everything stays on localhost.** The control server has no login, so anyone who can reach it controls the agent. Only the built-in web UI and the origins listed in settings may connect from a browser.

**Gemini is the AI model.** The team's API key is for Gemini.

**Node 22, mineflayer 4.33.0, committed lockfile.** The original project warns that Node 24 and newer may break its native dependencies and builds its Docker image on Node 22; its bundled patch for mineflayer applies only to 4.33.0. The lockfile keeps every install on the same versions.

**Vision features, research scripts and the Python wrapper are removed.** The vision packages needed a native build that failed on current macOS, and the demo does not use them. The research scripts were unused and included an upload to Amazon S3.

## Current status

- **Repository**: all work is on the local `develop` branch, which still tracks the original project's `develop`; nothing has been pushed. Where to publish is not decided yet; a public GitHub fork is the preferred option (no business secrets, and "Sync fork" keeps upstream updates easy).
- **Verified by running**: the agent starts in the simulated world and answers through Gemini.
- **Not yet verified**: chat room ↔ control server end to end (`room-message` send, broadcast to two clients, refusals), refusal of other browser origins, and reconnection after a control server restart.
- **Test chat room** (`../mindcraft-chat`): not under git; restyled like Twitch chat (left-aligned `Name: message`, one color per name), not yet linted or viewed after that change.
- **Expected install warning**: patch-package reports a version mismatch for `minecraft-data`; the patch still applies. It cannot be pinned to the patch's version because mineflayer 4.33.0 needs a newer `minecraft-data`.
- **Known risk left as is**: with `speak` on and the `system` voice, the agent's text is passed to a shell command. Keep `speak` off.

## Chat room API (for frontend developers)

The chat room talks to the control server over [socket.io](https://socket.io/docs/v4/client-api/), not plain WebSocket, so the frontend needs the `socket.io-client` package, version 4.

### Connect

```js
import { io } from 'socket.io-client'

const socket = io('http://localhost:8080')
```

- The address is the control server's port (`mindserver_port` in `settings.js`, default `8080`).
- The control server accepts browser connections only from the built-in web UI and the origins in `frontend_origins` in `settings.js` (default `http://localhost:5173`). Add your dev server's origin there, e.g. `http://localhost:3000`, or the connection is refused and socket.io-client reports `connect_error`.
- socket.io-client reconnects automatically after the control server restarts; use its `connect` and `disconnect` events to show connection status.

### Event: `room-message`

The only event a chat room needs. It works in both directions and never names an AI agent; the control server delivers each message to the one running agent.

**Send** (frontend → control server):

```js
socket.emit('room-message', { from: 'Amy', message: 'hi' }, (res) => {
  if (!res.success) showError(res.error)
})
```

| Field | Type | Meaning |
|---|---|---|
| `from` | string | the sender's display name |
| `message` | string | the message text |

Both are trimmed of surrounding spaces. The third argument is a callback the control server calls once with the result:

| Result | When |
|---|---|
| `{ success: true }` | delivered to the agent and broadcast to everyone |
| `{ success: false, error: "The name '<from>' is not allowed." }` | `from` is empty, `system`, or exactly an agent's name (e.g. `andy`) |
| `{ success: false, error: 'The message is empty.' }` | `message` is empty |
| `{ success: false, error: 'The AI agent is not running.' }` | no agent is in the game yet |
| `{ success: false, error: 'More than one AI agent is running.' }` | several agents are in the game |

**Receive** (control server → every connected client):

```js
socket.on('room-message', ({ from, message }) => {
  addToMessageList(from, message)
})
```

Every accepted message is broadcast to all connected clients, **including the sender**. Display messages from this event rather than adding your own message locally, or the sender sees it twice.

### What the frontend will not get

- **Agent replies.** They are never sent to chat room clients.
- **History.** A client sees only messages sent while it is connected; there is no "load earlier messages".
- **Identity checks.** Names are not unique or verified; two people can use the same name.

The control server also sends other events, such as `agents-status`, to every client; a chat room can ignore them. Don't emit any event other than `room-message`: the rest are admin controls for the built-in web UI.

## License

MIT, same as the original project (see [LICENSE](LICENSE)).
