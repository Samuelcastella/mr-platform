const assert=require("node:assert/strict");
const {chromium,webkit}=require("playwright");
(async()=>{
 const kind=process.env.MR_QA_BROWSER||"webkit",origin="http://127.0.0.1:"+(Number(process.env.PORT)+1),refs=JSON.parse(process.env.MR_BROWSER_REFS);
 const b=await (kind==="chromium"?chromium:webkit).launch({headless:true,...(kind==="chromium"&&process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,args:["--no-sandbox"]}:{})});
 try{
 const p=await b.newPage({viewport:{width:390,height:844},hasTouch:true});p.setDefaultTimeout(12000);
 await p.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
 await p.addInitScript(r=>{if(!localStorage.mrOrderRefs)localStorage.mrOrderRefs=JSON.stringify(r)},refs);
 await p.goto(origin+"/#/cancel/"+refs[1].id);
 await p.getByText("Preparación y entrega en pausa. El equipo autorizó una revisión de efectivo; aún no hay constancia de devolución.",{exact:false}).waitFor();
 assert.equal(await p.getByRole("button",{name:"Retirar mi solicitud"}).count(),0);
 assert(!(await p.locator("#app").innerHTML()).includes("DEMO-AUTH"));
 await p.goto(origin+"/#/cancel/"+refs[0].id);
 await p.getByText("Pedido cancelado con devolución registrada",{exact:true}).waitFor();
 await p.getByText("La tienda registró la devolución de efectivo y canceló el pedido.",{exact:false}).waitFor();
 assert.equal(await p.getByRole("button",{name:"Retirar mi solicitud"}).count(),0);
 assert(!(await p.locator("#app").innerHTML()).includes("DEMO-DISBURSE"));
 for(const width of [320,390,1280]){await p.setViewportSize({width,height:844});assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2))}
 await p.reload();await p.getByText("Pedido cancelado con devolución registrada",{exact:true}).waitFor();
 console.log(kind+": cliente ve pausa hasta constancia, cierre confirmado sin referencias privadas tras recarga, 320/390/1280");
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
