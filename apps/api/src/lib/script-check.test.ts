import { describe, expect, it } from 'vitest';
import { checkScriptAlert } from './script-check';

describe('checkScriptAlert (real WASM engine)', () => {
  it('accepts a compiling script with the chosen condition', () => {
    const src =
      'indicator "x"\nlet r = ta.rsi(close, 14)\nplot(r)\nalert(ta.crossover(r, 70), "hot")';
    expect(checkScriptAlert(src, 0)).toBeNull();
    expect(checkScriptAlert(src, 1)).toMatch(/1 alert condition/);
  });

  it('explains compile errors and missing conditions', () => {
    expect(checkScriptAlert('indicator "x"\nplot(nope)', 0)).toMatch(/does not compile \(line 2/);
    expect(checkScriptAlert('indicator "x"\nplot(close)', 0)).toMatch(/no alert/);
  });

  it('survives a script built to overflow the stack', () => {
    const good = 'indicator "x"\nplot(close)\nalert(close > 1, "m")';
    let deep = '1';
    for (let i = 0; i < 30; i++) deep = `(${deep})${'+1'.repeat(150)}`;
    expect(checkScriptAlert(good, 0)).toBeNull();
    expect(checkScriptAlert(`${good}\nplot(${deep})`, 0)).toMatch(/nested too deeply/);
    // The engine is shared by every request: it must still work.
    expect(checkScriptAlert(good, 0)).toBeNull();
  });
});
