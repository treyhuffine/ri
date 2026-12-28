/**
 * The size a JPEG was drawn at, from its own header. Chromium labels each
 * picture of a page with the page's size, and just after that changes the label
 * can be ahead of the picture.
 */
export function pictureSize(data: string): { width: number; height: number } | null {
  // The size comes before the picture itself, after a color profile at most.
  const bytes = Buffer.from(data.slice(0, 8_192), 'base64');
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8) return null;
  for (let at = 2; at + 9 <= bytes.length && bytes[at] === 0xff; at += 2 + bytes.readUInt16BE(at + 2)) {
    const marker = bytes[at + 1];
    // A frame header is C0 to CF, except the three that mean something else.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
  }
  return null;
}

/** Whether a picture is of a page this size, give or take the pixel lost to scaling it. */
export function isPictureOf(data: string, page: { width: number; height: number }): boolean {
  const drawn = pictureSize(data);
  return !drawn || Math.abs(drawn.width * page.height - drawn.height * page.width) <= 2 * Math.max(page.width, page.height);
}
