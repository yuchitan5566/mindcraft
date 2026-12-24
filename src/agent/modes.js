import * as skills from './library/skills.js';
import * as world from './library/world.js';
import * as mc from '../utils/mcdata.js';
import settings from './settings.js'
import convoManager from './conversation.js';

async function say(agent, message) {
    agent.bot.modes.behavior_log += message + '\n';
    if (agent.shut_up || !settings.narrate_behavior) return;
    agent.openChat(message);
}

// a mode is a function that is called every tick to respond immediately to the world
// it has the following fields:
// on: whether 'update' is called every tick
// active: whether an action has been triggered by the mode and hasn't yet finished
// paused: whether the mode is paused by another action that overrides the behavior (eg followplayer implements its own self defense)
// update: the function that is called every tick (if on is true)
// when a mode is active, it will trigger an action to be performed but won't wait for it to return output

// the order of this list matters! first modes will be prioritized
// while update functions are async, they should *not* be awaited longer than ~100ms as it will block the update loop
// to perform longer actions, use the execute function which won't block the update loop
const modes_list = [
    {
        name: 'self_preservation',
        description: 'Respond to drowning, burning, and damage at low health. Interrupts all actions.',
        interrupts: ['all'],
        on: true,
        active: false,
        fall_blocks: ['sand', 'gravel', 'concrete_powder'], // includes matching substrings like 'sandstone' and 'red_sand'
        update: async function (agent) {
            const bot = agent.bot;
            let block = bot.blockAt(bot.entity.position);
            let blockAbove = bot.blockAt(bot.entity.position.offset(0, 1, 0));
            if (!block) block = {name: 'air'}; // hacky fix when blocks are not loaded
            if (!blockAbove) blockAbove = {name: 'air'};
            if (blockAbove.name === 'water') {
                // does not call execute so does not interrupt other actions
                if (!bot.pathfinder.goal) {
                    bot.setControlState('jump', true);
                }
            }
            else if (this.fall_blocks.some(name => blockAbove.name.includes(name))) {
                execute(this, agent, async () => {
                    await skills.moveAway(bot, 2);
                });
            }
            else if (block.name === 'lava' || block.name === 'fire' ||
                blockAbove.name === 'lava' || blockAbove.name === 'fire') {
                say(agent, '我著火了！');
                // if you have a water bucket, use it
                let waterBucket = bot.inventory.findInventoryItem('water_bucket');
                if (waterBucket) {
                    execute(this, agent, async () => {
                        let success = await skills.placeBlock(bot, 'water_bucket', block.position.x, block.position.y, block.position.z);
                        if (success) say(agent, '放了點水，啊～舒服多了！');
                    });
                }
                else {
                    execute(this, agent, async () => {
                        let waterBucket = bot.inventory.findInventoryItem('water_bucket');
                        if (waterBucket) {
                            let success = await skills.placeBlock(bot, 'water_bucket', block.position.x, block.position.y, block.position.z);
                            if (success) say(agent, '放了點水，啊～舒服多了！');
                            return;
                        }
                        let nearestWater = world.getNearestBlock(bot, 'water', 20);
                        if (nearestWater) {
                            const pos = nearestWater.position;
                            let success = await skills.goToPosition(bot, pos.x, pos.y, pos.z, 0.2);
                            if (success) say(agent, '找到水了，啊～舒服多了！');
                            return;
                        }
                        await skills.moveAway(bot, 5);
                    });
                }
            }
            else if (Date.now() - bot.lastDamageTime < 3000 && (bot.health < 5 || bot.lastDamageTaken >= bot.health)) {
                say(agent, '我快不行了！');
                execute(this, agent, async () => {
                    await skills.moveAway(bot, 20);
                });
            }
            else if (agent.isIdle()) {
                bot.clearControlStates(); // clear jump if not in danger or doing anything else
            }
        }
    },
    {
        name: 'unstuck',
        description: 'Attempt to get unstuck when in the same place for a while. Interrupts some actions.',
        interrupts: ['all'],
        on: true,
        active: false,
        prev_location: null,
        distance: 2,
        stuck_time: 0,
        last_time: Date.now(),
        max_stuck_time: 20,
        prev_dig_block: null,
        update: async function (agent) {
            if (agent.isIdle()) { 
                this.prev_location = null;
                this.stuck_time = 0;
                return; // don't get stuck when idle
            }
            const bot = agent.bot;
            const cur_dig_block = bot.targetDigBlock;
            if (cur_dig_block && !this.prev_dig_block) {
                this.prev_dig_block = cur_dig_block;
            }
            if (this.prev_location && this.prev_location.distanceTo(bot.entity.position) < this.distance && cur_dig_block == this.prev_dig_block) {
                this.stuck_time += (Date.now() - this.last_time) / 1000;
            }
            else {
                this.prev_location = bot.entity.position.clone();
                this.stuck_time = 0;
                this.prev_dig_block = null;
            }
            const max_stuck_time = cur_dig_block?.name === 'obsidian' ? this.max_stuck_time * 2 : this.max_stuck_time;
            if (this.stuck_time > max_stuck_time) {
                this.stuck_time = 0;
                getFree(this, agent, '我卡住了！');
            }
            this.last_time = Date.now();
        },
        unpause: function () {
            this.prev_location = null;
            this.stuck_time = 0;
            this.prev_dig_block = null;
        }
    },
    {
        name: 'going_in_circles',
        description: 'Get out when the same things happen in the same small area without any result, for example in a pit or in water.',
        interrupts: ['all'],
        on: true,
        active: false,
        window: 30, // seconds
        samples: [], // where the bot was, and whether it tried to get somewhere
        water_since: null, // idle in water
        seen: new Set(), // inventories and dug blocks: something new is progress
        dug: [],
        listening_to: new WeakSet(),
        update: async function (agent) {
            const bot = agent.bot;
            const now = Date.now();
            if (!this.listening_to.has(bot)) {
                this.listening_to.add(bot);
                bot.on('diggingCompleted', block => { if (block?.position) this.dug.push('dug ' + block.position); });
            }
            // floating bobs up and down, so also look right below
            const in_water = !!bot.entity.isInWater || !bot.entity.onGround && bot.blockAt(bot.entity.position.offset(0, -0.6, 0))?.name === 'water';

            // idle in water: the next instruction could not start well from there
            if (!agent.isIdle() || !in_water) this.water_since = null;
            else this.water_since ??= now;
            if (this.water_since !== null && now - this.water_since > 10000) {
                this.water_since = null;
                this.samples = [];
                getFree(this, agent, '先游上岸！', true);
                return;
            }

            // torches do not count: they are placed all the time, also in a pit
            const inventory = Object.entries(world.getInventoryCounts(bot)).filter(([name]) => name !== 'torch').sort().join();
            let progress = false;
            for (const thing of [inventory, ...this.dug.splice(0)]) {
                if (this.seen.has(thing)) continue;
                if (this.seen.size > 5000) this.seen.clear();
                this.seen.add(thing);
                progress = true;
            }
            const fighting = bot.pvp?.target || now - bot.lastDamageTime < 3000 && !in_water;
            if (progress || fighting || agent.actions.currentActionLabel === 'action:followPlayer') {
                this.samples = [];
                return;
            }

            const { x, y, z } = bot.entity.position;
            // jumping around in a pit or cave also counts, even without a path; in the open it may be a dance
            const last = this.samples.at(-1);
            const moved = last && Math.abs(x - last.x) + Math.abs(y - last.y) + Math.abs(z - last.z) > 0.2;
            const trying = !agent.isIdle() && (in_water || !!bot.pathfinder.goal || !!bot.targetDigBlock
                || moved && (world.isInPit(bot) || world.isUnderground(bot)));
            this.samples.push({ time: now, x, y, z, trying });
            if (now - this.samples[0].time < this.window * 1000) return;
            while (now - this.samples[0].time > this.window * 1000 + 1000) this.samples.shift();
            const size = (axis) => Math.max(...this.samples.map(s => s[axis])) - Math.min(...this.samples.map(s => s[axis]));
            const small_area = size('x') < 10 && size('z') < 10 && size('y') < 8;
            const often_trying = this.samples.filter(s => s.trying).length > this.samples.length * 0.4;
            // not while the AI model is thinking: its next command would interrupt the escape
            if (small_area && often_trying && !agent.isIdle()) {
                this.samples = [];
                getFree(this, agent, '咦，我一直在原地打轉，換個方法！');
            }
        }
    },
    {
        name: 'cowardice',
        description: 'Run away from enemies. Interrupts all actions.',
        interrupts: ['all'],
        on: true,
        active: false,
        update: async function (agent) {
            const enemy = world.getNearestEntityWhere(agent.bot, entity => mc.isHostile(entity), 16);
            if (enemy && await world.isClearPath(agent.bot, enemy)) {
                say(agent, `啊！是 ${enemy.name.replace("_", " ")}！`);
                execute(this, agent, async () => {
                    await skills.avoidEnemies(agent.bot, 24);
                });
            }
        }
    },
    {
        name: 'self_defense',
        description: 'Attack nearby enemies. Interrupts all actions.',
        interrupts: ['all'],
        on: true,
        active: false,
        update: async function (agent) {
            const enemy = world.getNearestEntityWhere(agent.bot, entity => mc.isHostile(entity), 8);
            if (enemy && await world.isClearPath(agent.bot, enemy)) {
                say(agent, `正在對付 ${enemy.name}！`);
                execute(this, agent, async () => {
                    await skills.defendSelf(agent.bot, 8);
                });
            }
        }
    },
    {
        name: 'hunting',
        description: 'Hunt nearby animals when idle.',
        interrupts: ['action:followPlayer'],
        on: true,
        active: false,
        update: async function (agent) {
            const huntable = world.getNearestEntityWhere(agent.bot, entity => mc.isHuntable(entity), 8);
            if (huntable && await world.isClearPath(agent.bot, huntable)) {
                execute(this, agent, async () => {
                    say(agent, `正在獵捕 ${huntable.name}！`);
                    await skills.attackEntity(agent.bot, huntable);
                });
            }
        }
    },
    {
        name: 'item_collecting',
        description: 'Collect nearby items when idle.',
        interrupts: ['action:followPlayer'],
        on: true,
        active: false,

        wait: 2, // number of seconds to wait after noticing an item to pick it up
        prev_item: null,
        noticed_at: -1,
        update: async function (agent) {
            let item = world.getNearestEntityWhere(agent.bot, entity => entity.name === 'item', 8);
            let empty_inv_slots = agent.bot.inventory.emptySlotCount();
            if (item && item !== this.prev_item && await world.isClearPath(agent.bot, item) && empty_inv_slots > 1) {
                if (this.noticed_at === -1) {
                    this.noticed_at = Date.now();
                }
                if (Date.now() - this.noticed_at > this.wait * 1000) {
                    say(agent, `撿東西囉！`);
                    this.prev_item = item;
                    execute(this, agent, async () => {
                        await skills.pickupNearbyItems(agent.bot);
                    });
                    this.noticed_at = -1;
                }
            }
            else {
                this.noticed_at = -1;
            }
        }
    },
    {
        name: 'torch_placing',
        description: 'Place torches when there are no torches nearby: when idle, and underground also during other actions.',
        interrupts: ['all'],
        on: true,
        active: false,
        cooldown: 5,
        last_place: Date.now(),
        last_craft: 0,
        update: function (agent) {
            if (!agent.isIdle() && agent.actions.currentActionLabel !== 'action:followPlayer') {
                // light caves and tunnels for the viewers, without interrupting the current action
                if (Date.now() - this.last_place < 1500 || !world.shouldPlaceTorch(agent.bot) || !world.isUnderground(agent.bot)) return;
                this.last_place = Date.now();
                skills.placeTorchWhileBusy(agent.bot);
                return;
            }
            if (agent.isIdle() && Date.now() - this.last_craft > 10000 && (world.getInventoryCounts(agent.bot)['torch'] || 0) < 8 && skills.canCraftTorches(agent.bot)) {
                this.last_craft = Date.now();
                execute(this, agent, async () => {
                    await skills.makeTorches(agent.bot, 8);
                });
                return;
            }
            if (world.shouldPlaceTorch(agent.bot)) {
                if (Date.now() - this.last_place < this.cooldown * 1000) return;
                execute(this, agent, async () => {
                    const pos = agent.bot.entity.position;
                    await skills.placeBlock(agent.bot, 'torch', pos.x, pos.y, pos.z, 'bottom', true);
                });
                this.last_place = Date.now();
            }
        }
    },
    {
        name: 'elbow_room',
        description: 'Move away from nearby players when idle.',
        interrupts: ['action:followPlayer'],
        on: true,
        active: false,
        distance: 0.5,
        update: async function (agent) {
            const player = world.getNearestEntityWhere(agent.bot, entity => entity.type === 'player', this.distance);
            if (player) {
                execute(this, agent, async () => {
                    // wait a random amount of time to avoid identical movements with other bots
                    const wait_time = Math.random() * 1000;
                    await new Promise(resolve => setTimeout(resolve, wait_time));
                    if (player.position.distanceTo(agent.bot.entity.position) < this.distance) {
                        await skills.moveAwayFromEntity(agent.bot, player, this.distance);
                    }
                });
            }
        }
    },
    {
        name: 'idle_staring',
        description: 'Animation to look around at entities when idle.',
        interrupts: [],
        on: true,
        active: false,

        staring: false,
        last_entity: null,
        next_change: 0,
        update: function (agent) {
            const entity = agent.bot.nearestEntity();
            let entity_in_view = entity && entity.position.distanceTo(agent.bot.entity.position) < 10 && entity.name !== 'enderman';
            if (entity_in_view && entity !== this.last_entity) {
                this.staring = true;
                this.last_entity = entity;
                this.next_change = Date.now() + Math.random() * 1000 + 4000;
            }
            if (entity_in_view && this.staring) {
                let isbaby = entity.type !== 'player' && entity.metadata[16];
                let height = isbaby ? entity.height/2 : entity.height;
                agent.bot.lookAt(entity.position.offset(0, height, 0));
            }
            if (!entity_in_view)
                this.last_entity = null;
            if (Date.now() > this.next_change) {
                // look in random direction
                this.staring = Math.random() < 0.3;
                if (!this.staring) {
                    const yaw = Math.random() * Math.PI * 2;
                    const pitch = (Math.random() * Math.PI/2) - Math.PI/4;
                    agent.bot.look(yaw, pitch, false);
                }
                this.next_change = Date.now() + Math.random() * 10000 + 2000;
            }
        }
    },
    {
        name: 'cheat',
        description: 'Use cheats to instantly place blocks and teleport.',
        interrupts: [],
        on: false,
        active: false,
        update: function (agent) { /* do nothing */ }
    }
];

