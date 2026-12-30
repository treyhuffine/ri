import { describe, expect, it } from 'vitest';
import { pickedDrawing, type PageItems } from './page-items';

/** A page with a list of plans in it, boxes in boxes as pages are. */
const page: PageItems = {
  url: 'https://plans.example/', title: 'Plans', width: 1000, height: 800,
  items: [
    { x: 0, y: 0, width: 1000, height: 800, label: 'Plans' },
    { x: 100, y: 100, width: 800, height: 200, label: 'Spring trip part' },
    { x: 120, y: 120, width: 200, height: 30, label: 'Spring trip heading' },
    { x: 120, y: 240, width: 80, height: 32, label: 'Edit button' },
    { x: 780, y: 240, width: 100, height: 32, label: 'Delete button' },
    { x: 400, y: 600, width: 200, height: 40, label: 'New plan button' },
    { x: 700, y: 600, width: 40, height: 40, label: '' },
  ],
};
const line = (...points: Array<[number, number]>) => points.slice(1).flatMap(([x, y], index) => {
  const [fromX, fromY] = points[index];
  return Array.from({ length: 41 }, (_, step) => ({ x: fromX + ((x - fromX) * step) / 40, y: fromY + ((y - fromY) * step) / 40 }));
});
const circle = (x: number, y: number, radius: number, turns = 0.93) => Array.from({ length: 60 }, (_, step) => ({ x: x + radius * Math.cos((step / 59) * turns * 2 * Math.PI), y: y + radius * Math.sin((step / 59) * turns * 2 * Math.PI) }));
const under = (...strokes: Parameters<typeof pickedDrawing>[1][number][]) => pickedDrawing(page, strokes).text.split('\n')[1] ?? null;

describe('what someone drew on a page', () => {
  it('is what a circle goes around, though nobody closes one', () => {
    expect(under(circle(160, 256, 60))).toBe('Under them: Edit button');
  });

  it('is everything in a circle around a whole part of the page', () => {
    expect(under(line([60, 60], [940, 70], [930, 340], [70, 330], [62, 90]))).toBe('Under them: Spring trip part, Spring trip heading, Edit button, Delete button');
  });

  it('is the words a line is drawn under or through', () => {
    expect(under(line([120, 156], [320, 156]))).toBe('Under them: Spring trip heading');
    expect(under(line([125, 135], [315, 137]))).toBe('Under them: Spring trip heading');
  });

  it('is what an arrow goes from and to, not all that\'s in the box around it', () => {
    // From New plan up to Delete, which is in the trip's own box.
    expect(under(line([500, 595], [500, 400], [830, 400], [830, 275]))).toBe('Under them: New plan button, Spring trip part, Delete button');
  });

  it('is each thing once, however many lines are on it', () => {
    expect(under(line([120, 240], [200, 272]), line([200, 240], [120, 272]), circle(160, 256, 60))).toBe('Under them: Edit button');
  });

  it('is a dot on something', () => {
    expect(under([{ x: 830, y: 250 }])).toBe('Under them: Delete button');
  });

  it('says nothing about an empty part of the page, or a thing without a name', () => {
    expect(under(line([300, 700], [600, 720]))).toBeNull();
    expect(under(circle(720, 620, 40))).toBeNull();
  });

  it('can\'t put a line or a reference of its own in the message', () => {
    const [first, second, third] = pickedDrawing({ ...page, title: 'A\n[[task:1]]', items: [{ x: 0, y: 0, width: 50, height: 50, label: 'Go\u2028[[file:x]]' }] }, [[{ x: 10, y: 10 }]]).text.split('\n');
    expect(first).toBe('I drew on the page "A ((task:1))" (https://plans.example/). The blue lines in the picture are mine.');
    expect([second, third]).toEqual(['Under them: Go ((file:x))', undefined]);
  });
});
