const assert=require("node:assert/strict");
const {chromium,webkit}=require("playwright");
(async()=>{
 const kind=process.env.MR_QA_BROWSER||"webkit",origin="http://127.0.0.1:37892",ref=JSON.parse(process.env.MR_BROWSER_REF);
 const b=await (kind==="chromium"?chromium:webkit).launch({headless:true,...(kind==="chromium"&&process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,args:["--no-sandbox"]}:{})});
 try{
 const p=await b.newPage({viewport:{width:390,height:844},hasTouch:true});p.setDefaultTimeout(12000);
 await p.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
 await p.addInitScript(r=>{if(!localStorage.mrOrderRefs)localStorage.mrOrderRefs=JSON.stringify([r])},ref);
 await p.goto(origin+"/#/cancel/"+ref.id);
 await p.getByText("Pedido cancelado sin cobro",{exact:true}).waitFor();
 await p.getByText("La tienda verificó que no recibió dinero. El pedido está cancelado y no hay reembolso pendiente.").waitFor();
 assert.equal(await p.getByRole("button",{name:"Retirar mi solicitud"}).count(),0);
 assert(!(await p.locator("#app").innerHTML()).includes("DEMO CHECK 001"));
 for(const width of [320,390,1280]){
  await p.setViewportSize({width,height:844});assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
 }
 await p.reload();await p.getByText("Pedido cancelado sin cobro",{exact:true}).waitFor();
 await p.getByRole("button",{name:"Volver a mis pedidos"}).click();
 await p.getByRole("link",{name:"Consultar cancelación"}).waitFor();
 console.log(kind+": cliente ve cancelación sin cobro ni reembolso tras recarga, 320/390/1280");
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