// The bot is trapped. The first time: get to open ground, then go on with the instruction.
// Again near the same place within 5 minutes, or no way out: give up the instruction, so that the next one can start.
// Never restart here: leaving the game breaks the spectator view of the live stream.
const RETRY_MS = 5 * 60 * 1000;
const RETRY_DISTANCE = 32;
let last_escape = null; // { time, position }
async function getFree(mode, agent, message, was_idle=false) {
    const bot = agent.bot;
    if (agent.self_prompter.isActive())
        agent.self_prompter.stopLoop();
    const position = bot.entity.position.clone();
    let give_up = !was_idle && last_escape !== null && Date.now() - last_escape.time < RETRY_MS
        && last_escape.position.distanceTo(position) < RETRY_DISTANCE;
    if (!was_idle) last_escape = { time: Date.now(), position };
    say(agent, message);
    mode.active = true;
    let done;
    // the instruction queue waits for this, so that no instruction interrupts the escape
    agent.escape = new Promise(resolve => { done = resolve; });
    let free = false;
    try {
        await agent.actions.runAction(`mode:${mode.name}`, async () => {
            const needs_way_out = () => bot.entity.isInWater || world.isUnderground(bot) || world.isInPit(bot);
            if (needs_way_out()) free = await skills.returnToOpenGround(bot, 90);
            else free = await skills.escapeStuck(bot, 45);
            // a long climb that is not finished yet is good enough
            free ||= !bot.entity.isInWater && bot.entity.position.distanceTo(position) > 10;
        }, { timeout: -1 });
    } catch (err) {
        console.error('Escape failed:', err);
    }
    mode.active = false;
    agent.escape = null;
    if (!was_idle) {
        if (!free) give_up = true;
        if (give_up) last_escape = null;
        say(agent, give_up ? '這個任務先跳過，換下一個！' : '我脫困了，繼續！');
    }
    const resume = !was_idle && !give_up && !agent.shut_up;
    done({ resume });
    if (give_up) agent.shut_up = true; // ends the reply loop; the next instruction resets it
    else if (resume && !agent.instruction_running) agent.continueAfterEscape();
}

