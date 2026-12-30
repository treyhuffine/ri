/**
 * Passkeys don't work on a page Ri shows yet. A browser the Home runs has no
 * window to ask in, and macOS keeps them from an app until Apple allows it
 * (docs/shared-home-browser.md, "Passkeys"). Left alone, a site waits for an
 * answer that never comes with nothing on the screen to say so. So a page is
 * told there are none, which makes most offer a password first, and asking
 * anyway fails at once. A security key in a USB port does work, so that waits,
 * and unless a key is all it could be, the person hears it meanwhile.
 */

/** What the page's console says when one was asked for, which is how Ri hears of it. */
export const NO_PASSKEYS = 'Passkeys don\'t work in this browser yet. Choose another way to sign in.';
/** Long enough to find the key and touch it. */
const KEY_MS = 30_000;

/** Run in every page before it's used. Nothing of the page's own looks different. */
export const WITHOUT_PASSKEYS = `(() => {
  const credentials = globalThis.CredentialsContainer?.prototype, passkeys = globalThis.PublicKeyCredential;
  if (!credentials || !passkeys) return;
  const instead = (object, name, apply) => { if (typeof object[name] === 'function') object[name] = new Proxy(object[name], { apply }); };
  const say = () => console.warn(${JSON.stringify(NO_PASSKEYS)});
  const refused = () => { say(); return new DOMException(${JSON.stringify(NO_PASSKEYS)}, 'NotAllowedError'); };
  // Whether a security key could answer, and whether nothing else could. Many sites don't say which kind they mean.
  // One that has to know who they are by itself needs a PIN, which there's nowhere to type.
  const forKey = {
    get({ allowCredentials }) {
      const kinds = [...allowCredentials ?? []].map(({ transports }) => [...transports ?? []].map(way => way !== 'internal' && way !== 'hybrid'));
      return { could: kinds.some(keys => !keys.length || keys.includes(true)), only: kinds.every(keys => keys.length && !keys.includes(false)) };
    },
    create: ({ authenticatorSelection: { authenticatorAttachment, residentKey, requireResidentKey } = {} }) => ({ could: authenticatorAttachment !== 'platform' && residentKey !== 'required' && !requireResidentKey, only: authenticatorAttachment === 'cross-platform' }),
  };
  for (const name of ['get', 'create']) instead(credentials, name, (native, self, args) => {
    const [options] = args;
    // The quiet kind only ever fills a field in, so it can wait for good.
    if (!options?.publicKey || options.mediation === 'conditional') return Reflect.apply(native, self, args);
    let key = { could: true, only: true };
    try { key = forKey[name](options.publicKey); } catch { /* The browser says what's wrong with it. */ }
    if (!key.could) return Promise.reject(refused());
    if (!key.only) say();
    const late = new AbortController();
    const timer = setTimeout(() => late.abort(refused()), ${KEY_MS});
    return Reflect.apply(native, self, [{ ...options, signal: options.signal ? AbortSignal.any([options.signal, late.signal]) : late.signal }]).finally(() => clearTimeout(timer));
  });
  const none = async () => false;
  instead(passkeys, 'isUserVerifyingPlatformAuthenticatorAvailable', none);
  instead(passkeys, 'isConditionalMediationAvailable', none);
  instead(passkeys, 'getClientCapabilities', async (native, self, args) => ({ ...await Reflect.apply(native, self, args), conditionalCreate: false, conditionalGet: false, hybridTransport: false, passkeyPlatformAuthenticator: false, userVerifyingPlatformAuthenticator: false }));
})()`;
