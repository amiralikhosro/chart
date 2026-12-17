import init, * as wasm from '@repo/engine-wasm';

export type Engine = typeof wasm;

let ready: Promise<Engine> | null = null;

/** Loads the Rust indicator engine (WASM) once per tab. */
export function loadEngine(): Promise<Engine> {
  ready ??= init().then(
    () => wasm,
    (e: unknown) => {
      ready = null; // the next call downloads it again
      throw e;
    },
  );
  return ready;
}
