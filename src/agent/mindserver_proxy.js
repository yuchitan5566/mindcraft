import { io } from 'socket.io-client';
import convoManager from './conversation.js';
import { setSettings } from './settings.js';
import { getFullState } from './library/full_state.js';

// agent's individual connection to the mindserver
// always connect to localhost

class MindServerProxy {
    constructor() {
        if (MindServerProxy.instance) {
            return MindServerProxy.instance;
        }
        
        this.socket = null;
        this.connected = false;
        this.agents = [];
        MindServerProxy.instance = this;
    }

    async connect(name, port) {
        if (this.connected) return;
        
        this.name = name;
        this.socket = io(`http://localhost:${port}`);

        await new Promise((resolve, reject) => {
            this.socket.on('connect', resolve);
            this.socket.on('connect_error', (err) => {
                console.error('Connection failed:', err);
                reject(err);
            });
        });

        this.connected = true;
        console.log(name, 'connected to MindServer');

        this.socket.on('disconnect', () => {
            console.log('Disconnected from MindServer');
            this.connected = false;
            if (this.agent) {
                this.agent.cleanKill('Disconnected from MindServer. Killing agent process.');
            }
        });

        this.socket.on('chat-message', (agentName, json) => {
            convoManager.receiveFromBot(agentName, json);
        });

        this.socket.on('agents-status', (agents) => {
            this.agents = agents;
            convoManager.updateAgents(agents);
            if (this.agent?.task) {
                console.log(this.agent.name, 'updating available agents');
                this.agent.task.updateAvailableAgents(agents);
            }
        });

        this.socket.on('restart-agent', (agentName) => {
            console.log(`Restarting agent: ${agentName}`);
            this.agent.cleanKill();
        });
		
        // done() tells the control server's instruction queue that this message is fully handled
        this.socket.on('send-message', async (data, done) => {
            const is_viewer = data.from !== 'system'; // 'system' = the default instruction
            await this.agent.escape; // the bot is trapped: let it get out first
            this.agent.instruction_running = true;
            try {
                if (is_viewer) this.agent.show?.startInstruction(data.from, data.message);
                await this.agent.respondFunc(data.from, data.message);
                // getting trapped interrupts the instruction: go on with it afterwards
                while (this.agent.escape) {
                    const { resume } = await this.agent.escape;
                    if (!resume || this.agent.shut_up) break;
                    await this.agent.continueAfterEscape();
                }
            } catch (error) {
                console.error('Error: ', JSON.stringify(error, Object.getOwnPropertyNames(error)));
            }
            this.agent.instruction_running = false;
            if (is_viewer) this.agent.show?.endInstruction();
            if (typeof done === 'function') done();
        });

        // a chat room user bought an effect: change the world, but do not disturb the bot's instruction
        this.socket.on('game-effect', ({ from, effect }, callback) => {
            let error;
            try {
                error = this.agent.show ? this.agent.show.startEffect(from, effect) : 'AI 實況主還沒進入遊戲';
            } catch (err) {
                console.error('Game effect failed:', err);
                error = '遊戲效果執行失敗';
            }
            callback(error ? { success: false, error } : { success: true });
        });

        // the control server stops the default instruction when a chat room instruction arrives;
        // shut_up ends the bot's reply loop (reset by the next message), actions.stop() ends the running action
        this.socket.on('stop-instruction', async () => {
            console.log('Stopping the default instruction: a chat room instruction arrived');
            this.agent.shut_up = true;
            if (!this.agent.escape) await this.agent.actions.stop();
        });

        this.socket.on('get-full-state', (callback) => {
            try {
                const state = getFullState(this.agent);
                callback(state);
            } catch (error) {
                console.error('Error getting full state:', error);
                callback(null);
            }
        });

        // Request settings and wait for response
        await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                reject(new Error('Settings request timed out after 5 seconds'));
            }, 5000);

            this.socket.emit('get-settings', name, (response) => {
                clearTimeout(timeout);
                if (response.error) {
                    return reject(new Error(response.error));
                }
                setSettings(response.settings);
                this.socket.emit('connect-agent-process', name);
                resolve();
            });
        });
    }

    setAgent(agent) {
        this.agent = agent;
    }

    getAgents() {
        return this.agents;
    }

    getNumOtherAgents() {
        return this.agents.length - 1;
    }

    login() {
        this.socket.emit('login-agent', this.agent.name);
    }

    shutdown() {
        this.socket.emit('shutdown');
    }

    getSocket() {
        return this.socket;
    }
}

// Create and export a singleton instance
export const serverProxy = new MindServerProxy();

// for chatting with other bots
export function sendBotChatToServer(agentName, json) {
    serverProxy.getSocket().emit('chat-message', agentName, json);
}

// for sending general output to server for display
export function sendOutputToServer(agentName, message) {
    serverProxy.getSocket().emit('bot-output', agentName, message);
}
