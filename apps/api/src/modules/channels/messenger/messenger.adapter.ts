import { metaGraphUrl } from '../../../common/utils/meta-graph.util';
import { Injectable, Logger } from '@nestjs/common';
import { toPlainText } from '../../../common/utils/channel-text-format.util';
import { ConfigService } from '@nestjs/config';
import { IChannelAdapter } from '../channel-gateway.service';
import { NormalizedMessage, ChannelType } from '@parallext/shared';
import { v4 as uuid } from 'uuid';
import {
    classifyTransportFailure, metaGraphAnswer, metaGraphClassifier,
    type StrictDispatchOutcome, type StrictDispatchRequest, type StrictDispatchTransport,
} from '../strict-dispatch-transport';

/**
 * Facebook Messenger Adapter
 * 
 * Handles incoming messages via Messenger Platform API (Meta Graph API).
 * Requires a Facebook Page connected to the Meta App with the
 * pages_messaging permission.
 * 
 * Webhook events: page → messaging → message
 * API: https://graph.facebook.com/<version>/me/messages
 */
@Injectable()
export class MessengerAdapter implements IChannelAdapter, StrictDispatchTransport {
    readonly channelType: ChannelType = 'messenger';
    private readonly logger = new Logger(MessengerAdapter.name);
    private readonly apiUrl = metaGraphUrl();

    constructor(private configService: ConfigService) { }

