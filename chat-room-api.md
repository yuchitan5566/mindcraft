# Chat room API

## Library

Use `socket.io-client` version 4. The server speaks socket.io, not plain WebSocket.

```bash
npm install socket.io-client@4
```

```js
import { io } from 'socket.io-client'

const socket = io('https://<ngrok-url>', { transports: ['websocket'] })
```

- `<ngrok-url>`: the HTTPS address ngrok prints for the mindcraft server.
- `transports: ['websocket']` is required: ngrok's free plan answers plain browser HTTP requests with a warning page, but not WebSocket connections.
- The frontend's origin (e.g. `https://chat.example.com`) must be listed in `frontend_origins` in the mindcraft server's `settings.js`, or the connection is refused.

## Message format

Sending and receiving use the same event, `room-message`, and the same four fields:

| Field | Type | Meaning |
|---|---|---|
| `from` | string | the sender's display name |
| `message` | string | the message text, at most 500 characters |
| `type` | `'chat'` or `'instruction'` | `chat`: a normal chat message. `instruction`: also queued for the bot |
| `token` | number, 0 or more | tokens spent on an instruction; the bot handles the highest token first |

## Send a message

```js
socket.emit('room-message', { from: 'Amy', message: 'build a house', type: 'instruction', token: 30 }, (res) => {
  if (!res.success) console.error(res.error)
})
```

- `token` is required for `instruction` and ignored for `chat`.
- `res` is `{ success: true }`, or `{ success: false, error }` when the message is refused:

| `error` | When |
|---|---|
| `The type must be 'chat' or 'instruction'.` | `type` is anything else |
| `The token must be a number of 0 or more.` | an instruction's `token` is missing, not a number, or negative |
| `The name '<from>' is not allowed.` | `from` is empty, `system`, or the bot's name (e.g. `andy`) |
| `The message is empty.` | `message` is empty |
| `The message is longer than 500 characters.` | `message` is over 500 characters |

## Get messages

```js
socket.on('room-message', ({ from, message, type, token }) => {
  if (type === 'instruction') console.log(`[instruction, ${token} tokens] ${from}: ${message}`)
  else console.log(`${from}: ${message}`)
})
```

- Every accepted message, `chat` and `instruction` alike, is sent to every client, including the sender. Show messages from this event only, or the sender sees their own message twice.
- Compared with what was sent: `from` and `message` have surrounding spaces removed, and `token` is always `0` for `chat`.
- Style each message by `type`, and show `token` for instructions.
- The bot's replies are not sent to the chat room.

## Queue status

```js
const res = await fetch('https://<ngrok-url>/queue', { headers: { 'ngrok-skip-browser-warning': '1' } })
const queue = await res.json()
// [{ from: 'Bob', message: 'dig a hole', token: 5 }, { from: 'Amy', message: 'build a house', token: 30 }]
```

- Every instruction still waiting for the bot, lowest token first (equal tokens: earliest first).
- The instruction the bot is working on has already left the queue.
- The `ngrok-skip-browser-warning` header is required on ngrok's free plan.
