import { Logger } from '@nestjs/common';
import OpenAI from 'openai';
import { ILLMProvider, LLMRequestOptions, LLMResponse, LLMTransportOptions } from '../interfaces/illm-provider.interface';
import { LlmKeyService } from '../../settings/llm-key.service';
import { openAICompatibleChatParams } from './model-request-params';
import { usageFromOpenAICompatible } from '../router/llm-cost';
import { normalizedBaseUrl, type CustomProviderConfig } from './custom-provider';

/**
 * One adapter for every provider that speaks OpenAI Chat Completions at its own
 * base URL (ADR-0030, step 4). It is built from a catalogue entry, not injected:
 * `CustomProviderRegistry` keeps one instance per provider id and base URL.
 *
 * What differs between models (output-cap field, how reasoning is switched off)
 * comes from the model's declared profile, which the catalogue requires for
 * these providers and proves with a real call before publishing.
 */
export class OpenAICompatibleProvider implements ILLMProvider {
    private client: OpenAI | null = null;
    private currentKey = '';
    private readonly logger: Logger;
    readonly providerName: string;
    readonly baseUrl: string;

    constructor(config: Readonly<CustomProviderConfig>, private readonly llmKeys: LlmKeyService) {
        this.providerName = config.id;
        this.baseUrl = normalizedBaseUrl(config.baseUrl);
        this.logger = new Logger(`OpenAICompatibleProvider:${config.id}`);
    }

    private async ensureClient(): Promise<OpenAI> {
        const key = await this.llmKeys.getKey(this.providerName);
        if (!key) throw new Error(`${this.providerName} API key not configured`);
        if (this.client && key === this.currentKey) return this.client;
        // Same bounds as the built-in adapters: the router owns fallback across providers.
        this.client = new OpenAI({ apiKey: key, baseURL: this.baseUrl, timeout: 45_000, maxRetries: 1 });
        this.currentKey = key;
        return this.client;
    }

    async generate(options: LLMRequestOptions, transport?: LLMTransportOptions): Promise<LLMResponse> {
        try {
            const client = await this.ensureClient();
            const req: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming = {
                model: options.model,
                messages: this.formatMessages(options) as any,
                ...openAICompatibleChatParams(this.providerName, options.model, options),
            };
            if (options.tools && options.tools.length > 0) {
                req.tools = options.tools.map(t => ({
                    type: 'function' as const,
                    function: { name: t.name, description: t.description, parameters: t.parameters },
                }));
            }
            if (options.jsonMode) req.response_format = { type: 'json_object' };

            const response = await client.chat.completions.create(req, transport);
            const choice = response.choices[0];
            return {
                content: choice.message.content || '',
                finishReason: choice.finish_reason as any,
                toolCalls: choice.message.tool_calls?.map(tc => ({
                    id: tc.id,
                    type: 'function',
                    function: { name: tc.function.name, arguments: tc.function.arguments },
                })),
                usage: usageFromOpenAICompatible(response.usage),
                raw: response,
            };
        } catch (error: any) {
            this.logger.error(`${this.providerName} error: ${error.message}`, error.stack);
            throw error;
        }
    }

    async *generateStream(options: LLMRequestOptions, transport?: LLMTransportOptions): AsyncGenerator<string, void, unknown> {
        try {
            const client = await this.ensureClient();
            const req: OpenAI.Chat.ChatCompletionCreateParamsStreaming = {
                model: options.model,
                messages: this.formatMessages(options) as any,
                ...openAICompatibleChatParams(this.providerName, options.model, { temperature: options.temperature }),
                stream: true,
            };
            const stream = await client.chat.completions.create(req, transport ? { maxRetries: transport.maxRetries } : undefined);
            for await (const chunk of stream) {
                const content = chunk.choices[0]?.delta?.content;
                if (content) yield content;
            }
        } catch (error: any) {
            this.logger.error(`${this.providerName} stream error: ${error.message}`, error.stack);
            throw error;
        }
    }

    /** Internal ChatMessage → OpenAI wire format: tool-call fields are snake_case on the wire. */
    private formatMessages(options: LLMRequestOptions): any[] {
        const messages: any[] = [];
        if (options.systemPrompt) messages.push({ role: 'system', content: options.systemPrompt });
        for (const msg of options.messages || []) {
            const formatted: any = { role: msg.role, content: msg.content };
            if (msg.name) formatted.name = msg.name;
            if (msg.toolCallId) formatted.tool_call_id = msg.toolCallId;
            if (msg.toolCalls) {
                formatted.tool_calls = msg.toolCalls.map(tc => ({
                    id: tc.id,
                    type: 'function',
                    function: { name: tc.function.name, arguments: tc.function.arguments },
                }));
            }
            messages.push(formatted);
        }
        return messages;
    }
}
