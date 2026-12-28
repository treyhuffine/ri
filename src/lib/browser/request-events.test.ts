import { expect, it } from 'vitest';
import { asksToSignIn, needsYou } from './request-events';

it.each(['Sign in to Northwind', 'sign into Northwind', 'Log in to Northwind', 'Log into Northwind', 'Login to Northwind', 'Please sign in to Northwind', 'Sign-in needed at Northwind'])('knows "%s" is to sign in', reason => {
  expect(asksToSignIn(reason)).toBe(true);
});

// The agent is halfway through signing in by itself here, so its own sign-in isn't over.
it.each(['Enter the code Northwind sent you', 'Approve the sign-in on your phone', 'Choose a plan', 'Signing the contract'])('knows "%s" isn\'t', reason => {
  expect(asksToSignIn(reason)).toBe(false);
});

it('says what they\'re needed for in one sentence', () => {
  expect([needsYou('Sign in to Northwind.'), needsYou('The invoice is unclear')]).toEqual(['needs you to sign in to Northwind', 'needs you: The invoice is unclear']);
});
