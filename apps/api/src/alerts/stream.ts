import type { Redis } from 'ioredis';
import { createUserStream, type UserListener, type UserStream } from '../lib/user-stream';

export type AlertListener = UserListener;
export type AlertStream = UserStream;

/** Fan-out of `alerts:user:{id}` Redis messages to the SSE connections of that user. */
export const createAlertStream = (subscriber: Redis): AlertStream =>
  createUserStream(subscriber, 'alerts:user:');
