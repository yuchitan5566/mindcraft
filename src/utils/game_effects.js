// Things a chat room user can buy to change the game around the bot, without changing the bot's instruction.
// Keep this file free of imports: the control server (labels, price) and the bot process (commands) both use it.

export const EFFECT_TOKEN = 100;

const SEARCH_DISTANCE = 24;
const MIN_HOUSE_BLOCKS = 10;
const HOUSE_BLOCK = /planks|_stairs|_slab|_door|_fence|_wool|glass|bricks|^cobblestone/;
const HOUSE_FILTERS = ['#planks', '#logs', '#stairs', '#slabs', '#doors', '#trapdoors', '#fences', '#fence_gates', '#walls',
    '#wool', '#wool_carpets', '#beds', '#impermeable', 'glass_pane', 'cobblestone', '#stone_bricks', 'bricks'];
const GROUND_FILTERS = ['#dirt', '#sand', '#base_stone_overworld', 'gravel', 'snow_block'];

const range = (count) => [...Array(count).keys()];
const at = (pos) => `${pos.x} ${pos.y} ${pos.z}`;
const MIN_Y = -64, MAX_Y = 319; // a fill that reaches out of the world does nothing at all
const clampY = (y) => Math.min(Math.max(y, MIN_Y), MAX_Y);
const box = (pos, radius, low, high) =>
    `${pos.x - radius} ${clampY(pos.y + low)} ${pos.z - radius} ${pos.x + radius} ${clampY(pos.y + high)} ${pos.z + radius}`;
const is_free = (block) => !block || block.boundingBox === 'empty';

// free blocks above the head, at most max
function heightAbove(bot, pos, max) {
    let height = 1;
    while (height < max && is_free(bot.blockAt(pos.offset(0, height + 1, 0)))) height++;
    return height;
}

// random places to stand near the bot; the bot's own place if there is none
function findSpots(bot, pos, count, min, max) {
    return range(count).map(() => {
        for (let i = 0; i < 20; i++) {
            const angle = Math.random() * Math.PI * 2;
            const distance = min + Math.random() * (max - min);
            const x = Math.round(Math.cos(angle) * distance), z = Math.round(Math.sin(angle) * distance);
            for (let y = 4; y >= -4; y--) {
                const spot = pos.offset(x, y, z);
                if (is_free(bot.blockAt(spot)) && is_free(bot.blockAt(spot.offset(0, 1, 0))) && !is_free(bot.blockAt(spot.offset(0, -1, 0))))
                    return spot;
            }
        }
        return pos;
    });
}

function dropItems(bot, pos, items) {
    const height = heightAbove(bot, pos, 10);
    return findSpots(bot, pos, items.length, 0, 3).map((spot, i) =>
        `summon item ${spot.x} ${pos.y + height} ${spot.z} {Item:{id:"minecraft:${items[i][0]}",count:${items[i][1]}}}`);
}

function findHouse(bot) {
    const blocks = bot.findBlocks({ matching: block => HOUSE_BLOCK.test(block.name), maxDistance: SEARCH_DISTANCE, count: 200 });
    if (blocks.length < MIN_HOUSE_BLOCKS) return null;
    const sum = blocks.reduce((total, pos) => total.plus(pos));
    return sum.scaled(1 / blocks.length).floored();
}

