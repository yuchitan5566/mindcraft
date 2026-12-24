# Chat room API

## Connect

```bash
npm install socket.io-client@4
```

```js
import { io } from 'socket.io-client'

const socket = io('https://<ngrok-url>', { transports: ['websocket'] })
```

Your site's origin must be in `frontend_origins` in the server's `settings.js`.

## Message

Send and receive use the same event and format:

```js
{ from: 'Amy', message: 'build a house', type: 'instruction', token: 30 }
```

- `type`: `'chat'` (just chat), `'instruction'` (sent to the bot) or `'effect'` (see below)
- `token`: tokens spent; the bot handles the highest first. Always `0` for chat.
- `message`: at most 500 characters, no `!` followed by a word (e.g. `!restart`, a bot command)

## Send

```js
socket.emit('room-message', msg, (res) => {
  if (!res.success) alert(res.error)
})
```

## Receive

```js
socket.on('room-message', ({ from, message, type, token }) => {
  // show it; style by type, show token for instructions
})
```

Everyone gets every message, including the sender. Show messages only from here.

## Game effects

An effect changes the game around the bot at once. It does not go into the queue and does not change the bot's instruction.

```js
socket.emit('room-message', { from: 'Amy', type: 'effect', effect: 'tnt', token: 100 }, callback)
// everyone receives: { from: 'Amy', message: '放 TNT', type: 'effect', effect: 'tnt', token: 100 }
```

- `token` must be `100`. The server sets `message`.
- Spend the tokens only after `{ success: true }`: an effect can fail (the bot is not in the game, no house to tear down, ...). Then nobody receives a message.
- Destroy: `tnt`, `flatten`, `demolish`, `slime`, `rain`, `cobweb`, `monsters`
- Resource: `heal`, `food`, `grass`, `drops`, `moss`

## Queue: `GET /queue`

The instruction the bot is working on (`current`) and the instructions waiting for it (`waiting`, lowest token first).

```js
const { current, waiting } = await (await fetch('https://<ngrok-url>/queue', {
  headers: { 'ngrok-skip-browser-warning': '1' },
})).json()
// current: { from: 'Amy', message: 'jump', token: 30 }
//   from 'system' (token 0) = the bot's default instruction; null = the bot is doing nothing
// waiting: [{ from: 'Bob', message: 'dig a hole', token: 5 }]
```

No need to fetch again: every change arrives as a socket event with the same content.

```js
socket.on('queue-update', ({ current, waiting }) => {})
```

Instructions carry an `id` (a number), the same in `room-message`, `current` and `waiting`. The default instruction has none.
