import { expect, test } from "bun:test";
import { join } from "node:path";

const cc = join(import.meta.dir,"../../control-center/index.ts");
const port = 31832;
const panel = `http://127.0.0.1:${port}`;
const url = panel + "/recover-password";

test("real Control Center fail-closed readiness and exact POST acknowledgement", async () => {
  // The only upstream is a loopback mock, never a real API or account.
  let ready = false;
  let response = {ok:false};
  let calls = 0;
  const api = Bun.serve({hostname:"127.0.0.1",port:0,fetch(req){
    const route = new URL(req.url).pathname;
    if(route==="/v1/auth/recovery-ready") return Response.json({recoveryReady:ready});
    if(route==="/v1/auth/recover-password" && req.method==="POST") {
      calls++;
      return Response.json(response);
    }
    return new Response(null,{status:404});
  }});
  function child(origin:string, enabled:string){
    return Bun.spawn([process.execPath,"--no-env-file",cc],{
      env:{PORT:String(port),CATALOG_API_URL:`http://127.0.0.1:${api.port}`,
        STAFF_RECOVERY_ENABLED:enabled, STAFF_RECOVERY_ORIGIN:origin},
      stdout:"ignore",stderr:"ignore"
    });
  }
  async function awaitPanel(){
    for(let i=0;i<80;i++){
      try {if((await fetch(panel+"/health")).ok)return;}catch{}
      await Bun.sleep(50);
    }
    throw new Error("DEMO panel failed to start");
  }
  async function stop(proc: ReturnType<typeof child>){proc.kill();await proc.exited;}
  let proc = child(panel,"false");
  try {
    await awaitPanel();
    expect((await fetch(url)).status).toBe(404);
    expect(await (await fetch(panel+"/login")).text()).toContain("El envío por correo no está habilitado");
    await stop(proc);
    proc=child("http://external.example.test","true");
    await awaitPanel();
    expect((await fetch(url)).status).toBe(404);
    await stop(proc);
    proc=child(panel,"true");
    await awaitPanel();
    const unavailable=await fetch(url);
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get("x-mr-staff-recovery-origin")).toBeNull();
    const page=await unavailable.text();
    expect(page).toContain("La recuperación de contraseña no está disponible");
    expect(page).not.toContain("<form");
    ready=true;
    const available=await fetch(url);
    expect(available.status).toBe(200);
    expect(available.headers.get("x-mr-staff-recovery-origin")).toBe(panel);
    expect(available.headers.get("cache-control")).toBe("no-store");
    expect(await available.text()).toContain("Elige una contraseña nueva");
    expect(calls).toBe(0);
    const post=()=>fetch(url,{method:"POST",headers:{origin:panel,"content-type":"application/json"},
      body:JSON.stringify({token:"x".repeat(43),password:"Fictitious-Demo-Pass"})});
    expect((await post()).status).toBe(503);
    response={ok:true};
    const accepted=await post();
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ok:true});
    expect(calls).toBe(2);
  } finally {await stop(proc);api.stop(true);}
},20_000);
