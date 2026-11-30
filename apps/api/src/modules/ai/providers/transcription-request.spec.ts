import { silentWav, transcriptionProfileProblems, transcriptionRequestParams, WHISPER_PROFILE } from './transcription-request';

describe('transcription-request', () => {
    it('whisper-1 keeps the verified request: verbose_json and a two-letter language', () => {
        expect(transcriptionRequestParams('whisper-1', undefined, 'es-CO')).toEqual({ model: 'whisper-1', response_format: 'verbose_json', language: 'es' });
        expect(transcriptionRequestParams('whisper-1', WHISPER_PROFILE)).toEqual({ model: 'whisper-1', response_format: 'verbose_json' });
    });

    it('a declared profile changes the response format and how the language is sent', () => {
        expect(transcriptionRequestParams('nuevo', { responseFormat: 'json', languageParam: 'languages' }, 'pt-BR'))
            .toEqual({ model: 'nuevo', response_format: 'json', languages: ['pt'] });
        expect(transcriptionRequestParams('nuevo', { responseFormat: 'json', languageParam: 'none' }, 'es'))
            .toEqual({ model: 'nuevo', response_format: 'json' });
    });

    it('rejects a malformed profile', () => {
        expect(transcriptionProfileProblems(WHISPER_PROFILE)).toEqual([]);
        expect(transcriptionProfileProblems(null)).toEqual(['not_object']);
        expect(transcriptionProfileProblems({ responseFormat: 'srt', languageParam: 'lang', extra: 1 }))
            .toEqual(['unknown_field:extra', 'responseFormat:srt', 'languageParam:lang']);
    });

    it('builds a valid one-second silent WAV for the probe', () => {
        const wav = silentWav();
        expect(wav.length).toBe(44 + 32000);
        expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
        expect(wav.toString('ascii', 8, 12)).toBe('WAVE');
        expect(wav.readUInt32LE(4)).toBe(wav.length - 8);
        expect(wav.readUInt32LE(24)).toBe(16000);
        expect(wav.readUInt32LE(40)).toBe(32000);
        expect(wav.subarray(44).every(byte => byte === 0)).toBe(true);
    });
});
