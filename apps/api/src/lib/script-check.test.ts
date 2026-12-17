import { expect, it } from 'vitest';
import { checkScriptAlert } from './script-check';

it('survives a script built to overflow the stack', () => {
  const good = 'indicator "x"\nplot(close)\nalert(close > 1, "m")';
  let deep = '1';
  for (let i = 0; i < 30; i++) deep = `(${deep})${'+1'.repeat(150)}`;
  expect(checkScriptAlert(good, 0)).toBeNull();
  expect(checkScriptAlert(`${good}\nplot(${deep})`, 0)).toMatch(/nested too deeply/);
  // The engine is shared by every request: it must still work.
  expect(checkScriptAlert(good, 0)).toBeNull();
});
