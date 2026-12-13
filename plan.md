# Plan: Local chat room on the mindcraft tool

## Goal

1. A simple React chat room frontend: each client picks a name, sends messages to a bot, and sees every client's messages and every bot reply.
2. Only three kinds of clients can connect to the control server (port 8080, `src/mindcraft/mindserver.js`):
   - the built-in web UI
   - the bot processes
   - the React chat room frontend

   Connections opened by any other website in the browser are rejected.
3. The unmodified bot `andy` answers with real LLM replies while Minecraft is mocked: no Minecraft server and no Minecraft game. The mock world keeps changing over time like the real game (clock runs, andy moves, weather and needs change), so each prompt shows the world as it is at that moment.

Scope: local development, everything reachable on localhost only; one chat room. Out of scope: message history (lost on page refresh), styling beyond basic layout, in-world actions under the mock (moving, collecting, crafting), the speech shell-injection issue (`speak` is off by default), and any login/auth.

## Background

- The control server listens on `localhost` and accepts every socket.io connection; any connected client can send every message (`create-agent`, `set-agent-settings`, `shutdown`, ...).
- WebSocket connections are not subject to CORS, so a page from any website open in the browser can connect to `ws://localhost:8080` while the mindcraft tool runs.
- The React frontend runs on its own dev server (Vite default `http://localhost:5173`), a different origin from the control server. The socket.io client starts with HTTP long-polling, which the browser blocks across origins unless the server sends CORS headers.
- Control server events a chat room can use:
  - `send-message` (client → bot, `{ from, message }`): the bot treats `from` like a Minecraft player name.
  - `bot-output` (bot → every client, `agentName, message`): every bot reply.
  - `agents-status` (control server → every client): the bot list with `in_game`.
- A client's `send-message` reaches only the bot; other clients never see it.
- Some sender names change how the bot treats a message: `system` becomes the bot's own internal prompt, the bot's own name is ignored, and another bot's name is treated as that bot.
- A bot only handles messages after its Minecraft connection reports `spawn`; without a Minecraft server, the bot process exits within seconds and is not restarted.
- `initBot()` in `src/utils/mcdata.js` is the only place a bot's Minecraft connection (the mineflayer bot object) is created.
- World data reaches the LLM through the prompt placeholders `$STATS` (position, gamemode, health, hunger, biome, weather, time of day, nearby players) and `$INVENTORY`.
- Andy's modes (automatic behaviors) start in-world actions on low health right after damage (`health < 5`), nearby mobs, and dropped items.

## Decisions

**Use socket.io on the control server and `socket.io-client@4` in the React frontend.** A chat room needs named events, broadcasting to all clients, and automatic reconnection after a server restart; socket.io provides all three, while plain WebSocket leaves them to custom code. A plain WebSocket client cannot connect to a socket.io server, and the client's major version must match the server's `socket.io` `^4.7.2`.

**Build the frontend with Vite + React in its own folder, `~/Projects/locals/mindcraft-chat`.** Vite is the build tool the React docs list for starting a React app without a framework, and its dev server port `5173` matches the `frontend_origins` default.

**Reuse `send-message`, `bot-output` and `agents-status` for the chat room.** The bot side already handles them, so the bots need no changes.

**Add one broadcast event, `user-message` (`agentName, { from, message }`), emitted by the control server for every accepted `send-message`.** Clients must see each other's messages, and the control server is the one place every client's message passes through.

**Reject a `send-message` whose `from` is empty, `system`, or a registered bot name, and report the reason through the socket.io acknowledgement callback.** Those names change how the bot treats the message, and checking in the control server covers every client, not only this frontend.

**Check the `Origin` header with socket.io's `allowRequest` option.** Browsers always attach `Origin` to WebSocket and polling handshakes and pages cannot change it, so it identifies which website opened the connection. CORS cannot do this job: it only governs whether a page may read HTTP responses and does not apply to WebSocket connections.

