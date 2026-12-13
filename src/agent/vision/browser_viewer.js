import settings from '../settings.js';

export async function addBrowserViewer(bot, count_id) {
    if (!settings.render_bot_view) return;
    try {
        // prismarine-viewer is not installed
        const { default: prismarineViewer } = await import('prismarine-viewer');
        prismarineViewer.mineflayer(bot, { port: 3000+count_id, firstPerson: true, });
    } catch (err) {
        console.error('Bot view is unavailable: install prismarine-viewer to use render_bot_view.', err.message);
    }
}
