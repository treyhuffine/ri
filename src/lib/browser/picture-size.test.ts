import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { isPictureOf, pictureSize } from './picture-size';

const draw = async (width: number, height: number, profile = false) => {
  const image = sharp({ create: { width, height, channels: 3, background: '#0a7' } });
  return (await (profile ? image.withIccProfile('p3') : image).jpeg().toBuffer()).toString('base64');
};

describe('the size a picture was drawn at', () => {
  it('reads it from the picture, with a color profile or without', async () => {
    expect(pictureSize(await draw(390, 700))).toEqual({ width: 390, height: 700 });
    expect(pictureSize(await draw(960, 620, true))).toEqual({ width: 960, height: 620 });
  });

  it('knows a picture of the page from one of another size', async () => {
    const page = { width: 390, height: 700 };
    expect(isPictureOf(await draw(390, 700), page)).toBe(true);
    // Drawn at the window's size and made to fit, though Chromium calls it 390 by 700.
    expect(isPictureOf(await draw(390, 251), page)).toBe(false);
    expect(isPictureOf(await draw(960, 617), { width: 960, height: 620 })).toBe(false);
    // Scaling down loses part of a pixel.
    expect(isPictureOf(await draw(2560, 1451), { width: 3000, height: 1700 })).toBe(true);
  });

  it('takes a picture it can\'t read as it comes', () => {
    for (const data of ['', 'AAAA', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4]).toString('base64')]) {
      expect(pictureSize(data)).toBeNull();
      expect(isPictureOf(data, { width: 10, height: 10 })).toBe(true);
    }
  });
});
