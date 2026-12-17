import { evaluateGuest } from './vm.mjs';

// Host-owned code. This process receives only the safe call metadata, never session tokens.
const port = process.parentPort;
const send = message => (port ? port.postMessage(message) : process.send(message));
let waiting;
function request(method, args) {
    return new Promise((resolve, reject) => {
        waiting = { resolve, reject };
        send({ type: 'request', method, args });
    });
}
function guest({ code, call, metadata, methods }) {
    const args = JSON.stringify(JSON.stringify({ call, metadata, methods }));
    return `
        const {call,metadata,methods}=JSON.parse(${args});
        ${code}
        const handlers = globalThis.__doryBackend.default.handlers;
        if (!handlers || methods.some(m => !Object.hasOwn(handlers,m) || typeof handlers[m] !== 'function') ||
            Object.keys(handlers).length !== methods.length) throw Error('INVALID_BACKEND');
        if (!call) return true;
        const ctx = {...metadata,signal:{aborted:false,throwIfAborted(){}}};
        for (const [group, names] of Object.entries({
            catalog:['listTables','describeTable'],data:['query','aggregate','scan'],views:['list'],driver:['invoke'],
            ai:['listModels','embed','rerank'],config:['get','set'],kv:['get','set','delete','list'],http:['request']
        })) {
            ctx[group] = Object.fromEntries(names.map(name=>[name,(...values)=>send(group+'.'+name,values)]));
        }
        ctx.http.stream=async function*(...args){
            let packet=await send('http.stream',args);
            while(!packet.done){
                yield packet.value;
                packet=await send('http.next',[]);
            }
        };
        ctx.log=(level,message)=>send('log.'+level,[message]);
        ctx.progress=value=>send('$progress',[value]);
        const output=await handlers[call.method](ctx,call.input);
        if(!call.stream) return output;
        for (;;) {
            const item=await output.next();
            if (item.done) return item.value;
            await send('$chunk',[item.value]);
        }
    `;
}
let started = false;
async function receive(message) {
    if (started) {
        const current = waiting;
        waiting = undefined;
        current?.resolve(message.value);
        return;
    }
    started = true;
    try {
        let memory;
        const value = await evaluateGuest(
            guest(message),
            request,
            message.timeout,
            message.measure
                ? bytes => {
                      memory = bytes;
                  }
                : undefined,
        );
        send({ type: 'done', value, memory });
    } catch (error) {
        send({ type: 'failed', code: error.message === 'BACKEND_TIMEOUT' ? 'BACKEND_TIMEOUT' : 'BACKEND_EXECUTION' });
    }
}
if (port) port.on('message', event => void receive(event.data));
else {
    process.on('message', receive);
    process.once('disconnect', () => process.exit(0));
}
