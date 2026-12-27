import { describe, expect, it } from 'vitest';
import { googleRedirect } from './mcp-redirect.js';

const PATH = '/api/mcp/oauth/callback';

describe('googleRedirect', () => {
  it('comes straight back to addresses Google accepts', () => {
    for (const origin of [
      'http://localhost:3001',
      'http://127.0.0.1:3001',
      'https://aidy.example.com',
      'https://box.tail1234.ts.net',
    ]) {
      expect(googleRedirect(origin)).toEqual({
        url: `${origin}${PATH}`,
        pasteBack: false,
      });
    }
  });

  it('goes through localhost for the rest, on the same port', () => {
    for (const [origin, local] of [
      ['http://203.0.113.5:3001', 'http://localhost:3001'],
      ['http://192.168.1.10:8080', 'http://localhost:8080'],
      ['https://203.0.113.5', 'http://localhost:3001'],
      ['http://aidy.example.com', 'http://localhost:3001'],
      ['https://aidy.local', 'http://localhost:3001'],
      ['http://server:3001', 'http://localhost:3001'],
      ['https://[2001:db8::1]', 'http://localhost:3001'],
    ]) {
      expect(googleRedirect(origin!)).toEqual({
        url: `${local}${PATH}`,
        pasteBack: true,
      });
    }
  });
});
