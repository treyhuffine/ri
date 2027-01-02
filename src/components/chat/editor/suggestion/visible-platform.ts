import { platform, type Platform } from '@floating-ui/dom';

/**
 * Floating UI's own test for the browsers whose visual offset it adds to a
 * fixed element's rectangle. It has to match `isWebKit` in `@floating-ui/utils`.
 */
function isWebKit(): boolean {
  return typeof CSS !== 'undefined' && !!CSS.supports && CSS.supports('-webkit-backdrop-filter', 'none');
}

/**
 * Floating UI, measuring one way in WebKit while an iPhone's keyboard is up.
 *
 * The keyboard pans the page to keep the box being typed in on screen. From
 * then on WebKit measures `getBoundingClientRect` from the part that's still
 * visible, while `position: fixed` counts from the whole page. For a fixed
 * menu Floating UI adds the difference to the menu, its trigger and the
 * visible area, but not to the boxes that clip them. A trigger at the bottom
 * of the screen then never overlapped its own scroll box, counted as scrolled
 * away, and its menu stayed hidden. That was `/` and `@` in every chat on an
 * iPhone, while New chat, whose box is near the top, never panned.
 *
 * So overflow is worked out from the visible area for all of them. The place
 * the menu is given still counts from the page, as `position: fixed` needs.
 */
export const visiblePlatform: Platform = {
  ...platform,
  getClippingRect(args) {
    // `absolute` is how Floating UI asks WebKit for the visible area as
    // `getBoundingClientRect` sees it. Nothing else here reads the strategy.
    return platform.getClippingRect.call(this, isWebKit() ? { ...args, strategy: 'absolute' } : args);
  },
  async convertOffsetParentRelativeRectToViewportRelativeRect(args) {
    const rect = await platform.convertOffsetParentRelativeRectToViewportRelativeRect(args);
    const viewport = window.visualViewport;
    // Inside a box of its own, such as a moved dialog, the offset was never added.
    if (!viewport || !isWebKit() || args.strategy !== 'fixed' || args.offsetParent instanceof Element) return rect;
    return { ...rect, x: rect.x - viewport.offsetLeft, y: rect.y - viewport.offsetTop };
  },
};
