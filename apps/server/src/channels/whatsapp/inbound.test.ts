import { describe, it, expect, vi } from 'vitest';
import {
  bareId,
  extractMedia,
  extractText,
  resolveSenderIds,
} from './inbound.js';
import { toWhatsAppFile } from './outbound.js';

describe('bareId', () => {
  it('strips the @s.whatsapp.net server', () => {
    expect(bareId('15551234567@s.whatsapp.net')).toBe('15551234567');
  });

  it('strips the @lid server', () => {
    expect(bareId('111222333@lid')).toBe('111222333');
  });

  it('strips a device suffix', () => {
    expect(bareId('15551234567:12@s.whatsapp.net')).toBe('15551234567');
  });

  it('returns empty string for nullish input', () => {
    expect(bareId(undefined)).toBe('');
    expect(bareId(null)).toBe('');
  });
});

describe('extractText', () => {
  it('reads a plain conversation message', () => {
    expect(extractText({ conversation: 'hello' })).toBe('hello');
  });

  it('reads an extended text message', () => {
    expect(extractText({ extendedTextMessage: { text: 'hi there' } })).toBe(
      'hi there',
    );
  });

  it('unwraps an ephemeral (disappearing) message', () => {
    expect(
      extractText({ ephemeralMessage: { message: { conversation: 'poof' } } }),
    ).toBe('poof');
  });

  it('unwraps a view-once message', () => {
    expect(
      extractText({
        viewOnceMessageV2: {
          message: { extendedTextMessage: { text: 'once' } },
        },
      }),
    ).toBe('once');
  });

  it('reads a caption, also inside an envelope', () => {
    expect(extractText({ imageMessage: { caption: 'In blue?' } })).toBe(
      'In blue?',
    );
    expect(
      extractText({
        documentWithCaptionMessage: {
          message: { documentMessage: { caption: 'My invoice' } },
        },
      }),
    ).toBe('My invoice');
    expect(extractText({ imageMessage: { mimetype: 'image/jpeg' } })).toBe('');
  });

  it('puts a location and contact cards into words', () => {
    expect(
      extractText({
        locationMessage: {
          degreesLatitude: 19.43,
          degreesLongitude: -99.13,
          name: 'Office',
        },
      }),
    ).toBe('📍 Office https://maps.google.com/?q=19.43,-99.13');
    const vcard =
      'BEGIN:VCARD\nFN:Ana\nitem1.TEL;waid=5215550002222:+52 1 555 000 2222\nEND:VCARD';
    expect(
      extractText({
        contactsArrayMessage: {
          contacts: [{ displayName: 'Ana', vcard }, { displayName: 'Bob' }],
        },
      }),
    ).toBe('👤 Ana +52 1 555 000 2222\n👤 Bob');
  });

  it('returns empty string for media / non-text / null', () => {
    expect(extractText(null)).toBe('');
    expect(extractText({})).toBe('');
  });
});

describe('extractMedia', () => {
  it('describes a voice note', () => {
    expect(
      extractMedia({
        audioMessage: {
          mimetype: 'audio/ogg; codecs=opus',
          seconds: 12,
          fileLength: { toNumber: () => 4096 },
        },
      }),
    ).toEqual({
      kind: 'audio',
      mimeType: 'audio/ogg; codecs=opus',
      seconds: 12,
      sizeBytes: 4096,
    });
  });

  it('finds a file, an album photo and a view-once photo', () => {
    const photo = { imageMessage: { mimetype: 'image/jpeg' } };
    expect(
      extractMedia({
        ephemeralMessage: {
          message: {
            documentWithCaptionMessage: {
              message: {
                documentMessage: {
                  mimetype: 'application/pdf',
                  fileName: 'a.pdf',
                },
              },
            },
          },
        },
      }),
    ).toEqual({ kind: 'document', mimeType: 'application/pdf', name: 'a.pdf' });
    expect(
      extractMedia({ associatedChildMessage: { message: photo } }),
    ).toEqual({ kind: 'image', mimeType: 'image/jpeg' });
    expect(
      extractMedia({ viewOnceMessageV2: { message: photo } })?.viewOnce,
    ).toBe(true);
  });

  it('finds nothing in text, or in a sticker or reaction', () => {
    expect(extractMedia({ conversation: 'hi' })).toBeNull();
    expect(extractMedia({})).toBeNull();
  });
});

describe('toWhatsAppFile', () => {
  it('sends what WhatsApp can show as such, and the rest as a file', () => {
    const file = (mimeType: string) =>
      toWhatsAppFile({ path: '/w/a', mimeType, name: 'a' });
    const url = '/w/a';
    expect(file('image/png')).toEqual({
      image: { url },
      mimetype: 'image/png',
    });
    expect(file('video/mp4')).toMatchObject({ video: { url } });
    expect(file('audio/mpeg')).toMatchObject({ audio: { url } });
    for (const mimetype of ['application/pdf', 'image/gif', 'audio/wav']) {
      expect(file(mimetype)).toEqual({
        document: { url },
        mimetype,
        fileName: 'a',
      });
    }
  });
});

describe('resolveSenderIds', () => {
  it('resolves a plain phone-number (PN) 1:1 message', async () => {
    const { primary, candidates } = await resolveSenderIds({
      remoteJid: '15551234567@s.whatsapp.net',
    });
    expect(primary).toBe('15551234567');
    expect(candidates).toContain('15551234567');
  });

  it('prefers the PN alt when the remoteJid is a LID', async () => {
    const { primary, candidates } = await resolveSenderIds({
      remoteJid: '111222333@lid',
      remoteJidAlt: '15551234567@s.whatsapp.net',
    });
    expect(primary).toBe('15551234567');
    // Both forms are matchable against an allowlist.
    expect(candidates).toEqual(
      expect.arrayContaining(['15551234567', '111222333']),
    );
  });

  it('resolves the PN behind a LID via the resolver when no alt is present', async () => {
    const resolver = vi.fn().mockResolvedValue('15551234567@s.whatsapp.net');
    const { primary, candidates } = await resolveSenderIds(
      { remoteJid: '111222333@lid' },
      resolver,
    );
    expect(resolver).toHaveBeenCalledWith('111222333@lid');
    expect(primary).toBe('15551234567');
    expect(candidates).toEqual(
      expect.arrayContaining(['15551234567', '111222333']),
    );
  });

  it('falls back to the LID when the resolver returns null', async () => {
    const resolver = vi.fn().mockResolvedValue(null);
    const { primary, candidates } = await resolveSenderIds(
      { remoteJid: '111222333@lid' },
      resolver,
    );
    expect(primary).toBe('111222333');
    expect(candidates).toEqual(['111222333']);
  });

  it('falls back to the LID when the resolver throws', async () => {
    const resolver = vi.fn().mockRejectedValue(new Error('offline'));
    const { primary } = await resolveSenderIds(
      { remoteJid: '111222333@lid' },
      resolver,
    );
    expect(primary).toBe('111222333');
  });

  it('returns empty primary when the key carries no ids', async () => {
    const { primary, candidates } = await resolveSenderIds({});
    expect(primary).toBe('');
    expect(candidates).toEqual([]);
  });
});