**Set socket.io's `cors.origin` to the frontend origins.** Without CORS headers the browser blocks the frontend's long-polling handshake, so the frontend cannot connect at all.

**Allow `http://localhost:8080` and `http://127.0.0.1:8080` (the control server's own port) plus a configurable list of frontend origins.** The built-in web UI is served by the control server under either host name. The frontend's port depends on its dev server.

**Configure frontend origins in `settings.js` as `frontend_origins`, default `["http://localhost:5173"]`.** `settings.js` is where the mindcraft tool keeps server-level options such as `mindserver_port`. The same list feeds both `allowRequest` and `cors.origin`, so the two checks cannot drift apart.

**Allow requests without an `Origin` header.** Bot processes connect through the Node.js socket.io client, which sends no `Origin`. Programs already running on the Mac are outside this check's threat model.

**Mock Minecraft inside `initBot()`, switched on by `"mock_minecraft": true` in `settings.js`.** `initBot()` is the single place the Minecraft connection is created, so replacing its return value mocks Minecraft and nothing else: the control server, andy's code, prompts, history, commands and the LLM call stay real, and no third-party server code runs.

**Simulate a world that changes continuously, starting from a random state.** The mock exists to stand in for the real game, so the AI should see what a real bot sees: a world that moves on between messages in small, believable steps, neither frozen nor jumping randomly. A timer inside the mock updates one shared world state; every read returns that current state.

**Keep values inside ranges that trigger no mode: health and hunger 8–20, no recent damage, no mobs, no dropped items, no nearby players.** Modes react to these by starting in-world actions, which the mock cannot perform.

**Use Mojang's official server in Docker (`itzg/minecraft-server`, bound to `127.0.0.1`) when real gameplay is needed.** The container cannot read files on the Mac, and the server program is Mojang's own.

## Tasks

### Control server

1. `settings.js`: add `"frontend_origins": ["http://localhost:5173"]`.
2. `main.js`: pass `settings.frontend_origins` to `Mindcraft.init`.
3. `src/mindcraft/mindcraft.js`: add a `frontend_origins = []` parameter to `init` and pass it to `createMindServer`.
4. `src/mindcraft/mindserver.js`, `createMindServer`: replace `new Server(server)` with `new Server(server, { cors: { origin: frontend_origins }, allowRequest })`, where `allowRequest` accepts a request when `req.headers.origin` is missing, is the control server's own origin, or is in `frontend_origins`.
5. `src/mindcraft/mindserver.js`, `send-message` handler: accept an optional acknowledgement callback; reject (`{ success: false, error }`) when `data.from` is empty, `system`, or a key of `agent_connections`; otherwise `io.emit('user-message', agentName, data)`, forward to the bot as today, and acknowledge `{ success: true }`.

### React chat room frontend

1. Create the project (in `~/Projects/locals`):
   ```
   npm create vite@latest mindcraft-chat -- --template react
   ```
2. Install the client (in `~/Projects/locals/mindcraft-chat`):
   ```
   npm install && npm install socket.io-client@4
   ```
3. Connect once with `io('http://localhost:8080')` and keep the socket for the app's lifetime.
4. Name screen: a name input and a Join button; the chat screen opens after Join.
5. Chat screen:
   - bot selector filled from `agents-status`, listing bots with `in_game: true`
   - message list showing `user-message` as `<from> → <bot>: <message>` and `bot-output` as `<bot>: <message>`
   - message input that emits `send-message(bot, { from: name, message })` and shows the acknowledgement's `error` when `success` is false
   - connection status (connected / disconnected), driven by socket.io's `connect` and `disconnect` events

### Mock Minecraft

1. `settings.js`: add `"mock_minecraft": false`; add it to `src/mindcraft/public/settings_spec.json` so bots created from the web UI can use the mock.
2. New `src/utils/mock_minecraft.js` exporting `createMockBot(username, version)` (version `auto` or unset → `1.21.6`): an event emitter that emits `spawn` once after creation and never emits `end`, `kicked` or `error`. It provides the fields `$STATS`, `$INVENTORY` and modes read (`entity.position`, `game.gameMode`, `health`, `food`, `rainState`, `thunderState`, `time.timeOfDay`, `inventory`, `players`, `entities`, `world.getBiome`, `blockAt` returning air), no-op `chat`, `whisper`, `lookAt`, `setControlState`, `clearControlStates`, and `loadPlugin` with no-op `pathfinder`, `pvp`, `collectBlock` and `autoEat`.
3. Simulated world, updated every 5 seconds while the mindcraft tool runs; every read returns the current state:
   - start: random time of day, random position (`x`, `z` in −1000..1000, `y` 64), random biome, 2–5 random item types from a fixed list (oak_log, cobblestone, bread, apple, iron_ingot, stick; no torch, because the torch-placing mode would try to place it) with 1–64 each, health and hunger 20, clear weather, gamemode survival
   - clock: advances at the game's speed, one full day-and-night cycle per 20 real minutes
   - movement: each update andy stands still (half the time) or walks up to 20 blocks, keeping its direction for a while before turning
   - biome: changes to another from plains, forest, desert, taiga, savanna, snowy_plains only after andy has walked 200 blocks since the last change
   - weather: each minute a 10% chance of rain starting; rain lasts 3–10 minutes, sometimes with thunder
   - hunger: drops 1 every 2 minutes; at 8, andy eats one food item (bread, apple) if it has one and hunger rises by 6, otherwise hunger stays at 8
   - health: occasionally drops 1–3, recovers 1 per minute while hunger is above 17, never below 8
   - items: every 1–3 minutes andy picks up 1–4 of a listed item or uses up 1 of an item it has
4. `src/utils/mcdata.js`, `initBot`: when `settings.mock_minecraft` is true, return `createMockBot(username, settings.minecraft_version)` instead of calling `createBot`.
5. `src/mindcraft/mindcraft.js`, `createAgent`: skip the Minecraft server lookup when `settings.mock_minecraft` is true.
6. Mindcraft tool `keys.json` (git-ignored): set `OPENAI_API_KEY`; `andy` uses `gpt-5.4-mini`.

## Verification

No automated tests cover the control server, the frontend or the mock; verify manually. Set `"mock_minecraft": true` in `settings.js`, then start:

1. the mindcraft tool: `npm start` in `~/Projects/locals/mindcraft`
2. the frontend: `npm run dev` in `~/Projects/locals/mindcraft-chat`

Checks:

1. The web UI at `http://localhost:8080` lists `andy` as in game.
2. `andy` answers a message sent from the web UI with an LLM-written reply (confirms bot processes still connect).
3. Asking `andy` "where are you, what time is it, and what do you have?" twice, a few minutes apart: the second answer shows a later time, a location near the first, and mostly the same items.
4. Asking `andy` to collect wood gets a reply after the command fails, and the bot process keeps running.
5. The chat room at `http://localhost:5173` connects (browser console shows no CORS error) and lists `andy` in the bot selector.
6. In two browser tabs, join as `Amy` and `Ben`. A message from `Amy` to `andy` appears in both tabs, and `andy`'s reply appears in both tabs.
7. Joining as `system` or `andy` and sending a message shows the rejection error, and `andy` does not reply.
8. After stopping and restarting the mindcraft tool, the chat room shows disconnected, then connected again without a page refresh.
9. Other origins are rejected; expect `403`:
    ```
    curl -s -o /dev/null -w '%{http_code}\n' -H 'Origin: https://evil.example' 'http://localhost:8080/socket.io/?EIO=4&transport=polling'
    ```
10. The frontend origin is accepted; expect `200`:
    ```
    curl -s -o /dev/null -w '%{http_code}\n' -H 'Origin: http://localhost:5173' 'http://localhost:8080/socket.io/?EIO=4&transport=polling'
    ```
