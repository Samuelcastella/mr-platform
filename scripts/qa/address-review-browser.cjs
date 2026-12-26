const assert=require("node:assert/strict"),{chromium,webkit}=require("playwright");
(async()=>{
 const kind=process.env.MR_QA_BROWSER||"webkit",b=await (kind==="chromium"?chromium:webkit).launch({headless:true,...(kind==="chromium"&&process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,args:["--no-sandbox","--disable-dev-shm-usage"]}:{})});
 try{
  const p=await b.newPage({viewport:{width:390,height:844},hasTouch:true}),ref=JSON.parse(process.env.MR_BROWSER_REF),origin="http://127.0.0.1:37892";
  p.setDefaultTimeout(15000);
  let lost=false;
  await p.route("**/*",async r=>{const u=new URL(r.request().url());if(u.origin!==origin)return r.abort();if(!lost&&r.request().method()==="POST"&&u.pathname.endsWith("/address-review")){const committed=await r.fetch();assert.equal(committed.status(),201);lost=true;return r.abort()}return r.continue()});
  await p.addInitScript(r=>{if(!localStorage.mrOrderRefs)localStorage.mrOrderRefs=JSON.stringify([r])},ref);
  await p.goto(origin+"/#/orders");
  await p.getByRole("link",{name:"Solicitar corrección de dirección"}).click();
  await p.getByText("Dirección DEMO original",{exact:false}).waitFor();
  await p.getByLabel("Municipio",{exact:true}).fill("Puerto Cortés");
  await p.getByLabel("Dirección",{exact:true}).fill("Dirección DEMO nueva <prueba>");
  await p.getByLabel("Referencia (opcional)",{exact:true}).fill("DEMO referencia");
  await p.getByLabel("Revisé los datos.",{exact:false}).check();
  for(const width of [320,390,1280]){await p.setViewportSize({width,height:844});assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),"overflow "+width)}
  await p.setViewportSize({width:390,height:844});
  await p.getByRole("button",{name:"Solicitar revisión"}).click();
  await p.getByText("Solicitud recibida",{exact:true}).waitFor();assert(lost);
  await p.reload();await p.getByText("Solicitud recibida",{exact:true}).waitFor();
  const html=await p.locator("#app").innerHTML();assert(html.includes("&lt;prueba&gt;"));assert(!html.includes(ref.token));
  const cache=await p.evaluate(()=>JSON.stringify(localStorage));assert(!cache.includes("Dirección DEMO nueva"));
  await p.getByLabel("Confirmo la dirección original",{exact:false}).check();await p.getByRole("button",{name:"Retirar solicitud"}).click();
  await p.getByText("Solicitud retirada",{exact:true}).waitFor();
  console.log(kind+": mobile order correction, lost receipt recovery, escaped data, no address in persistent store, withdrawal");
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
