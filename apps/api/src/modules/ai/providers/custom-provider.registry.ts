import { Injectable } from '@nestjs/common';
import { LlmKeyService } from '../../settings/llm-key.service';
import { activeLlmCatalog, customProvider, type LlmCatalogSnapshot } from '../router/llm-catalog';
import { normalizedBaseUrl, type CustomProviderConfig } from './custom-provider';
import { OpenAICompatibleProvider } from './openai-compatible.provider';

/**
 * Adapters for the providers declared in the catalogue (ADR-0030, step 4).
 * One instance per provider id and base URL: publishing another base URL gets
 * a new client, and a provider removed from the catalogue is simply not found.
 */
@Injectable()
export class CustomProviderRegistry {
    private readonly instances = new Map<string, OpenAICompatibleProvider>();

    constructor(private readonly llmKeys: LlmKeyService) {}

    /** The adapter of a provider of `catalog` (the active one by default), or undefined when it does not declare it. */
    get(id: string, catalog: LlmCatalogSnapshot = activeLlmCatalog()): OpenAICompatibleProvider | undefined {
        const config = customProvider(id, catalog);
        return config ? this.forConfig(config) : undefined;
    }

    forConfig(config: Readonly<CustomProviderConfig>): OpenAICompatibleProvider {
        const key = `${config.id}\u0000${normalizedBaseUrl(config.baseUrl)}`;
        let instance = this.instances.get(key);
        if (!instance) {
            instance = new OpenAICompatibleProvider(config, this.llmKeys);
            this.instances.set(key, instance);
        }
        return instance;
    }
}
