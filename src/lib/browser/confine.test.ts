import { describe, it, expect } from 'vitest';
import { assertNavigable, isLocalHost, isRequestAllowed } from './confine';

/** A Home served over HTTPS here, with the server behind it. */
const OWN = ['https://localhost:4224', 'http://127.0.0.1:51234'];

describe('assertNavigable', () => {
  it('opens the web, and what runs on this computer and its network', () => {
    for (const url of ['https://example.com/article', 'http://medium.com', 'http://localhost:3000', 'http://127.0.0.1:5173/app', 'http://[::1]:8080/', 'http://shop.localhost:1355/', 'http://192.168.1.1', 'http://10.0.0.5', 'http://nas:5000']) {
      expect(() => assertNavigable(url, OWN), url).not.toThrow();
    }
  });

  it('keeps out of Ri itself, by any name this computer answers to', () => {
    for (const url of ['https://localhost:4224/', 'http://localhost:4224/chats', 'http://127.0.0.1:51234/api', 'http://127.9.9.9:4224', 'https://[::1]:4224/', 'http://anything.localhost:4224', 'http://0.0.0.0:4224', 'http://[::ffff:127.0.0.1]:4224/']) {
      expect(() => assertNavigable(url, OWN), url).toThrow('Ri itself');
    }
    // The same port on another computer is something else.
    expect(() => assertNavigable('http://192.168.1.9:4224', OWN)).not.toThrow();
  });

  it('tells Ri from other apps that share its port by name', () => {
    expect(() => assertNavigable('http://ri.localhost:1355/', ['http://ri.localhost:1355'])).toThrow('Ri itself');
    expect(() => assertNavigable('http://shop.localhost:1355/', ['http://ri.localhost:1355'])).not.toThrow();
  });

  it('refuses the endpoints clouds keep a machine\'s keys at', () => {
    for (const url of ['http://169.254.169.254/latest/meta-data', 'http://metadata.google.internal/', 'http://metadata.goog./', 'http://[::ffff:169.254.169.254]/']) {
      expect(() => assertNavigable(url, OWN), url).toThrow('metadata');
    }
  });

  it('refuses other protocols and junk, and says how to write a local address', () => {
    expect(() => assertNavigable('file:///etc/passwd', OWN)).toThrow('Only http and https');
    expect(() => assertNavigable('localhost:3000', OWN)).toThrow('Only http and https');
    expect(() => assertNavigable('not a url', OWN)).toThrow('Invalid URL');
  });
});

describe('isLocalHost', () => {
  it('does not mistake names that start like IPv6 prefixes, or ranges beside the private ones', () => {
    expect(isLocalHost('fda.gov')).toBe(false);
    expect(isLocalHost('fcbarcelona.com')).toBe(false);
    expect(isLocalHost('fe80.example.com')).toBe(false);
    for (const address of ['172.15.0.1', '172.32.0.1', '11.0.0.1']) expect(isLocalHost(address)).toBe(false);
    for (const address of ['172.16.0.1', '172.31.255.255', '10.0.0.5', '192.168.1.1', '127.9.9.9']) expect(isLocalHost(address)).toBe(true);
  });

  it('knows IPv6 loopback, link-local, unique-local and mapped private addresses', () => {
    expect(isLocalHost('[::1]')).toBe(true);
    expect(isLocalHost('::')).toBe(true);
    expect(isLocalHost('fe80::1')).toBe(true);
    expect(isLocalHost('fd12:3456::1')).toBe(true);
    expect(isLocalHost('fc00::1')).toBe(true);
    expect(isLocalHost('::ffff:127.0.0.1')).toBe(true);
    expect(isLocalHost(new URL('http://[::ffff:127.0.0.1]/').hostname)).toBe(true);
    expect(isLocalHost(new URL('http://[::ffff:192.168.1.1]/').hostname)).toBe(true);
    expect(isLocalHost(new URL('http://[::ffff:8.8.8.8]/').hostname)).toBe(false);
    expect(isLocalHost('2606:4700::1111')).toBe(false);
  });

  it('knows every *.localhost name and a trailing-dot localhost', () => {
    expect(isLocalHost('ri.localhost')).toBe(true);
    expect(isLocalHost('localhost.')).toBe(true);
    expect(isLocalHost('notlocalhost.com')).toBe(false);
  });
});

describe('isRequestAllowed', () => {
  const PUBLIC = 'https://medium.com';
  it('allows public addresses and schemes that reach no host, from any page', () => {
    for (const page of [PUBLIC, 'http://localhost:3000', null]) {
      for (const url of ['https://medium.com/gitconnected', 'data:text/plain,hi', 'blob:https://medium.com/123']) expect(isRequestAllowed(url, page, OWN)).toBe(true);
    }
  });

  it('keeps a script on a public page out of this computer and network, websockets included', () => {
    for (const url of ['http://localhost:3000/api/tasks', 'http://192.168.1.1/admin', 'http://169.254.169.254/latest/meta-data', 'ws://127.0.0.1:9222/devtools', 'not a url']) {
      expect(isRequestAllowed(url, PUBLIC, OWN), url).toBe(false);
      expect(isRequestAllowed(url, null, OWN), url).toBe(false);
    }
  });

  it('lets a local page call its own servers, but not Ri or a metadata address', () => {
    const page = 'http://localhost:3000';
    for (const url of ['http://localhost:3000/api/orders', 'http://127.0.0.1:8787/api', 'ws://localhost:3000/_next/hmr', 'http://192.168.1.4/api']) expect(isRequestAllowed(url, page, OWN), url).toBe(true);
    for (const url of ['https://localhost:4224/api/trpc', 'ws://127.0.0.1:51234/api/ws', 'http://169.254.169.254/latest/meta-data']) expect(isRequestAllowed(url, page, OWN), url).toBe(false);
  });
});
