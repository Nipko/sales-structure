import { LlmSpendGuardService } from './router/llm-spend-guard.service';
import { Module } from '@nestjs/common';
import { LLMRouterService } from './router/llm-router.service';
import { OpenAIProvider } from './providers/openai.provider';
import { AnthropicProvider } from './providers/anthropic.provider';
import { GeminiProvider } from './providers/gemini.provider';
import { DeepSeekProvider } from './providers/deepseek.provider';
import { XAIProvider } from './providers/xai.provider';
import { CustomProviderRegistry } from './providers/custom-provider.registry';
import { SettingsModule } from '../settings/settings.module';
import { LlmProviderHealthService } from './health/llm-provider-health.service';
import { LlmProviderProbeService } from './health/llm-provider-probe.service';
import { LlmCatalogService } from './catalog/llm-catalog.service';
import { LlmMeasurementService } from './catalog/llm-measurement.service';
import { LlmCatalogController } from './llm-catalog.controller';
import { LlmCatalogWatchService } from './catalog/llm-catalog-watch.service';

@Module({
    imports: [SettingsModule],
    providers: [
        OpenAIProvider,
        AnthropicProvider,
        GeminiProvider,
        DeepSeekProvider,
        XAIProvider,
        CustomProviderRegistry,
        LLMRouterService,
        LlmSpendGuardService,
        LlmProviderHealthService,
        LlmProviderProbeService,
        LlmCatalogService,
        LlmMeasurementService,
        LlmCatalogWatchService,
        {
            provide: 'LLM_PROVIDERS',
            useFactory: (openai: OpenAIProvider, anthropic: AnthropicProvider, gemini: GeminiProvider, deepseek: DeepSeekProvider, xai: XAIProvider) => [openai, anthropic, gemini, deepseek, xai],
            inject: [OpenAIProvider, AnthropicProvider, GeminiProvider, DeepSeekProvider, XAIProvider]
        }
    ],
    controllers: [LlmCatalogController],
    exports: [LLMRouterService, LlmProviderHealthService, LlmProviderProbeService, LlmCatalogService, LlmMeasurementService],
})
export class AIModule { }
