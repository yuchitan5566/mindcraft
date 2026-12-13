import { EventEmitter } from 'events';
import minecraftData from 'minecraft-data';
import { Vec3 } from 'vec3';

// A simulated world standing in for a minecraft server, so a bot can run without one.
// It starts from a random state and keeps changing like the real game (clock, walking,
// weather, hunger, items). Values stay out of the ranges that make modes start in-world
// actions (low health, mobs, dropped items, nearby players), because the simulation
// cannot carry those actions out.

const DEFAULT_VERSION = '1.21.6';
const UPDATE_MS = 5000;
const UPDATES_PER_MINUTE = 60000 / UPDATE_MS;
const TICKS_PER_UPDATE = 20 * UPDATE_MS / 1000; // the game clock runs 20 ticks per second

const BIOMES = ['plains', 'forest', 'desert', 'taiga', 'savanna', 'snowy_plains'];
const GROUND = { desert: 'sand', snowy_plains: 'snow_block' }; // others: grass_block
// no torches: the torch_placing mode would try to place them
const ITEMS = ['oak_log', 'cobblestone', 'bread', 'apple', 'iron_ingot', 'stick'];
const FOODS = ['bread', 'apple'];

const MIN_LEVEL = 8; // health and hunger floor; self_preservation acts below 5
const MAX_LEVEL = 20;
const BIOME_CHANGE_DISTANCE = 200;
const INVENTORY_SLOTS = 46; // mineflayer player inventory layout: 5-8 armor, 9-44 storage
const STORAGE_START = 9;
const STORAGE_END = 45;

const randInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
const chance = (p) => Math.random() < p;
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const clamp = (v) => Math.max(MIN_LEVEL, Math.min(MAX_LEVEL, v));

function unavailable() {
    return Promise.reject(new Error('This action is not available in the simulated world.'));
}

