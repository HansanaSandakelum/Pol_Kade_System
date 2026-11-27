import { EventEmitter } from 'node:events';

/** In-process events (e.g. "session.closed" → optional backup, "settings.changed" → reschedule jobs). */
export const events = new EventEmitter();
events.setMaxListeners(50);
