import settings from './settings.js';
import * as world from './library/world.js';
import { EFFECTS, EFFECT_TOKEN } from '../utils/game_effects.js';

const BAR = 'charlie:task';
const COMMAND_GAP_MS = 100;
const MAX_TITLE = 30;

const plain = (text) => String(text).replace(/[§\n\r]/g, ' ').trim();
const short = (text) => text.length > MAX_TITLE ? text.slice(0, MAX_TITLE - 1) + '…' : text;

// What the live stream viewers see in the game: the starting items, and the chat room user whose instruction
// the bot is working on. Uses slash commands when the world allows them, else falls back to normal chat.
export class StreamShow {
    constructor(agent) {
        this.agent = agent;
        this.allowed = false; // may the bot use slash commands? known shortly after login
        this.viewer = null; // name of the chat room user whose instruction is being done
        this.last_command = Promise.resolve();
    }

    // Call right after the bot is created, before it logs in.
    init() {
        const bot = this.agent.bot;
        if (!bot._client) return; // simulated world
        // the server only lists the commands that the player may use
        bot._client.on('declare_commands', (packet) => {
            this.allowed = packet.nodes.some(node => node.extraNodeData?.name === 'give');
        });
        // mineflayer adds bot.chat shortly after the bot is created
        if (bot.chat) this.guardChat();
        else bot.once('inject_allowed', () => this.guardChat());
    }

    // Only this class may use slash commands. Without this, text from the AI model, and so from the
    // chat room, could run commands such as /op or /kill.
    guardChat() {
        const bot = this.agent.bot;
        this.send_raw = bot.chat.bind(bot);
        if (settings.task) return;
        bot.chat = (message) => {
            if (String(message).trimStart().startsWith('/')) {
                console.warn('Blocked slash command:', message);
                return;
            }
            this.send_raw(message);
        };
    }

    // one after the other with a gap, so that the server does not see spam
    command(text) {
        if (!this.allowed || !this.send_raw) return Promise.resolve();
        this.last_command = this.last_command.then(() => {
            try {
                this.send_raw('/' + text);
            } catch (err) {
                console.warn('Slash command failed:', err.message);
            }
            return new Promise(resolve => setTimeout(resolve, COMMAND_GAP_MS));
        });
        return this.last_command;
    }

    // Call when the bot has spawned.
    async start() {
        for (let i = 0; i < 20 && !this.allowed && this.send_raw; i++)
            await new Promise(resolve => setTimeout(resolve, 100));
        if (!this.allowed) {
            console.warn('The bot may not use slash commands: no starting items and no titles. Open the world to LAN with "Allow Commands: ON".');
            return;
        }
        await this.command('gamerule sendCommandFeedback false'); // hides the commands from the chat in the stream
        await this.command(`bossbar add ${BAR} ""`);
        await this.command(`bossbar set ${BAR} color yellow`);
        await this.command(`bossbar set ${BAR} value 100`);
        await this.command(`bossbar set ${BAR} visible false`);
        await this.giveStartingItems();
        // items are lost on death, so give them again after the respawn
        this.agent.bot.on('spawn', () => setTimeout(() => this.giveStartingItems(), 1500));
    }

    // Only gives what is missing.
    async giveStartingItems() {
        const have = world.getInventoryCounts(this.agent.bot);
        for (const [name, count] of Object.entries(settings.starting_items || {})) {
            const missing = count - (have[name] || 0);
            if (missing > 0) await this.command(`give @s minecraft:${name} ${missing}`);
        }
        await new Promise(resolve => setTimeout(resolve, 500)); // let the inventory update
    }

    // A chat room user's instruction starts.
    startInstruction(from, message) {
        this.viewer = plain(from);
        const text = short(plain(message));
        this.command(`title @a times 5 70 15`);
        this.command(`title @a subtitle ${JSON.stringify({ text, color: 'white' })}`);
        this.command(`title @a title ${JSON.stringify({ text: this.viewer, color: 'gold', bold: true })}`);
        this.command(`bossbar set ${BAR} name ${JSON.stringify({ text: `★ 正在執行 ${this.viewer} 的指令：${text}`, color: 'gold', bold: true })}`);
        this.command(`bossbar set ${BAR} players @a`);
        this.command(`bossbar set ${BAR} visible true`);
    }

    // A chat room user bought an effect. It changes the world around the bot at once; the bot keeps working on its
    // instruction. Returns why it cannot be used, or null.
    startEffect(from, name) {
        const bot = this.agent.bot;
        const effect = Object.hasOwn(EFFECTS, name) ? EFFECTS[name] : null;
        if (!effect) return '沒有這個選項';
        if (!this.allowed) return '遊戲沒有開放指令權限，現在不能使用';
        if (!bot.entity || !(bot.health > 0)) return `${this.agent.name} 正在重生，請稍後再試`;
        const problem = effect.check?.(bot);
        if (problem) return problem;

        const viewer = short(plain(from));
        const is_bad = effect.kind === 'destroy';
        this.command(`title @a times 5 50 10`);
        this.command(`title @a subtitle ${JSON.stringify({ text: `${viewer} 花了 ${EFFECT_TOKEN} token`, color: 'white' })}`);
        this.command(`title @a title ${JSON.stringify({ text: effect.label, color: is_bad ? 'red' : 'green', bold: true })}`);
        this.command(`execute as @a at @s run playsound ${is_bad ? 'entity.wither.spawn' : 'entity.player.levelup'} master @s ~ ~ ~ 0.5`);
        // absolute positions: the bot may walk on while the commands are sent
        for (const command of effect.commands(bot, bot.entity.position.floored(), viewer)) this.command(command);
        // the AI model reads this with the result of its next action
        if (bot.modes) bot.modes.behavior_log += `A viewer used a game effect: ${effect.note}. Keep working on your instruction.\n`;
        return null;
    }

    endInstruction() {
        this.viewer = null;
        this.command(`bossbar set ${BAR} visible false`);
    }

    // Shows a reply about the current instruction. Returns false if there is none, then use the normal chat.
    reply(message) {
        if (!this.viewer) return false;
        const text = plain(message);
        if (this.allowed) {
            this.command(`tellraw @a ${JSON.stringify([
                { text: `★ 回覆 ${this.viewer} `, color: 'gold', bold: true },
                { text, color: 'yellow', bold: false },
            ])}`);
        }
        else {
            this.agent.bot.chat(`★ 回覆 ${this.viewer} ★ ${text}`);
        }
        return true;
    }
}