export function createMockBot(username, version) {
    if (!version || version === 'auto') version = DEFAULT_VERSION;
    const mcdata = minecraftData(version);
    const bot = new EventEmitter();
    const counts = {}; // item name -> total count

    bot.username = username;
    bot.version = version;
    bot.registry = mcdata;
    bot.game = { gameMode: 'survival', dimension: 'overworld', difficulty: 'normal' };
    bot.entity = {
        username, type: 'player', name: 'player', height: 1.62, onGround: true,
        position: new Vec3(randInt(-1000, 1000) + 0.5, 64, randInt(-1000, 1000) + 0.5),
        velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0,
    };
    bot.entities = {};
    bot.players = { [username]: { username, entity: bot.entity } };
    bot.health = MAX_LEVEL;
    bot.food = MAX_LEVEL;
    bot.foodSaturation = 5;
    bot.time = { timeOfDay: randInt(0, 23999), day: 0, age: 0, isDay: true };
    bot.rainState = 0;
    bot.thunderState = 0;
    bot.isRaining = false;
    bot.heldItem = null;
    bot.targetDigBlock = null;

    let biome = pick(BIOMES);
    const biomeId = (name) => (mcdata.biomesByName[name] ?? mcdata.biomesByName.plains).id;
    bot.world = { getBiome: () => biomeId(biome) };

    bot.blockAt = (pos) => {
        const name = pos.y < 64 ? (GROUND[biome] ?? 'grass_block') : 'air';
        return { name, type: mcdata.blocksByName[name]?.id, position: pos.floored() };
    };
    bot.findBlocks = () => [];
    bot.findBlock = () => null;
    bot.nearestEntity = () => null;
    bot.recipesFor = () => [];
    bot.recipesAll = () => [];

    bot.inventory = {
        slots: new Array(INVENTORY_SLOTS).fill(null),
        items() { return this.slots.slice(STORAGE_START, STORAGE_END).filter(Boolean); },
        emptySlotCount() { return this.slots.slice(STORAGE_START, STORAGE_END).filter(s => !s).length; },
        findInventoryItem(item) { return this.items().find(i => i.name === item || i.type === item) ?? null; },
        count(item) { return this.items().filter(i => i.name === item || i.type === item).reduce((n, i) => n + i.count, 0); },
    };
    const rebuildSlots = () => {
        const slots = new Array(INVENTORY_SLOTS).fill(null);
        let slot = STORAGE_START;
        for (const [name, total] of Object.entries(counts)) {
            const info = mcdata.itemsByName[name];
            for (let left = total; left > 0 && slot < STORAGE_END; left -= 64, slot++) {
                slots[slot] = { name, type: info?.id, count: Math.min(64, left), stackSize: 64, slot, displayName: info?.displayName ?? name };
            }
        }
        bot.inventory.slots = slots;
    };
    const addItem = (name, n) => { counts[name] = (counts[name] ?? 0) + n; rebuildSlots(); };
    const removeItem = (name) => {
        counts[name] -= 1;
        if (counts[name] <= 0) delete counts[name];
        rebuildSlots();
    };
    for (const name of [...ITEMS].sort(() => Math.random() - 0.5).slice(0, randInt(2, 5))) {
        addItem(name, randInt(1, 64));
    }

    // Controls and plugins: movement and looking are accepted silently, real actions fail.
    bot.chat = () => {};
    bot.whisper = () => {};
    bot.look = async (yaw, pitch) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch; };
    bot.lookAt = async () => {};
    bot.setControlState = () => {};
    bot.clearControlStates = () => {};
    bot.stopDigging = () => {};
    bot.dig = unavailable;
    bot.placeBlock = unavailable;
    bot.equip = unavailable;
    bot.consume = unavailable;
    bot.attack = () => {};
    bot.waitForTicks = (ticks) => new Promise(resolve => setTimeout(resolve, ticks * 50));
    bot.quit = () => {};
    bot.end = () => {};
    bot.loadPlugin = () => {};
    bot.pathfinder = {
        goal: null,
        isMoving: () => false,
        setMovements: () => {},
        setGoal: () => {},
        stop: () => {},
        goto: unavailable,
    };
    bot.pvp = { target: null, attack: () => {}, stop: () => {} };
    bot.collectBlock = { cancelTask: () => {}, collect: unavailable };
    bot.autoEat = { options: {}, enable: () => {}, disable: () => {}, enableAuto: () => {}, disableAuto: () => {} };

    // Simulation state
    let heading = Math.random() * Math.PI * 2;
    let walkedSinceBiomeChange = 0;
    let rainLeft = 0; // updates until the current rain stops
    let tick = 0;
    let nextItemChange = randInt(1, 3) * UPDATES_PER_MINUTE;

    const setWeather = (rain, thunder) => {
        bot.isRaining = rain;
        bot.rainState = rain ? 1 : 0;
        bot.thunderState = thunder ? 1 : 0;
        bot.emit('rain');
        bot.emit('weatherUpdate');
    };

    const update = () => {
        tick++;
        const prevHealth = bot.health;
        const prevFood = bot.food;

        // clock
        bot.time.age += TICKS_PER_UPDATE;
        bot.time.timeOfDay += TICKS_PER_UPDATE;
        if (bot.time.timeOfDay >= 24000) {
            bot.time.timeOfDay -= 24000;
            bot.time.day++;
        }
        bot.time.isDay = bot.time.timeOfDay < 13000;
        bot.emit('time');

        // walking: half the time standing still, keeping a direction for a while
        if (chance(0.5)) {
            if (chance(0.25)) heading += (Math.random() - 0.5) * Math.PI;
            const distance = Math.random() * 20;
            bot.entity.position = bot.entity.position.offset(Math.cos(heading) * distance, 0, Math.sin(heading) * distance);
            bot.entity.yaw = heading;
            walkedSinceBiomeChange += distance;
            if (walkedSinceBiomeChange >= BIOME_CHANGE_DISTANCE) {
                biome = pick(BIOMES.filter(b => b !== biome));
                walkedSinceBiomeChange = 0;
            }
            bot.emit('move');
        }

        // weather: a 10% chance each minute of 3-10 minutes of rain, sometimes with thunder
        if (rainLeft > 0) {
            rainLeft--;
            if (rainLeft === 0) setWeather(false, false);
        }
        else if (tick % UPDATES_PER_MINUTE === 0 && chance(0.1)) {
            rainLeft = randInt(3, 10) * UPDATES_PER_MINUTE;
            setWeather(true, chance(0.3));
        }

        // hunger drops every 2 minutes; at the floor, eat if there is food
        if (tick % (2 * UPDATES_PER_MINUTE) === 0) bot.food = clamp(bot.food - 1);
        if (bot.food <= MIN_LEVEL) {
            const food = FOODS.find(f => counts[f] > 0);
            if (food) {
                removeItem(food);
                bot.food = clamp(bot.food + 6);
            }
        }

        // health: occasional small hits, recovery while well fed
        if (chance(0.02)) bot.health = clamp(bot.health - randInt(1, 3));
        if (tick % UPDATES_PER_MINUTE === 0 && bot.food > 17) bot.health = clamp(bot.health + 1);

        // items: every 1-3 minutes pick something up or use something up
        if (--nextItemChange <= 0) {
            const owned = Object.keys(counts);
            if (owned.length === 0 || chance(0.5)) addItem(pick(ITEMS), randInt(1, 4));
            else removeItem(pick(owned));
            nextItemChange = randInt(1, 3) * UPDATES_PER_MINUTE;
        }

        if (bot.health !== prevHealth || bot.food !== prevFood) bot.emit('health');
    };

    // listeners are attached after this function returns, so connect on the next turn
    setTimeout(() => {
        bot.emit('login');
        bot.emit('spawn');
        setInterval(update, UPDATE_MS);
    }, 0);

    return bot;
}