    /**
     * One POST, one classified outcome.
     *
     * `sendMediaMessage` above is the exact shape this exists to replace: it
     * performs two POSTs — the attachment and then the caption — and returns only
     * the last id, so a caption that failed threw for the whole call and the
     * retry sent the picture a second time. Here a caption is a separate
     * dispatch item with its own receipt, and nothing is bundled.
     */
    async sendStrict(request: StrictDispatchRequest, accessToken: string): Promise<StrictDispatchOutcome> {
        let message: Record<string, any>;
        try { message = this.strictMessage(request); }
        catch (error: any) {
            return { kind: 'rejected', errorCode: String(error?.message || 'unsupported_payload'), retryable: false };
        }
        let response: Response;
        try {
            response = await fetch(`${this.apiUrl}/me/messages`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ recipient: { id: request.to }, message, messaging_type: 'RESPONSE' }),
                signal: AbortSignal.timeout(10_000),
            });
        } catch (error) { return classifyTransportFailure(error); }
        let data: any = null;
        try { data = await response.json(); } catch { data = null; }
        // The Graph contract: an id or an error object, never both, never neither.
        return metaGraphClassifier(metaGraphAnswer(response.status, data, 'message_id'));
    }

    private strictMessage(request: StrictDispatchRequest): Record<string, any> {
        const payload = request.payload || {};
        if (request.itemKind === 'text' || request.itemKind === 'payment_link') {
            const text = String(payload.text ?? '');
            if (!text.trim()) throw new Error('empty_text_payload');
            return { text: toPlainText(text) };
        }
        if (request.itemKind === 'media') {
            const mediaUrl = String(payload.mediaUrl ?? '');
            if (!mediaUrl.trim()) throw new Error('empty_media_payload');
            const requested = String(payload.mediaType ?? 'image');
            const type = ['image', 'file', 'audio', 'video'].includes(requested) ? requested
                : requested === 'document' ? 'file' : 'image';
            // No caption here on purpose: that is the second effect.
            return { attachment: { type, payload: { url: mediaUrl, is_reusable: true } } };
        }
        // The kind is NAMED. This said `flow` whatever arrived, so a
        // refusal to send a menu or a location was diagnosed as a Flow
        // problem and the operator went looking in the wrong place.
        throw new Error(`unsupported_item_kind:${request.itemKind}`);
    }

    /**
     * Verify webhook (same Meta verification challenge pattern)
     */
    verifyWebhook(query: any): string | null {
        const mode = query['hub.mode'];
        const token = query['hub.verify_token'];
        const challenge = query['hub.challenge'];

        const verifyToken = this.configService.get<string>('MESSENGER_VERIFY_TOKEN')
            || this.configService.get<string>('WHATSAPP_VERIFY_TOKEN');

        if (mode === 'subscribe' && token === verifyToken) {
            this.logger.log('Messenger webhook verified');
            return challenge;
        }

        this.logger.warn('Messenger webhook verification failed');
        return null;
    }

    /**
     * Parse Messenger webhook into normalized message
     * 
     * Messenger payload:
     * { object: "page", entry: [{ id: PAGE_ID, messaging: [{ sender, recipient, timestamp, message }] }] }
     */
    async handleWebhook(payload: any, accountId: string): Promise<NormalizedMessage | null> {
        try {
            const entry = payload?.entry?.[0];
            const messaging = entry?.messaging?.[0];

            if (!messaging?.message) {
                // Not an inbound message — the only question this method answers.
                // The null used to be the end of the story: the controller threw
                // away delivery confirmations and read receipts right here with
                // no log. They are classified before the adapter now, in
                // `meta-messaging-status.ts`. This return type deliberately stays
                // `NormalizedMessage | null`: a status is not an inbound message
                // and has no business travelling inside one.
                return null;
            }

            const message = messaging.message;
            const senderId = messaging.sender?.id;
            const recipientId = messaging.recipient?.id;

            if (!senderId || message.is_echo) return null;

            const normalized: NormalizedMessage = {
                id: uuid(),
                tenantId: '', // Resolved by gateway
                channelType: 'messenger',
                channelAccountId: recipientId || accountId,
                contactId: senderId,
                conversationId: '', // Resolved by conversation service
                direction: 'inbound',
                content: this.parseMessageContent(message),
                timestamp: new Date(messaging.timestamp),
                status: 'pending',
                metadata: {
                    fbMessageId: message.mid,
                    fbSenderId: senderId,
                    fbPageId: recipientId,
                },
            };

            return normalized;
        } catch (error) {
            this.logger.error(`Error parsing Messenger webhook: ${error}`);
            return null;
        }
    }

    /**
     * Send a text message via Messenger Send API
     */
    /** Best-effort "typing…" indicator (Meta sender_action). Never throws. */
    async sendTypingIndicator(_pageId: string, to: string, accessToken: string): Promise<void> {
        try {
            const res = await fetch(`${this.apiUrl}/me/messages`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ recipient: { id: to }, sender_action: 'typing_on' }),
                signal: AbortSignal.timeout(5_000),
            });
            if (!res.ok) {
                const d = await res.json().catch(() => ({})) as any;
                this.logger.debug(`Messenger typing_on ${res.status}: ${d.error?.message || 'unknown'}`);
            }
        } catch (e: any) {
            this.logger.debug(`Messenger typing_on failed (non-blocking): ${e.message}`);
        }
    }

    async sendTextMessage(to: string, text: string, _pageId: string, accessToken: string): Promise<string> {
        const url = `${this.apiUrl}/me/messages`;

        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                recipient: { id: to },
                message: { text: toPlainText(text) },
                messaging_type: 'RESPONSE',
            }),
            signal: AbortSignal.timeout(10_000),
        });

        const data = await response.json() as any;

        if (!response.ok) {
            this.logger.error(`Messenger send failed: ${JSON.stringify(data)}`);
            throw new Error(`Messenger API error: ${data.error?.message || 'Unknown error'}`);
        }

        return data.message_id || '';
    }

    /**
     * Send a media message via Messenger Send API
     */
    async sendMediaMessage(to: string, mediaUrl: string, caption: string | undefined, _pageId: string, accessToken: string): Promise<string> {
        const url = `${this.apiUrl}/me/messages`;

        // Messenger supports attachment + text separately; send both if caption exists
        const messages: any[] = [];

        // Media attachment
        messages.push({
            recipient: { id: to },
            message: {
                attachment: {
                    type: 'image',
                    payload: { url: mediaUrl, is_reusable: true },
                },
            },
            messaging_type: 'RESPONSE',
        });

        // Caption as follow-up text
        if (caption) {
            messages.push({
                recipient: { id: to },
                message: { text: toPlainText(caption) },
                messaging_type: 'RESPONSE',
            });
        }

        let lastMessageId = '';
        for (const msg of messages) {
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${accessToken}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(msg),
            });

            const data = await response.json() as any;
            if (!response.ok) {
                throw new Error(`Messenger API error: ${data.error?.message || 'Unknown error'}`);
            }
            lastMessageId = data.message_id || '';
        }

        return lastMessageId;
    }

    /**
     * Parse Messenger message content types
     */
    private parseMessageContent(message: any) {
        // Text message
        if (message.text) {
            return { type: 'text' as const, text: message.text };
        }

        // Attachments 
        if (message.attachments?.[0]) {
            const attachment = message.attachments[0];

            switch (attachment.type) {
                case 'image':
                    return { type: 'image' as const, mediaUrl: attachment.payload?.url, mimeType: 'image/*' };
                case 'video':
                    return { type: 'video' as const, mediaUrl: attachment.payload?.url, mimeType: 'video/*' };
                case 'audio':
                    return { type: 'audio' as const, mediaUrl: attachment.payload?.url, mimeType: 'audio/*' };
                case 'file':
                    return { type: 'document' as const, mediaUrl: attachment.payload?.url, mimeType: 'application/*' };
                case 'location':
                    return {
                        type: 'location' as const,
                        latitude: attachment.payload?.coordinates?.lat,
                        longitude: attachment.payload?.coordinates?.long,
                        text: `${attachment.payload?.coordinates?.lat},${attachment.payload?.coordinates?.long}`,
                    };
                default:
                    return { type: 'text' as const, text: `[Adjunto: ${attachment.type}]` };
            }
        }

        // Quick reply
        if (message.quick_reply) {
            return { type: 'text' as const, text: message.quick_reply.payload || message.text || '' };
        }

        return { type: 'text' as const, text: '[Tipo de mensaje no soportado]' };
    }
}
