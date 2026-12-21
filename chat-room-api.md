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

- `type`: `'chat'` (just chat) or `'instruction'` (sent to the bot)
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

## Queue: `GET /queue`

Instructions waiting for the bot, lowest token first.

```js
const queue = await (await fetch('https://<ngrok-url>/queue', {
  headers: { 'ngrok-skip-browser-warning': '1' },
})).json()
// [{ from: 'Bob', message: 'dig a hole', token: 5 }, { from: 'Amy', message: 'jump', token: 30 }]
```

Fetch again to refresh.
