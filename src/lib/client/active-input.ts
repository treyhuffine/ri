/** Local input that has not become an acknowledged server mutation yet. Leaving the page would lose it. */
const active = new Map<object, { onScreen: boolean }>();
/** `onScreen` is false for input that needs nothing more from the person, so the window can be hidden. */
export function retainActiveInput(owner: object, retained: boolean, onScreen = true) { if (retained) active.set(owner, { onScreen }); else active.delete(owner); }
export function hasActiveInput() { return active.size > 0; }
export function hasInputOnScreen() { return [...active.values()].some((input) => input.onScreen); }
