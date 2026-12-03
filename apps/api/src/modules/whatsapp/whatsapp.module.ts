import { Module, forwardRef } from '@nestjs/common';
import { WhatsappController } from './whatsapp.controller';
import { WhatsappConnectionService } from './services/whatsapp-connection.service';
import { WhatsappWebhookService } from './services/whatsapp-webhook.service';
import { WhatsappTemplateService } from './services/whatsapp-template.service';
import { WhatsappTemplatePollService } from './services/whatsapp-template-poll.service';
import { WhatsappMessagingService } from './services/whatsapp-messaging.service';
import { PrismaModule } from '../prisma/prisma.module';
import { HttpModule } from '@nestjs/axios';
import { ConversationsModule } from '../conversations/conversations.module';
import { InboundQueueModule } from '../inbound/inbound-queue.module';
import { ChannelsModule } from '../channels/channels.module';
import { TenantsModule } from '../tenants/tenants.module';
import { WhatsappCryptoService } from './services/whatsapp-crypto.service';
import { WhatsappEsuFollowupService } from './services/whatsapp-esu-followup.service';
import { WhatsappSpendModule } from '../billing/whatsapp-spend/whatsapp-spend.module';

@Module({
  imports: [
    PrismaModule,
    HttpModule,
    TenantsModule,
    forwardRef(() => ConversationsModule),
    InboundQueueModule,
    forwardRef(() => ChannelsModule),
    // `WhatsappMessagingService` posts to Meta itself, so the gate has to
    // reach it here too — the queue never sees those sends.
    WhatsappSpendModule,
  ],
  controllers: [WhatsappController],
  providers: [
    WhatsappCryptoService,
    WhatsappConnectionService,
    WhatsappWebhookService,
    WhatsappTemplateService,
    WhatsappTemplatePollService,
    WhatsappMessagingService,
    // Seeds starter templates and tells the owner about a Meta-side disconnect
    // (events raised by the internal endpoints the `whatsapp` service calls).
    WhatsappEsuFollowupService,
  ],
  exports: [
    WhatsappCryptoService,
    WhatsappConnectionService,
    WhatsappWebhookService,
    WhatsappTemplateService,
    WhatsappMessagingService,
  ],
})
export class WhatsappModule {}
