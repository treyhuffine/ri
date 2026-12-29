import { expect, it } from 'vitest';
import { pairingFromFragment, pairingLink, readPairing } from './pairing-link';

const code = 'rg_AbC-123_xyz';

it('writes a link that opens the pair page, at any base address', () => {
  expect(pairingLink('https://ri.example', code)).toBe(`https://ri.example/pair#pair=${code}`);
  expect(pairingLink('http://192.168.1.20:4224//', code)).toBe(`http://192.168.1.20:4224/pair#pair=${code}`);
});

it('reads back what a person can paste or scan', () => {
  expect(readPairing(` ${pairingLink('https://ri.example', code)}\n`)).toEqual({ code });
  expect(readPairing(code)).toEqual({ code });
  // A key itself: a link from an older Ri, and a key on its own.
  expect(readPairing('https://ri.example/#token=ri_live_abc123')).toEqual({ token: 'ri_live_abc123' });
  expect(readPairing('ri_live_abc123')).toEqual({ token: 'ri_live_abc123' });
});

it.each(['', 'hello', 'https://ri.example/', 'https://ri.example/pair#pair=', 'https://', 'WIFI:S:Home;T:WPA;P:secret;;'])('reads nothing from %j', (text) => {
  expect(readPairing(text)).toBeNull();
});

it('leaves other fragments alone', () => {
  expect(pairingFromFragment('#associate=code')).toBeNull();
  expect(pairingFromFragment('')).toBeNull();
});
