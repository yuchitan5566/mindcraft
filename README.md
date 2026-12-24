# Mindcraft chat room

A hackathon demo. People join a web chat room under their own names and send messages to an AI agent that lives in a Minecraft world; the agent responds by acting in the game.

This repository is the backend: a fork of [mindcraft](https://github.com/mindcraft-bots/mindcraft) (original documentation in [README.upstream.md](README.upstream.md)). The real chat room frontend is a separate project built by a teammate; `../mindcraft-chat` is only a local test frontend.

## How the pieces fit

```
              Chat room frontend (teammate's)
                                              │
                                          socket.io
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

**The chat room carries only people's messages.** Agent replies are not sent to chat room clients; they show only in the terminal running the control server.

**Web pages are disabled.** The control server answers every web request except `GET /queue`, including the original admin web UI, with 404; besides that, only socket.io connections (chat room and bot processes) work. Agents are started and stopped by restarting the control server.

**The bot handles chat room instructions one at a time, highest token first.** Instructions wait in a queue in the control server's memory (lost on restart). The control server sends the next one only after the bot has finished the previous one; an empty queue is checked again every 5 seconds. The original behavior of dropping an answer in progress when a newer message arrives, and answering all of them together, is removed. While the bot works on an instruction, the game shows the chat room user and the instruction (title, boss bar) and highlights its replies, if the world allows commands (`src/agent/stream_show.js`). Messages typed in the Minecraft game itself bypass the queue.

**An empty queue runs the default instruction.** `default_instruction` in `settings.js` (empty = none) is sent to the bot like any other instruction whenever the queue is empty, and again every time the bot finishes it while the queue stays empty (with the same 5-second check). A chat room instruction arriving meanwhile stops it at once.

**Local development uses a simulated world.** No Minecraft game or server is installed on development machines, and running third-party server code locally was ruled out. The simulation replaces only the agent's Minecraft connection and keeps changing like the game, so the AI sees a believable, moving world; actions in the world fail. The same flag (`npm run start:mock`) also replaces the AI model: no Gemini call is made, and every reply is "Hello <name>" for the sender of the latest chat message.

**Only the chat room is public, through ngrok.** The Minecraft server and the control server run on one computer and listen on localhost only; ngrok gives browsers an HTTPS address for the control server. The control server has no login, so connections that come through ngrok (they carry `X-Forwarded-For`) may only send `room-message`; every other event is dropped. Only the origins listed in settings may connect from a browser.

**Gemini is the AI model.** The team's API key is for Gemini.

**Node 22, mineflayer 4.33.0, committed lockfile.** The original project warns that Node 24 and newer may break its native dependencies and builds its Docker image on Node 22; its bundled patch for mineflayer applies only to 4.33.0. The lockfile keeps every install on the same versions.

**Vision features, research scripts and the Python wrapper are removed.** The vision packages needed a native build that failed on current macOS, and the demo does not use them. The research scripts were unused and included an upload to Amazon S3.

## Current status

- **Repository**: `develop` is pushed to the public fork github.com/yuchitan5566/mindcraft (`origin`); the original project is `upstream`. Keep business secrets and company details (keys, IPs) out of committed files.
- **Verified by running** (`npm run start:mock`, simulated chat room users): `room-message` broadcast to four clients, all refusals, the instruction queue order (highest token first, ties by arrival) and one-at-a-time handling, the mock AI model, and 404 for web pages.
- **Not yet verified**: anything through ngrok (chat-only connections, `policy.yml`, the browser warning page), refusal of other browser origins, and reconnection after a control server restart.
- **Test chat room** (`../mindcraft-chat`): not under git; still sends messages without `type`, so the control server refuses them until it is updated.
- **Expected install warning**: patch-package reports a version mismatch for `minecraft-data`; the patch still applies. It cannot be pinned to the patch's version because mineflayer 4.33.0 needs a newer `minecraft-data`.
- **Voice**: `speak` is on and the bot speaks the translated chat text with the macOS voice set in `andy.json` (`speak_model`: Meijia, rate 150). On macOS the text reaches `say` through stdin, never through a shell. On Windows and Linux the `system` voice still builds a shell command from the text, so keep `speak` off there.
- **To do: ngrok IP restriction** (only company IPs may reach the control server)
  1. Confirm the free ngrok plan includes the `restrict-ips` traffic policy action; the free plan limits page does not say.
  2. Done: the company IPs are in `policy.yml`, which is git-ignored so they never reach this public repository; copy it to the computer running ngrok.
  3. Confirm every chat room user is on the office network or on a VPN that sends traffic out through that IP.
  4. Done: `policy.yml` (git-ignored, so company IPs stay out of a public fork) allows only the company IPv4 addresses. ngrok also accepts IPv6, so a user who reaches it over IPv6 gets 403.
  5. Run `ngrok http 8080 --traffic-policy-file policy.yml` from this directory (flag confirmed in ngrok's CLI docs).
  6. Check: the chat page connects from the office network and is refused (403) from a phone on mobile data.

## Chat room API (for frontend developers)

The chat room talks to the control server over [socket.io](https://socket.io/docs/v4/client-api/), not plain WebSocket, so the frontend needs the `socket.io-client` package, version 4.

### Connect

```js
import { io } from 'socket.io-client'

const socket = io('http://localhost:8080')
```

- The address is the control server's port (`mindserver_port` in `settings.js`, default `8080`).
- The control server accepts browser connections only from the origins in `frontend_origins` in `settings.js` (default `http://localhost:5173`). Add your dev server's origin there, e.g. `http://localhost:3000`, or the connection is refused and socket.io-client reports `connect_error`.
- socket.io-client reconnects automatically after the control server restarts; use its `connect` and `disconnect` events to show connection status.

### Event: `room-message`

The only event a chat room needs. It works in both directions and never names an AI agent. A `chat` message is only shown to people; an `instruction` also goes into the queue for the one running agent.

**Send** (frontend → control server):

```js
socket.emit('room-message', { from: 'Amy', message: 'build a house', type: 'instruction', token: 30 }, (res) => {
  if (!res.success) showError(res.error)
})
```

| Field | Type | Meaning |
|---|---|---|
| `from` | string | the sender's display name |
| `message` | string | the message text |
| `type` | `'chat'` or `'instruction'` | `chat`: a normal chat message, never sent to the bot. `instruction`: queued for the bot |
| `token` | number, 0 or more | tokens spent on an instruction; the highest is handled first. Ignored for `chat` (broadcast as `0`) |

`from` and `message` are trimmed of surrounding spaces. The third argument is a callback the control server calls once with the result:

| Result | When |
|---|---|
| `{ success: true }` | broadcast to everyone (and, for an instruction, queued) |
| `{ success: false, error: "The type must be 'chat' or 'instruction'." }` | `type` is anything else |
| `{ success: false, error: 'The token must be a number of 0 or more.' }` | an instruction's `token` is missing, not a number, or negative |
| `{ success: false, error: "The name '<from>' is not allowed." }` | `from` is empty, `system`, or exactly an agent's name (e.g. `andy`) |
| `{ success: false, error: 'The message is empty.' }` | `message` is empty |
| `{ success: false, error: 'The message is longer than 500 characters.' }` | `message` is over 500 characters |
| `{ success: false, error: "Commands like '!restart' are not allowed." }` | `message` contains `!` followed by a word, which the bot would run as a command |

Instructions are accepted even when no agent is running; they wait in the queue until one is.

**Receive** (control server → every connected client):

```js
socket.on('room-message', ({ from, message, type, token }) => {
  addToMessageList({ from, message, type, token })
})
```

| Field | Type | Meaning |
|---|---|---|
| `from` | string | the sender's display name |
| `message` | string | the message text |
| `type` | `'chat'` or `'instruction'` | style the message by it |
| `token` | number | tokens the sender spent on the instruction; always `0` for `chat` |

Every accepted message, `chat` and `instruction` alike, is broadcast to all connected clients, **including the sender**. Display messages from this event rather than adding your own message locally, or the sender sees it twice.

### REST: `GET /queue`

Returns the instruction the bot is working on and every instruction still waiting for it.

```js
const res = await fetch('https://<ngrok-url>/queue', { headers: { 'ngrok-skip-browser-warning': '1' } })
const { current, waiting } = await res.json()
// current: { from: 'Amy', message: 'build a house', token: 30 }
// waiting: [{ from: 'Bob', message: 'dig a hole', token: 5 }, { from: 'Cat', message: 'jump', token: 8 }]
```

| Field | Meaning |
|---|---|
| `current` | the instruction the bot is working on, `{ from, message, token }`. `from` is `'system'` (token `0`) while it works on the default instruction; `null` when it is doing nothing |
| `waiting` | instructions still in the queue, lowest token first (equal tokens: earliest first) |

The `ngrok-skip-browser-warning` header is needed on ngrok's free plan, which otherwise answers a browser's request with a warning page. Only browser origins in `frontend_origins` may read the response.

### What the frontend will not get

- **Agent replies.** They are never sent to chat room clients.
- **History.** A client sees only messages sent while it is connected; there is no "load earlier messages".
- **Identity checks.** Names are not unique or verified; two people can use the same name.

The control server also sends other events, such as `agents-status`, to every client; a chat room can ignore them. Don't emit any event other than `room-message`: the rest are admin controls from the original mindcraft.

## License

MIT, same as the original project (see [LICENSE](LICENSE)).
