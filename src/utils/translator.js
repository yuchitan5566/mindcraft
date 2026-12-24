import translate from 'google-translate-api-x';
import settings from '../agent/settings.js';



// The bot is asked to speak Chinese itself; translating Chinese again only makes it worse
// (it turned oak "logs" into log files), and the AI models understand Chinese instructions.
const isChinese = (message) => String(settings.language).toLowerCase().startsWith('zh') && /[\u4e00-\u9fff]/.test(message);

export async function handleTranslation(message) {
    if (isChinese(message)) return message;
    let preferred_lang = String(settings.language);
    if (!preferred_lang || preferred_lang.toLowerCase() === 'en' || preferred_lang.toLowerCase() === 'english')
        return message;
    try {
        const translation = await translate(message, { to: preferred_lang });
        return translation.text || message;
    } catch (error) {
        console.error('Error translating message:', error);
        return message;
    }
}

export async function handleEnglishTranslation(message) {
    if (isChinese(message)) return message;
    let preferred_lang = String(settings.language);
    if (!preferred_lang || preferred_lang.toLowerCase() === 'en' || preferred_lang.toLowerCase() === 'english')
        return message;
    try {
        const translation = await translate(message, { to: 'english' });
        return translation.text || message;
    } catch (error) {
        console.error('Error translating message:', error);
        return message;
    }
}