async function execute(mode, agent, func, timeout=-1) {
    if (agent.self_prompter.isActive())
        agent.self_prompter.stopLoop();
    let interrupted_action = agent.actions.currentActionLabel;
    mode.active = true;
    let code_return = await agent.actions.runAction(`mode:${mode.name}`, async () => {
        await func();
    }, { timeout });
    mode.active = false;
    console.log(`Mode ${mode.name} finished executing, code_return: ${code_return.message}`);

    let should_reprompt = 
        interrupted_action && // it interrupted a previous action
        !agent.actions.resume_func && // there is no resume function
        !agent.self_prompter.isActive() && // self prompting is not on
        !code_return.interrupted; // this mode action was not interrupted by something else

    if (should_reprompt) {
        // auto prompt to respond to the interruption
        let role = convoManager.inConversation() ? agent.last_sender : 'system';
        let logs = agent.bot.modes.flushBehaviorLog();
        agent.handleMessage(role, `(AUTO MESSAGE)Your previous action '${interrupted_action}' was interrupted by ${mode.name}.
        Your behavior log: ${logs}\nRespond accordingly.`);
    }
}

let _agent = null;
const modes_map = {};
for (let mode of modes_list) {
    modes_map[mode.name] = mode;
}

class ModeController {
    /*
    SECURITY WARNING:
    ModesController must be reference isolated. Do not store references to external objects like `agent`.
    This object is accessible by LLM generated code, so any stored references are also accessible.
    This can be used to expose sensitive information by malicious prompters.
    */
    constructor() {
        this.behavior_log = '';
    }

