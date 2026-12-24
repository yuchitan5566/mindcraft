import { Server } from 'socket.io';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import * as mindcraft from './mindcraft.js';
import { readFileSync } from 'fs';
import { EFFECTS, EFFECT_TOKEN } from '../utils/game_effects.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Mindserver is:
// - central hub for communication between all agent processes
// - api to control from other languages and remote users 
// - host for webapp

let io;
let server;
const agent_connections = {};
const agent_listeners = [];
// chat room instructions waiting for the bot: { id, from, message, token }, in arrival order
const instruction_queue = [];
let next_instruction_id = 1;
// set while the bot works on the default instruction, so a new instruction can stop it
let stop_default = null;
// the instruction the bot is working on: { from, message, token }; from 'system' = the default instruction; null = none
let current_instruction = null;

// the instruction the bot is working on, and every queued one, lowest token first (equal tokens: earliest first)
function getQueueState() {
    return { current: current_instruction, waiting: [...instruction_queue].sort((a, b) => a.token - b.token) };
}

// Tells every chat room client at once, so that they need not ask for GET /queue again and again.
function setCurrentInstruction(instruction) {
    current_instruction = instruction;
    io?.emit('queue-update', getQueueState());
}

// Sends a message to the bot and waits until the bot calls back (done) or disconnects (e.g. it crashed),
// or until giveUp() returns true.
function sendAndWait(socket, data, giveUp) {
    return new Promise(resolve => {
        const end = () => {
            clearInterval(timer);
            socket.off('disconnect', end);
            resolve();
        };
        const timer = setInterval(() => { if (giveUp()) end(); }, 1000);
        socket.once('disconnect', end);
        socket.emit('send-message', data, end);
    });
}

// Tells the bot to run a game effect now, whatever it is working on. Resolves to { success, error }.
async function sendEffect(from, effect) {
    const running = Object.values(agent_connections).filter(conn => conn.in_game && conn.socket);
    if (running.length !== 1) return { success: false, error: 'AI 實況主還沒進入遊戲' };
    try {
        return await running[0].socket.timeout(5000).emitWithAck('game-effect', { from, effect });
    } catch {
        return { success: false, error: 'AI 實況主沒有回應，請稍後再試' };
    }
}

// Sends one instruction at a time: the highest token first (equal tokens: earliest first),
// and waits until the bot has finished it. Empty queue: send settings.default_instruction (if set),
// then check again in 5 s. No single running bot: check again in 5 s.
async function runInstructionQueue() {
    const MAX_INSTRUCTION_MS = 5 * 60 * 1000;
    const MAX_STOP_MS = 30 * 1000;
    while (true) {
        const running = Object.values(agent_connections).filter(conn => conn.in_game && conn.socket);
        if (running.length !== 1) {
            await new Promise(resolve => setTimeout(resolve, 5000));
            continue;
        }
        const { socket, settings } = running[0];
        if (instruction_queue.length === 0) {
            if (settings.default_instruction) {
                // no time limit: sending it again would interrupt the work and start over
                let stopped_at = null;
                stop_default = () => {
                    stopped_at ??= Date.now();
                    socket.emit('stop-instruction');
                };
                setCurrentInstruction({ from: 'system', message: settings.default_instruction, token: 0 });
                await sendAndWait(socket, { from: 'system', message: settings.default_instruction },
                    () => stopped_at !== null && Date.now() - stopped_at > MAX_STOP_MS);
                setCurrentInstruction(null);
                stop_default = null;
            }
            if (instruction_queue.length === 0) await new Promise(resolve => setTimeout(resolve, 5000));
            continue;
        }
        let best = 0;
        for (let i = 1; i < instruction_queue.length; i++) {
            if (instruction_queue[i].token > instruction_queue[best].token) best = i;
        }
        const [instruction] = instruction_queue.splice(best, 1);
        setCurrentInstruction(instruction);
        const { from, message } = instruction;
        // after 5 minutes move on, but only if somebody is waiting: the default instruction must not interrupt it
        const started_at = Date.now();
        await sendAndWait(socket, { from, message },
            () => instruction_queue.length > 0 && Date.now() - started_at > MAX_INSTRUCTION_MS);
        setCurrentInstruction(null);
    }
}

const settings_spec = JSON.parse(readFileSync(path.join(__dirname, 'public/settings_spec.json'), 'utf8'));

class AgentConnection {
    constructor(settings, viewer_port) {
        this.socket = null;
        this.settings = settings;
        this.in_game = false;
        this.full_state = null;
        this.viewer_port = viewer_port;
    }
    setSettings(settings) {
        this.settings = settings;
    }
}

