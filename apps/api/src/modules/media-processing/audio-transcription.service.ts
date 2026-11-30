import { Injectable, Logger } from '@nestjs/common';
import OpenAI, { toFile } from 'openai';
import { LlmKeyService } from '../settings/llm-key.service';
import { activeLlmCatalog, customProvider, type MediaModelConfig } from '../ai/router/llm-catalog';
import { normalizedBaseUrl } from '../ai/providers/custom-provider';
import { transcriptionRequestParams } from '../ai/providers/transcription-request';
import { wholeCentsUsd } from './media-cost';

export interface TranscriptionResult {
    text: string;
    durationSec: number;
    language: string;
    model: string;
    /** The provider that answered: the first of the catalogue's list, or a later one after a failure. */
    provider: string;
    /** What the provider charges, in USD, at the catalogue rate. */
    costUsd: number;
    /** `costUsd` in whole cents, rounded up: the unit of the daily media budget. */
    costCentsUsd: number;
}

@Injectable()
export class AudioTranscriptionService {
    /** One client per provider, key and base URL. */
    private readonly clients = new Map<string, OpenAI>();
    private readonly logger = new Logger(AudioTranscriptionService.name);

    constructor(private readonly llmKeys: LlmKeyService) {}

    /** The client of that provider: OpenAI, or a provider declared in the catalogue at its own base URL. */
    private async clientFor(provider: string): Promise<OpenAI | null> {
        const key = await this.llmKeys.getKey(provider);
        if (!key) return null;
        const declared = customProvider(provider);
        if (provider !== 'openai' && !declared) return null;
        const baseURL = declared ? normalizedBaseUrl(declared.baseUrl) : undefined;
        const cacheKey = `${provider}\u0000${baseURL ?? ''}\u0000${key}`;
        let client = this.clients.get(cacheKey);
        if (!client) {
            // A rotated key or a republished URL leaves the old client behind; drop it.
            for (const stale of [...this.clients.keys()]) if (stale.startsWith(`${provider}\u0000`)) this.clients.delete(stale);
            client = new OpenAI({ apiKey: key, ...(baseURL ? { baseURL } : {}) });
            this.clients.set(cacheKey, client);
        }
        return client;
    }

    async transcribe(
        buffer: Buffer,
        mimeType: string,
        maxDurationSec: number,
        language?: string,
    ): Promise<TranscriptionResult> {
        // Models, in the catalogue's order (ADR-0030): the first one whose provider has a key answers,
        // and the next one takes over if the call fails.
        const candidates: Array<{ entry: Readonly<MediaModelConfig>; client: OpenAI }> = [];
        for (const entry of activeLlmCatalog().media.transcription) {
            const client = await this.clientFor(entry.provider);
            if (client) candidates.push({ entry, client });
        }
        if (!candidates.length) throw new Error('No audio transcription provider configured (an API key is required)');

        // Estimate duration from file size (rough: ~16kbps for Opus voice)
        const estimatedDurationSec = this.estimateDuration(buffer.length, mimeType);
        if (estimatedDurationSec > maxDurationSec) {
            throw new Error(`Audio too long: ~${Math.round(estimatedDurationSec)}s (max ${maxDurationSec}s)`);
        }

        const ext = this.mimeToExtension(mimeType);
        const file = await toFile(buffer, `audio.${ext}`, { type: mimeType });

        // Model, price per minute and request shape come from the catalogue entry that answered.
        let response: any;
        let served = candidates[0].entry;
        for (const [i, { entry, client }] of candidates.entries()) {
            try {
                response = await client.audio.transcriptions.create(
                    { file, ...transcriptionRequestParams(entry.id, entry.params, language) } as any,
                );
                served = entry;
                break;
            } catch (error: any) {
                if (i === candidates.length - 1) throw error;
                this.logger.warn(`[AudioTranscription] ${entry.provider}/${entry.id} failed (${String(error?.message ?? error).slice(0, 120)}); trying ${candidates[i + 1].entry.id}`);
            }
        }
        const { id: model, costPerMinuteUsd = 0 } = served;

        const actualDuration = (response as any).duration || estimatedDurationSec;
        const costUsd = (actualDuration / 60) * costPerMinuteUsd;
        const costCentsUsd = wholeCentsUsd(costUsd);

        this.logger.log(`[AudioTranscription] ${Math.round(actualDuration)}s → ${response.text.length} chars, $${costUsd.toFixed(4)}`);

        return {
            text: response.text,
            durationSec: actualDuration,
            language: (response as any).language || language || 'unknown',
            model,
            provider: served.provider,
            costUsd,
            costCentsUsd,
        };
    }

    private estimateDuration(sizeBytes: number, mimeType: string): number {
        // Opus (WhatsApp voice): ~16kbps → 2KB/sec
        if (mimeType.includes('ogg') || mimeType.includes('opus')) {
            return sizeBytes / 2000;
        }
        // MP3: ~128kbps → 16KB/sec
        if (mimeType.includes('mp3') || mimeType.includes('mpeg')) {
            return sizeBytes / 16000;
        }
        // M4A/AAC: ~64kbps → 8KB/sec
        if (mimeType.includes('m4a') || mimeType.includes('mp4') || mimeType.includes('aac')) {
            return sizeBytes / 8000;
        }
        // WAV (uncompressed): ~176KB/sec for 16-bit 44.1kHz stereo
        if (mimeType.includes('wav')) {
            return sizeBytes / 176000;
        }
        // Default: assume 8KB/sec (conservative)
        return sizeBytes / 8000;
    }

    private mimeToExtension(mimeType: string): string {
        if (mimeType.includes('ogg')) return 'ogg';
        if (mimeType.includes('mp3') || mimeType.includes('mpeg')) return 'mp3';
        if (mimeType.includes('m4a') || mimeType.includes('mp4')) return 'm4a';
        if (mimeType.includes('wav')) return 'wav';
        if (mimeType.includes('webm')) return 'webm';
        if (mimeType.includes('flac')) return 'flac';
        return 'ogg';
    }
}
