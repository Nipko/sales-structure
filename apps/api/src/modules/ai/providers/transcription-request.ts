/**
 * The request shape of an audio-transcription model, as data (ADR-0030).
 *
 * `whisper-1` is verified: `response_format: "verbose_json"` (which returns the
 * real duration) and a two-letter `language`. Newer transcription models differ
 * in exactly these two fields, so a catalogue entry can declare its own profile
 * and the catalogue validates it with one real call before publishing.
 */

export type TranscriptionResponseFormat = 'verbose_json' | 'json';
/** How the language hint is sent: one code, a list of codes, or not at all. */
export type TranscriptionLanguageParam = 'language' | 'languages' | 'none';

export interface TranscriptionParamProfile {
    responseFormat: TranscriptionResponseFormat;
    languageParam: TranscriptionLanguageParam;
}

export const TRANSCRIPTION_RESPONSE_FORMATS: readonly TranscriptionResponseFormat[] = ['verbose_json', 'json'];
export const TRANSCRIPTION_LANGUAGE_PARAMS: readonly TranscriptionLanguageParam[] = ['language', 'languages', 'none'];

/** The verified profile of `whisper-1`, and the default for a model that declares none. */
export const WHISPER_PROFILE: Readonly<TranscriptionParamProfile> = Object.freeze({ responseFormat: 'verbose_json', languageParam: 'language' });

/** Problems of a declared profile; empty is valid. */
export function transcriptionProfileProblems(profile: unknown): string[] {
    const p = profile as Partial<TranscriptionParamProfile> | null;
    if (!p || typeof p !== 'object' || Array.isArray(p)) return ['not_object'];
    const problems: string[] = [];
    for (const key of Object.keys(p)) if (!['responseFormat', 'languageParam'].includes(key)) problems.push(`unknown_field:${key}`);
    if (!TRANSCRIPTION_RESPONSE_FORMATS.includes(p.responseFormat as TranscriptionResponseFormat)) problems.push(`responseFormat:${String(p.responseFormat)}`);
    if (!TRANSCRIPTION_LANGUAGE_PARAMS.includes(p.languageParam as TranscriptionLanguageParam)) problems.push(`languageParam:${String(p.languageParam)}`);
    return problems;
}

/** The model-dependent fields of `audio.transcriptions.create`. */
export function transcriptionRequestParams(
    model: string,
    profile: Readonly<TranscriptionParamProfile> | undefined,
    language?: string,
): Record<string, unknown> {
    const { responseFormat, languageParam } = profile ?? WHISPER_PROFILE;
    const code = language ? language.slice(0, 2) : undefined;
    return {
        model,
        response_format: responseFormat,
        ...(code && languageParam === 'language' ? { language: code } : {}),
        ...(code && languageParam === 'languages' ? { languages: [code] } : {}),
    };
}

/** One second of 16 kHz mono 16-bit silence as a WAV file: the smallest audio a provider accepts. */
export function silentWav(seconds = 1, sampleRate = 16000): Buffer {
    const dataBytes = Math.floor(seconds * sampleRate) * 2;
    const wav = Buffer.alloc(44 + dataBytes);
    wav.write('RIFF', 0, 'ascii');
    wav.writeUInt32LE(36 + dataBytes, 4);
    wav.write('WAVE', 8, 'ascii');
    wav.write('fmt ', 12, 'ascii');
    wav.writeUInt32LE(16, 16);            // PCM chunk size
    wav.writeUInt16LE(1, 20);             // PCM
    wav.writeUInt16LE(1, 22);             // mono
    wav.writeUInt32LE(sampleRate, 24);
    wav.writeUInt32LE(sampleRate * 2, 28); // byte rate
    wav.writeUInt16LE(2, 32);             // block align
    wav.writeUInt16LE(16, 34);            // bits per sample
    wav.write('data', 36, 'ascii');
    wav.writeUInt32LE(dataBytes, 40);
    return wav;
}
