import { createServer, createConnection, type Server, type Socket } from "node:net";
import assert from "node:assert/strict";
if(Bun.env.ALLOW_DESTRUCTIVE_TEST_DB!=="true"||Bun.env.PGHOST!=="127.0.0.1"||Bun.env.PGDATABASE!=="mr_retiro_demo"||!Bun.env.PGUSER||Bun.env.PGPASSWORD===undefined)throw new Error("Only isolated local MR demo database");
const realPort=Number(Bun.env.PGPORT);
if(!Number.isInteger(realPort)||realPort<1024)throw new Error("Local database port required");
const host="127.0.0.1";
async function listen(server:Server,port=0){
  await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(port,host,()=>resolve())});
  const address=server.address();assert.ok(address&&typeof address==="object");return address.port;
}
async function closeServer(server:Server){if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));}
async function freePort(){const s=createServer();const p=await listen(s);await closeServer(s);return p;}
const sockets=new Set<Socket>();
function proxy(){return createServer(client=>{
  const upstream=createConnection({host,port:realPort});
  sockets.add(client);sockets.add(upstream);
  client.on("error",()=>upstream.destroy());upstream.on("error",()=>client.destroy());
  client.on("close",()=>{sockets.delete(client);upstream.destroy()});
  upstream.on("close",()=>{sockets.delete(upstream);client.destroy()});
  client.pipe(upstream);upstream.pipe(client);
});}
let children:ReturnType<typeof Bun.spawn>[]=[];
function launch(apiPort:number,dbPort:number,dbName=Bun.env.PGDATABASE!,budget="5000"){
  const child=Bun.spawn([process.execPath,"--no-env-file","run","services/catalog-api/index.ts"],{
    cwd:process.cwd(),env:{PATH:Bun.env.PATH!,PORT:String(apiPort),PGHOST:host,PGPORT:String(dbPort),PGUSER:Bun.env.PGUSER!,PGPASSWORD:Bun.env.PGPASSWORD!,PGDATABASE:dbName,MR_DB_STARTUP_TIMEOUT_MS:budget},stdout:"pipe",stderr:"pipe"
  });
  children.push(child);
  const log=Promise.all([new Response(child.stdout).text(),new Response(child.stderr).text()]);
  return {child,log};
}
async function route(port:number,path:string){try{return await fetch("http://127.0.0.1:"+port+path,{signal:AbortSignal.timeout(2500)})}catch{return null}}
async function until(port:number,path:string,expected:number,timeout=8000){
  const end=performance.now()+timeout;while(performance.now()<end){const r=await route(port,path);if(r?.status===expected)return r;await Bun.sleep(80)}throw Error("Expected "+expected+" for "+path);
}
const pass=(label:string)=>console.log("ok   "+label);
let bridge:Server|undefined;
try{
 const dbPort=await freePort(),apiPort=await freePort();
 const delayed=launch(apiPort,dbPort,"mr_retiro_demo","12000");
 await until(apiPort,"/live",200);
 await until(apiPort,"/health",503);
 await until(apiPort,"/ready",503);
 const blocked=await until(apiPort,"/v1/products",503);assert.equal((await blocked.json()).error,"service_not_ready");
 pass("HTTP vivo, readiness 503 y rutas comerciales cerradas mientras PostgreSQL no responde");
 bridge=proxy();await listen(bridge,dbPort);
 const health=await until(apiPort,"/health",200,12000);assert.equal((await health.json()).database,"connected");
 await until(apiPort,"/v1/products",200);
 pass("PostgreSQL demorado se recupera; esquema inicializado y catálogo disponible");
 for(const s of sockets)s.destroy();await closeServer(bridge);
 const unavailable=await until(apiPort,"/health",503,7000);assert.equal((await unavailable.json()).database,"unavailable");
 await until(apiPort,"/live",200);
 pass("Pérdida de conexión tras arranque: /health 503 y /live 200");
 bridge=proxy();await listen(bridge,dbPort);await until(apiPort,"/health",200,7000);
 pass("Readiness se recupera al volver la conexión sin repetir inicialización");
 delayed.child.kill();await delayed.child.exited;
 const output=(await delayed.log).join("\n");assert.equal((output.match(/catalog_startup_ready/g)||[]).length,1);
 assert.match(output,/catalog_db_wait/);pass("Registro de espera y una sola inicialización");
 for(const s of sockets)s.destroy();await closeServer(bridge);
 const deadPort=await freePort(),deadApi=await freePort(),start=performance.now();
 const dead=launch(deadApi,deadPort);
 await until(deadApi,"/live",200);
 await until(deadApi,"/health",503);
 assert.equal(await Promise.race([dead.child.exited,Bun.sleep(9000).then(()=>-10)]),1);
 const deadLog=(await dead.log).join("\n");
 assert.match(deadLog,/MR_DB_STARTUP_DEADLINE/);assert.ok(performance.now()-start<9000);
 pass("Conexión permanentemente ausente: límite de 5 s y salida no cero");
 const missingApi=await freePort(),missingDb="mr_nonexistent_demo_"+crypto.randomUUID().slice(0,8);
 const permanent=launch(missingApi,realPort,missingDb);
 assert.equal(await Promise.race([permanent.child.exited,Bun.sleep(7000).then(()=>-10)]),1);
 const permanentLog=(await permanent.log).join("\n");
 assert.match(permanentLog,/catalog_startup_failed/);assert.doesNotMatch(permanentLog,/catalog_startup_ready/);assert.doesNotMatch(permanentLog,/catalog_db_wait/);
 assert.doesNotMatch(permanentLog,new RegExp(missingDb));pass("Base inexistente: falla de inmediato, no reintenta y no revela nombre");
}finally{
 for(const child of children){if(child.exitCode===null)child.kill();await child.exited;}
 for(const s of sockets)s.destroy();if(bridge)await closeServer(bridge);
}
