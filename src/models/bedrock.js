import { strictFormat } from '../utils/text.js';
import { getKey } from '../utils/keys.js';

// Claude (or any Converse model) on Amazon Bedrock, authenticated with a Bedrock API key (BEDROCK_API_KEY).
// url is the bedrock-runtime endpoint of the Region the key was made in, e.g. https://bedrock-runtime.us-east-1.amazonaws.com
export class Bedrock {
    static prefix = 'bedrock';
    constructor(model_name, url, params) {
        this.model_name = model_name;
        this.url = url || 'https://bedrock-runtime.us-east-1.amazonaws.com';
        this.params = params || {};
    }

    async sendRequest(turns, systemMessage) {
        const messages = strictFormat(turns).map(msg => ({
            role: msg.role,
            content: [{ text: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content) }],
        }));
        try {
            console.log(`Awaiting Bedrock response from ${this.model_name}...`);
            const res = await fetch(`${this.url}/model/${encodeURIComponent(this.model_name)}/converse`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${getKey('BEDROCK_API_KEY')}`,
                },
                body: JSON.stringify({
                    messages,
                    system: [{ text: systemMessage }],
                    inferenceConfig: { maxTokens: this.params.max_tokens || 4096 },
                }),
            });
            const data = await res.json();
            if (!res.ok) {
                console.log('Bedrock error:', res.status, JSON.stringify(data));
                return 'My brain disconnected, try again.';
            }
            console.log('Received.');
            const text = (data.output?.message?.content || []).find(part => part.text)?.text;
            return text || 'No response from Bedrock.';
        } catch (err) {
            console.log(err);
            return 'My brain disconnected, try again.';
        }
    }

    async sendVisionRequest(turns, systemMessage, imageBuffer) {
        return this.sendRequest(turns, systemMessage);
    }

    async embed(text) {
        throw new Error('Embeddings are not supported by Bedrock here.');
    }
}
