import { expect, it } from 'vitest';
import { withoutPassword } from './site-password';

it('takes a name and password out of an address, as they were typed', () => {
  expect(withoutPassword('https://staging.example/plan?day=1')).toEqual({ url: 'https://staging.example/plan?day=1', as: null });
  expect(withoutPassword('https://sam:plan@staging.example/plan')).toEqual({ url: 'https://staging.example/plan', as: { username: 'sam', password: 'plan' } });
  expect(withoutPassword('https://sam%40work:a%3Ab@staging.example/').as).toEqual({ username: 'sam@work', password: 'a:b' });
  // One that isn't an escape is part of the password.
  expect(withoutPassword('https://sam:50%off@staging.example/').as).toEqual({ username: 'sam', password: '50%off' });
  // Nor does it keep the rest from being read.
  expect(withoutPassword('https://sam:x;50%@staging.example/').as).toEqual({ username: 'sam', password: 'x;50%' });
  expect(withoutPassword('https://sam:p%40ss%@staging.example/').as).toEqual({ username: 'sam', password: 'p@ss%' });
});
