import { EventEmitter } from 'node:events';

/** Bus de eventos en memoria para actualizaciones en tiempo real (SSE). */
export const bus = new EventEmitter();
bus.setMaxListeners(0);
export const emit = (projectId, type, data = {}) => bus.emit(`p:${projectId}`, { type, at: Date.now(), ...data });
