import engine from '../_engine.js';
export function onRequest(context) {
  return engine.fetch(context.request, context.env, {
    waitUntil(promise) { context.waitUntil(promise); }
  });
}
