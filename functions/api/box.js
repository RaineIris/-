import engine from '../_engine.js';
export function onRequest({request,env}, context){
  return engine.fetch(request,env,context);
}
