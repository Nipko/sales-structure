import { Injectable, Logger } from '@nestjs/common';
import OpenAI from 'openai';
import { LlmKeyService } from '../settings/llm-key.service';
import { TenantThrottleService } from '../throttle/tenant-throttle.service';
import { openAIChatParams, xaiChatParams } from '../ai/providers/model-request-params';
import { catalogModel, imageCostUsd, roleModels } from '../ai/router/llm-catalog';
import { wholeCentsUsd } from './media-cost';

export interface VisionResult {
    description: string;
    model: string;
    provider: string;
    /** Estimated USD for this image at the catalogue's per-image rate. */
    costUsd: number;
    /** `costUsd` in whole cents, rounded up: the unit of the daily media budget. */
    costCentsUsd: number;
}

/** Per-image estimate for a model the catalogue has no figure for (it cannot be published that way). */
const FALLBACK_IMAGE_COST_USD = 0.0011;

const VISION_SYSTEM_PROMPT = `You are analyzing an image sent by a customer in a business chat conversation.
Describe what's in the image concisely (1-3 sentences max).
Focus on: what the image shows, any text visible, product details, or the customer's likely intent.
If it's a receipt or document, extract key details (amounts, dates, names).
If it's a screenshot of an issue, describe the problem shown.
Respond in the same language the customer has been using. Default to Spanish if unknown.
NEVER make up information not visible in the image.`;

@Injectable()
export class ImageVisionService {
    private openaiClient: OpenAI | null = null;
    private openaiKey = '';
    private xaiClient: OpenAI | null = null;
    private xaiKey = '';
    private readonly logger = new Logger(ImageVisionService.name);

    constructor(
        private readonly llmKeys: LlmKeyService,
        private readonly throttle: TenantThrottleService,
    ) {}

    async describe(
        imageBuffer: Buffer,
        mimeType: string,
        tenantId: string,
        conversationContext?: string,
    ): Promise<VisionResult> {
        const { model, provider, client } = await this.resolveVisionProvider(tenantId);
        const base64 = imageBuffer.toString('base64');
        const dataUrl = `data:${mimeType};base64,${base64}`;

        const userPrompt = conversationContext
            ? `The customer sent this image during a conversation. Recent context: "${conversationContext}". Describe what the image shows.`
            : 'The customer sent this image. Describe what it shows.';

        if (provider === 'google') {
            return this.describeWithGemini(imageBuffer, mimeType, model, userPrompt);
        }

        // OpenAI-compatible API (OpenAI, xAI)
        const response = await client!.chat.completions.create({
            model,
            messages: [
                { role: 'system', content: VISION_SYSTEM_PROMPT },
                {
                    role: 'user',
                    content: [
                        { type: 'text', text: userPrompt },
                        { type: 'image_url', image_url: { url: dataUrl, detail: 'low' } },
                    ],
                },
            ],
            // gpt-6-luna exige max_completion_tokens y reasoning none; grok-4.3, reasoning none (ADR-0029).
            ...((provider === 'xai'
                ? xaiChatParams(model, { temperature: 0.3, maxTokens: 300 })
                : openAIChatParams(model, { temperature: 0.3, maxTokens: 300 }))),
        });

        const description = response.choices[0]?.message?.content || '';
        const costUsd = imageCostUsd(model) ?? FALLBACK_IMAGE_COST_USD;

        this.logger.log(`[ImageVision] ${model}: "${description.substring(0, 80)}..." ($${costUsd.toFixed(5)})`);
        return { description, model, provider, costUsd, costCentsUsd: wholeCentsUsd(costUsd) };
    }

    private async describeWithGemini(
        imageBuffer: Buffer,
        mimeType: string,
        model: string,
        userPrompt: string,
    ): Promise<VisionResult> {
        const { GoogleGenerativeAI } = await import('@google/generative-ai');
        const key = await this.llmKeys.getKey('google');
        if (!key) throw new Error('Google AI key not configured for vision');

        const genAI = new GoogleGenerativeAI(key);
        const gemini = genAI.getGenerativeModel({ model });

        const result = await gemini.generateContent({
            contents: [{
                role: 'user',
                parts: [
                    { text: `${VISION_SYSTEM_PROMPT}\n\n${userPrompt}` },
                    { inlineData: { mimeType, data: imageBuffer.toString('base64') } },
                ],
            }],
            generationConfig: { maxOutputTokens: 300, temperature: 0.3 },
        });

        const description = result.response.text();
        const costUsd = imageCostUsd(model) ?? FALLBACK_IMAGE_COST_USD;

        this.logger.log(`[ImageVision] ${model}: "${description.substring(0, 80)}..." ($${costUsd.toFixed(5)})`);
        return { description, model, provider: 'google', costUsd, costCentsUsd: wholeCentsUsd(costUsd) };
    }

    /**
     * The first model of the plan's vision role whose provider has a key
     * (ADR-0030). `vision_budget` orders the tier_3/tier_4 plans and `vision`
     * the rest; both lists are edited in the catalogue, not here.
     */
    private async resolveVisionProvider(tenantId: string): Promise<{
        model: string;
        provider: string;
        client: OpenAI | null;
    }> {
        const features = await this.throttle.getPlanFeatures(tenantId);
        const llmTier = features.llmTier as string;
        const role = llmTier === 'tier_4' || llmTier === 'tier_3' ? 'vision_budget' : 'vision';

        for (const model of roleModels(role)) {
            const provider = catalogModel(model)?.provider;
            if (!provider) continue;
            const key = await this.llmKeys.getKey(provider);
            if (!key) continue;
            if (provider === 'google') return { model, provider, client: null };
            if (provider === 'xai') {
                if (!this.xaiClient || key !== this.xaiKey) {
                    this.xaiClient = new OpenAI({ apiKey: key, baseURL: 'https://api.x.ai/v1' });
                    this.xaiKey = key;
                }
                return { model, provider, client: this.xaiClient };
            }
            if (provider === 'openai') {
                if (!this.openaiClient || key !== this.openaiKey) {
                    this.openaiClient = new OpenAI({ apiKey: key });
                    this.openaiKey = key;
                }
                return { model, provider, client: this.openaiClient };
            }
        }

        throw new Error('No vision-capable LLM provider configured');
    }
}
