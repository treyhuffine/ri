import { getLocalBaseUrl, getLoopbackBaseUrl } from '@/lib/auth/bootstrap';

/** Where this Ri answers on this computer, which an agent's browser keeps out of (confine.ts). */
export const ownAddresses = (): string[] => [getLocalBaseUrl(), getLoopbackBaseUrl()];
