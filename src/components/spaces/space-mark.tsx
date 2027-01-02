import type { CSSProperties } from 'react';
import { House } from 'lucide-react';
import { textColorOn } from '@/lib/coordinator/look';
import { homeColor } from '@/lib/home/home-color';
import { cn } from '@/lib/utils';

type MarkProps = {
  /** Null for My Ri. */
  name: string | null;
  imageUrl?: string | null;
  color?: string | null;
};

/**
 * How a space's mark is filled. A picked color (src/lib/home/home-color.ts)
 * fills it. Without one a team's initial sits on the theme's solid and
 * My Ri's house or a logo on plain gray (`solid` false), which a button
 * drawing the mark leaves to its own fill.
 */
export function spaceMarkLook({ name, imageUrl, color }: MarkProps): { color: string | null; fill: string; ink: string; solid: boolean } {
  const picked = homeColor(color);
  if (picked) return { color: picked, fill: picked, ink: textColorOn(picked), solid: true };
  if (name && !imageUrl) return { color: null, fill: 'var(--primary)', ink: 'var(--primary-foreground)', solid: true };
  return { color: null, fill: 'var(--muted)', ink: 'var(--muted-foreground)', solid: false };
}

/**
 * A space's mark: My Ri's house, a team's logo or its initial on its fill,
 * shaped like the controls (a circle, or a rounded square when they are).
 */
export function SpaceMark({ size = 18, className, ...mark }: MarkProps & { size?: number; className?: string }) {
  const look = spaceMarkLook(mark);
  return (
    <span
      aria-hidden
      data-space-color={look.color ?? undefined}
      className={cn('inline-flex shrink-0 items-center justify-center', className)}
      style={{ width: size, height: size, borderRadius: 'var(--control-radius)', backgroundColor: look.fill }}
    >
      <SpaceGlyph {...mark} size={size} ink={look.ink} />
    </span>
  );
}

/**
 * What sits on the mark's fill, for a mark `size` across. A button
 * that is itself the mark draws this on its own fill. Sized and colored
 * inline, so a button's label and icon rules can't reach it. Without `ink` it
 * takes the button's.
 */
export function SpaceGlyph({ name, imageUrl, size, ink }: MarkProps & { size: number; ink?: string }) {
  if (imageUrl) {
    // Inside a circle, so no corner of the logo is cut off.
    const side = Math.round(size * 0.76);
    return <img src={imageUrl} alt="" aria-hidden className="shrink-0 object-contain" style={{ width: side, height: side, borderRadius: Math.max(2, Math.round(size * 0.12)) }} />;
  }
  if (!name) {
    const icon = Math.max(10, Math.round(size * 0.46));
    return <House aria-hidden style={{ width: icon, height: icon, color: ink }} />;
  }
  const type: CSSProperties = { fontSize: Math.max(10, Math.round(size * 0.44)), fontWeight: 600, lineHeight: 1, color: ink };
  return <span aria-hidden style={type}>{name.trim().charAt(0).toUpperCase() || 'T'}</span>;
}
