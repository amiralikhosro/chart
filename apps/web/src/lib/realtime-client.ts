import { GATEWAY_URL } from './config';
import { Realtime } from './realtime';

let instance: Realtime | null = null;

/** One gateway connection per tab, created on first use in the browser. */
export function getRealtime(): Realtime {
  instance ??= new Realtime(GATEWAY_URL);
  return instance;
}