// label: shown to the viewers; note: tells the AI model what happened;
// check(bot): why it cannot be used now (nothing is spent then); commands(bot, pos, from): slash commands without '/'
export const EFFECTS = {
    // 破壞
    tnt: {
        label: '放 TNT', kind: 'destroy', note: 'TNT exploded near you',
        commands: (bot, pos) => [
            'effect give @s resistance 8 2 true', // blows up the surroundings, but should not end the show
            ...findSpots(bot, pos, 3, 6, 8).map(spot => `summon tnt ${at(spot)} {fuse:60}`),
        ],
    },
    flatten: {
        label: '推平', kind: 'destroy', note: 'everything around you was flattened',
        commands: (bot, pos) => [
            `fill ${box(pos, 8, 0, 12)} air`,
            `fill ${box(pos, 8, -1, -1)} grass_block replace #air`,
            `fill ${box(pos, 8, -1, -1)} grass_block replace water`,
        ],
    },
    demolish: {
        label: '直接拆房', kind: 'destroy', note: 'the house near you was torn down',
        check: (bot) => findHouse(bot) ? null : `${bot.username} 附近沒有房子可以拆`,
        commands: (bot) => {
            const center = findHouse(bot);
            if (!center) return [];
            return [
                `particle explosion_emitter ${at(center)} 4 3 4 0 12 force`,
                ...HOUSE_FILTERS.map(filter => `fill ${box(center, 16, -8, 16)} air replace ${filter}`),
            ];
        },
    },
    slime: {
        label: '黏液地板', kind: 'destroy', note: 'the ground around you turned into slime blocks',
        commands: (bot, pos) => GROUND_FILTERS.map(filter => `fill ${box(pos, 5, -1, -1)} slime_block replace ${filter}`),
    },
    rain: {
        label: '下雨', kind: 'destroy', note: 'it started to rain',
        commands: () => ['weather rain 120s'],
    },
    cobweb: {
        label: '生蜘蛛網', kind: 'destroy', note: 'cobwebs appeared around you',
        commands: (bot, pos) => findSpots(bot, pos, 12, 2, 5)
            .filter(spot => spot !== pos)
            .flatMap((spot, i) => range(1 + i % 2).map(y => `setblock ${at(spot.offset(0, y, 0))} cobweb keep`)),
    },
    monsters: {
        label: '生怪物', kind: 'destroy', note: 'monsters appeared near you',
        check: (bot) => bot.game?.difficulty === 'peaceful' ? '遊戲難度是和平，不會有怪物' : null,
        commands: (bot, pos, from) => findSpots(bot, pos, 4, 5, 8).map((spot, i) => {
            const [type, name] = [['zombie', '殭屍'], ['spider', '蜘蛛'], ['zombie', '殭屍'], ['husk', '屍殼']][i];
            // a helmet keeps the sun from burning zombies
            const helmet = type === 'zombie' ? ',equipment:{head:{id:"minecraft:leather_helmet",count:1}}' : '';
            const custom_name = JSON.stringify({ text: `${from} 的${name}`, color: 'red' });
            return `summon ${type} ${at(spot)} {CustomName:${custom_name},CustomNameVisible:1b${helmet}}`;
        }),
    },
    // 資源
    heal: {
        label: '補血', kind: 'resource', note: 'you were healed',
        commands: (bot, pos) => [
            'effect give @s instant_health 1 4 true',
            'effect give @s saturation 1 9 true',
            `particle heart ${pos.x} ${pos.y + 2} ${pos.z} 0.6 0.4 0.6 0 12 force`,
        ],
    },
    food: {
        label: '空投食物', kind: 'resource', note: 'food dropped from the sky near you',
        commands: (bot, pos) => dropItems(bot, pos, [['cooked_beef', 8], ['bread', 8], ['golden_apple', 2], ['cooked_chicken', 6], ['pumpkin_pie', 4]]),
    },
    grass: {
        label: '鋪草地', kind: 'resource', note: 'the ground around you turned into grass',
        commands: (bot, pos) => [
            ...GROUND_FILTERS.map(filter => `fill ${box(pos, 10, -4, 3)} grass_block replace ${filter}`),
            ...['patch_grass', 'flower_plain', 'patch_grass'].map((feature, i) => `place feature ${feature} ${at(pos.offset(i * 4 - 4, 0, 0))}`),
        ],
    },
    drops: {
        label: '多掉落物', kind: 'resource', note: 'many useful items dropped around you',
        commands: (bot, pos) => dropItems(bot, pos, [['oak_log', 16], ['oak_log', 16], ['cobblestone', 32], ['iron_ingot', 8],
            ['coal', 12], ['string', 6], ['white_wool', 6], ['glass', 16], ['diamond', 3], ['gold_ingot', 6]]),
    },
    moss: {
        label: '長青苔', kind: 'resource', note: 'moss grew around you',
        commands: (bot, pos) => [[0, 0], [6, 0], [-6, 0], [0, 6], [0, -6]].map(([x, z]) => `place feature moss_patch ${at(pos.offset(x, 0, z))}`),
    },
};
