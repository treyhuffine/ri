/**
 * How Ri's screens read and change the page's address. Everything is in
 * `./browser`. This module and `./link` are what components import, so a test
 * can stand in for one without the other.
 */
export { NavigationProvider, startNavigation, useParams, usePathname, useRouter, useSearchParams, type Router } from './browser';
