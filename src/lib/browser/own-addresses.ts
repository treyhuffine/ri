import { getLanBaseUrl, getLocalBaseUrl, getLoopbackBaseUrl, getRemoteBaseUrl } from '@/lib/auth/bootstrap';

/** Where this Ri answers, here and for the person's other devices. An agent's browser keeps out of it (confine.ts). */
export const ownAddresses = (): string[] => [getLocalBaseUrl(), getLoopbackBaseUrl(), getLanBaseUrl(), getRemoteBaseUrl()].filter(address => address !== null);