export function registerAgent(settings, viewer_port) {
    let agentConnection = new AgentConnection(settings, viewer_port);
    agent_connections[settings.profile.name] = agentConnection;
}

export function logoutAgent(agentName) {
    if (agent_connections[agentName]) {
        agent_connections[agentName].in_game = false;
        agentsStatusUpdate();
    }
}

// Initialize the server
export function createMindServer(host_public = false, port = 8080, frontend_origins = []) {
    const app = express();
    // Queue status for the chat room frontend: browsers on frontend_origins may read it, and may send
    // ngrok-skip-browser-warning (ngrok's free plan answers browser GETs without it with a warning page).
    app.use('/queue', (req, res, next) => {
        if (frontend_origins.includes(req.headers.origin)) {
            res.set('Access-Control-Allow-Origin', req.headers.origin);
            res.set('Access-Control-Allow-Headers', 'ngrok-skip-browser-warning');
        }
        if (req.method === 'OPTIONS') res.sendStatus(204);
        else next();
    });
    app.get('/queue', (req, res) => {
        res.json(getQueueState());
    });
    // Every other web page (admin UI, texture proxy) is disabled; bot replies show in the terminal.
    // socket.io serves /socket.io/ itself before express, so the chat room and bot processes still connect.
    app.use((req, res) => res.sendStatus(404));
    server = http.createServer(app);
    const allowed_origins = [`http://localhost:${port}`, `http://127.0.0.1:${port}`, ...frontend_origins];
    io = new Server(server, {
        cors: { origin: frontend_origins },
        // CORS does not apply to WebSocket connections, so any website open in the browser could
        // otherwise connect. Browsers always send Origin; bot processes (Node clients) send none.
        allowRequest: (req, callback) => {
            const origin = req.headers.origin;
            callback(null, !origin || allowed_origins.includes(origin));
        },
    });

    // Serve static files
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    app.use(express.static(path.join(__dirname, 'public')));

    // Texture proxy: resolve item/block textures using minecraft-assets with version fallback
    app.get('/assets/item/:agent/:name.png', async (req, res) => {
        try {
            const agentName = req.params.agent;
            const rawName = req.params.name;
            const itemName = String(rawName).toLowerCase();
            const conn = agent_connections[agentName];
            const preferred = conn?.settings?.minecraft_version;
            const candidates = [];
            if (preferred && preferred !== 'auto') candidates.push(preferred);
            candidates.push('1.21.8');

            // Lazy import to avoid ESM/CJS conflicts
            const mod = await import('minecraft-assets');
            const mcAssetsFactory = mod.default || mod;

            for (const ver of candidates) {
                try {
                    const assets = mcAssetsFactory(ver);
                    // Prefer items path first, then blocks
                    const item = assets.items[itemName];
                    const block = assets.blocks[itemName];
                    const tex = assets.textureContent?.[itemName]?.texture
                        || (item ? assets.textureContent?.[itemName]?.texture : null)
                        || (block ? assets.textureContent?.[itemName]?.texture : null);
                    if (tex) {
                        // textureContent already provides a data URL in many versions
                        if (tex.startsWith('data:image')) {
                            const base64 = tex.split(',')[1];
                            const img = globalThis.Buffer.from(base64, 'base64');
                            res.setHeader('Content-Type', 'image/png');
                            return res.end(img);
                        }
                    }
                    // If textureContent missing, try static path resolution inside package
                    // Helps with some strange blocks like Leaf Litter
                    const guessPaths = [];
                    const base = assets.directory;
                    guessPaths.push(path.join(base, 'items', `${itemName}.png`));
                    guessPaths.push(path.join(base, 'blocks', `${itemName}.png`));
                    for (const p of guessPaths) {
                        try {
                            const fsMod = await import('fs');
                            const buf = fsMod.readFileSync(p);
                            res.setHeader('Content-Type', 'image/png');
                            return res.end(buf);
                        } catch { /* ignore */ }
                    }
                } catch { /* ignore */ }
            }
            // Not found, fallback svg
            res.setHeader('Content-Type', 'image/svg+xml');
            res.status(404).send('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="100%" height="100%" fill="#444"/><text x="50%" y="55%" font-size="12" fill="#bbb" text-anchor="middle">?</text></svg>');
        } catch (e) {
            res.setHeader('Content-Type', 'image/svg+xml');
            res.status(500).send('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="100%" height="100%" fill="#444"/><text x="50%" y="55%" font-size="12" fill="#bbb" text-anchor="middle">!</text></svg>');
        }
    });

    // Socket.io connection handling
    io.on('connection', (socket) => {
        let curAgentName = null;
        console.log('Client connected');

        // ngrok adds X-Forwarded-For; local clients (admin UI, bot processes) never send it.
        // Tunneled clients may only chat: every other event is dropped.
        if (socket.handshake.headers['x-forwarded-for']) {
            socket.use(([event], next) => {
                if (event === 'room-message') next();
            });
        }

        agentsStatusUpdate(socket);

        socket.on('create-agent', async (settings, callback) => {
            console.log('API create agent...');
            for (let key in settings_spec) {
                if (!(key in settings)) {
                    if (settings_spec[key].required) {
                        callback({ success: false, error: `Setting ${key} is required` });
                        return;
                    }
                    else {
                        settings[key] = settings_spec[key].default;
                    }
                }
            }
            for (let key in settings) {
                if (!(key in settings_spec)) {
                    delete settings[key];
                }
            }
            if (settings.profile?.name) {
                if (settings.profile.name in agent_connections) {
                    callback({ success: false, error: 'Agent already exists' });
                    return;
                }
                let returned = await mindcraft.createAgent(settings);
                callback({ success: returned.success, error: returned.error });
                let name = settings.profile.name;
                if (!returned.success && agent_connections[name]) {
                    mindcraft.destroyAgent(name);
                    delete agent_connections[name];
                }
                agentsStatusUpdate();
            }
            else {
                console.error('Agent name is required in profile');
                callback({ success: false, error: 'Agent name is required in profile' });
            }
        });

        socket.on('get-settings', (agentName, callback) => {
            if (agent_connections[agentName]) {
                callback({ settings: agent_connections[agentName].settings });
            } else {
                callback({ error: `Agent '${agentName}' not found.` });
            }
        });

        socket.on('connect-agent-process', (agentName) => {
            if (agent_connections[agentName]) {
                agent_connections[agentName].socket = socket;
                agentsStatusUpdate();
            }
        });

        socket.on('login-agent', (agentName) => {
            if (agent_connections[agentName]) {
                agent_connections[agentName].socket = socket;
                agent_connections[agentName].in_game = true;
                curAgentName = agentName;
                agentsStatusUpdate();
            }
            else {
                console.warn(`Unregistered agent ${agentName} tried to login`);
            }
        });

        socket.on('disconnect', () => {
            if (agent_connections[curAgentName]) {
                console.log(`Agent ${curAgentName} disconnected`);
                agent_connections[curAgentName].in_game = false;
                agent_connections[curAgentName].socket = null;
                agentsStatusUpdate();
            }
            if (agent_listeners.includes(socket)) {
                removeListener(socket);
            }
        });

        socket.on('chat-message', (agentName, json) => {
            if (!agent_connections[agentName]) {
                console.warn(`Agent ${agentName} tried to send a message but is not logged in`);
                return;
            }
            console.log(`${curAgentName} sending message to ${agentName}: ${json.message}`);
            agent_connections[agentName].socket.emit('chat-message', curAgentName, json);
        });

        socket.on('set-agent-settings', (agentName, settings) => {
            const agent = agent_connections[agentName];
            if (agent) {
                agent.setSettings(settings);
                agent.socket.emit('restart-agent');
            }
        });

        socket.on('restart-agent', (agentName) => {
            console.log(`Restarting agent: ${agentName}`);
            agent_connections[agentName].socket.emit('restart-agent');
        });

        socket.on('stop-agent', (agentName) => {
            mindcraft.stopAgent(agentName);
        });

        socket.on('start-agent', (agentName) => {
            mindcraft.startAgent(agentName);
        });

        socket.on('destroy-agent', (agentName) => {
            if (agent_connections[agentName]) {
                mindcraft.destroyAgent(agentName);
                delete agent_connections[agentName];
            }
            agentsStatusUpdate();
        });

        socket.on('stop-all-agents', () => {
            console.log('Killing all agents');
            for (let agentName in agent_connections) {
                mindcraft.stopAgent(agentName);
            }
        });

        socket.on('shutdown', () => {
            console.log('Shutting down');
            for (let agentName in agent_connections) {
                mindcraft.stopAgent(agentName);
            }
            // wait 2 seconds
            setTimeout(() => {
                console.log('Exiting MindServer');
                globalThis.process.exit(0);
            }, 2000);
            
        });

		socket.on('send-message', (agentName, data) => {
			if (!agent_connections[agentName]) {
				console.warn(`Agent ${agentName} not in game, cannot send message via MindServer.`);
                return;
			}
			try {
                agent_connections[agentName].socket.emit('send-message', data);
			} catch (error) {
				console.error('Error: ', error);
			}
		});

        // Chat room: every message is broadcast; instructions also go into the queue for the bot,
        // effects change the game at once
        socket.on('room-message', async (data, callback) => {
            const reply = typeof callback === 'function' ? callback : () => {};
            const from = typeof data?.from === 'string' ? data.from.trim() : '';
            const type = data?.type;
            const effect = type === 'effect' && Object.hasOwn(EFFECTS, data.effect) ? data.effect : null;
            const message = effect ? EFFECTS[effect].label : typeof data?.message === 'string' ? data.message.trim() : '';
            if (type !== 'chat' && type !== 'instruction' && !effect) {
                reply({ success: false, error: "The type must be 'chat', 'instruction' or 'effect' (with a known effect)." });
                return;
            }
            const token = type === 'chat' ? 0 : data?.token;
            if (typeof token !== 'number' || !Number.isFinite(token) || token < 0) {
                reply({ success: false, error: 'The token must be a number of 0 or more.' });
                return;
            }
            if (effect && token !== EFFECT_TOKEN) {
                reply({ success: false, error: `An effect costs ${EFFECT_TOKEN} tokens.` });
                return;
            }
            // the bot treats 'system' as its own internal prompt and bot names as other bots
            if (!from || from === 'system' || Object.hasOwn(agent_connections, from)) {
                reply({ success: false, error: `The name '${from}' is not allowed.` });
                return;
            }
            if (!message) {
                reply({ success: false, error: 'The message is empty.' });
                return;
            }
            if (message.length > 500) {
                reply({ success: false, error: 'The message is longer than 500 characters.' });
                return;
            }
            // the bot runs any "!word" in a user's message as a command (e.g. !restart), skipping the AI model
            const command = message.match(/!\w+/);
            if (command) {
                reply({ success: false, error: `Commands like '${command[0]}' are not allowed.` });
                return;
            }
            if (effect) {
                // shown in the chat room only if it worked, so that nobody pays for nothing
                const result = await sendEffect(from, effect);
                if (result?.success) io.emit('room-message', { from, message, type, token, effect });
                reply(result?.success ? { success: true } : { success: false, error: result?.error || 'The effect failed.' });
                return;
            }
            if (type === 'chat') {
                io.emit('room-message', { from, message, type, token });
            }
            else {
                const id = next_instruction_id++;
                io.emit('room-message', { id, from, message, type, token });
                instruction_queue.push({ id, from, message, token });
                io.emit('queue-update', getQueueState());
                if (stop_default) stop_default();
            }
            reply({ success: true });
        });

        // bot replies go only to listeners (the built-in web UI), not to chat room clients
        socket.on('bot-output', (agentName, message) => {
            for (const listener of agent_listeners) {
                listener.emit('bot-output', agentName, message);
            }
        });

        socket.on('listen-to-agents', () => {
            addListener(socket);
        });
    });

    if (host_public) {
        console.log('Public hosting not supported yet. Using localhost.');
    }
    const host = 'localhost';
    server.listen(port, host, () => {
        console.log(`MindServer running on port ${port} on host ${host}`);
    });
    runInstructionQueue();

    return server;
}