    exists(mode_name) {
        return modes_map[mode_name] != null;
    }

    setOn(mode_name, on) {
        modes_map[mode_name].on = on;
    }

    isOn(mode_name) {
        return modes_map[mode_name].on;
    }

    pause(mode_name) {
        modes_map[mode_name].paused = true;
    }

    unpause(mode_name) {
        const mode = modes_map[mode_name];
        //if  unpause func is defined and mode is currently paused
        if (mode.unpause && mode.paused) {
            mode.unpause();
        }
        mode.paused = false;
    }

    unPauseAll() {
        for (let mode of modes_list) {
            if (mode.paused) console.log(`Unpausing mode ${mode.name}`);
            this.unpause(mode.name);
        }
    }

    getMiniDocs() { // no descriptions
        let res = 'Agent Modes:';
        for (let mode of modes_list) {
            let on = mode.on ? 'ON' : 'OFF';
            res += `\n- ${mode.name}(${on})`;
        }
        return res;
    }

    getDocs() {
        let res = 'Agent Modes:';
        for (let mode of modes_list) {
            let on = mode.on ? 'ON' : 'OFF';
            res += `\n- ${mode.name}(${on}): ${mode.description}`;
        }
        return res;
    }

    async update() {
        if (_agent.isIdle()) {
            this.unPauseAll();
        }
        for (let mode of modes_list) {
            let interruptible = mode.interrupts.some(i => i === 'all') || mode.interrupts.some(i => i === _agent.actions.currentActionLabel);
            if (mode.on && !mode.paused && !mode.active && (_agent.isIdle() || interruptible)) {
                await mode.update(_agent);
            }
            if (mode.active) break;
        }
    }

    flushBehaviorLog() {
        const log = this.behavior_log;
        this.behavior_log = '';
        return log;
    }

    getJson() {
        let res = {};
        for (let mode of modes_list) {
            res[mode.name] = mode.on;
        }
        return res;
    }

    loadJson(json) {
        for (let mode of modes_list) {
            if (json[mode.name] != undefined) {
                mode.on = json[mode.name];
            }
        }
    }
}

export function initModes(agent) {
    _agent = agent;
    // the mode controller is added to the bot object so it is accessible from anywhere the bot is used
    agent.bot.modes = new ModeController();
    if (agent.task) {
        agent.bot.restrict_to_inventory = agent.task.restrict_to_inventory;
    }
    let modes_json = agent.prompter.getInitModes();
    if (modes_json) {
        agent.bot.modes.loadJson(modes_json);
    }
}