function agentsStatusUpdate(socket) {
    if (!socket) {
        socket = io;
    }
    let agents = [];
    for (let agentName in agent_connections) {
        const conn = agent_connections[agentName];
        agents.push({
            name: agentName, 
            in_game: conn.in_game,
            viewerPort: conn.viewer_port,
            socket_connected: !!conn.socket
        });
    };
    socket.emit('agents-status', agents);
}


let listenerInterval = null;
function addListener(listener_socket) {
    agent_listeners.push(listener_socket);
    if (agent_listeners.length === 1) {
        listenerInterval = setInterval(async () => {
            const states = {};
            for (let agentName in agent_connections) {
                let agent = agent_connections[agentName];
                if (agent.in_game) {
                    try {
                        const state = await new Promise((resolve) => {
                            agent.socket.emit('get-full-state', (s) => resolve(s));
                        });
                        states[agentName] = state;
                    } catch (e) {
                        states[agentName] = { error: String(e) };
                    }
                }
            }
            for (let listener of agent_listeners) {
                listener.emit('state-update', states);
            }
        }, 1000);
    }
}

function removeListener(listener_socket) {
    agent_listeners.splice(agent_listeners.indexOf(listener_socket), 1);
    if (agent_listeners.length === 0) {
        clearInterval(listenerInterval);
        listenerInterval = null;
    }
}

// Optional: export these if you need access to them from other files
export const getIO = () => io;
export const getServer = () => server;
export const numStateListeners = () => agent_listeners.length;