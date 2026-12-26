const assert=require("node:assert/strict");
const {chromium,webkit}=require("playwright");
const e=process.env;
const origin=e.PGPORT==="55678"?"http://127.0.0.1:37892":"http://127.0.0.1:37912";
assert(["55678","55866"].includes(e.PGPORT)&&e.PGHOST==="127.0.0.1"&&e.PGUSER==="mr_demo"&&e.PGDATABASE==="mr_pickup_hold_demo"&&e.ALLOW_DESTRUCTIVE_TEST_DB==="true"&&!e.RAILWAY_ENVIRONMENT_ID&&e.ENABLE_WEB_PICKUP_HOLD_EXPIRY==="true","DEMO only");
(async()=>{
 const d=JSON.parse(e.MR_PICKUP_CONSENT_DEMO),kind=e.MR_QA_BROWSER||"webkit";
 const b=await (kind==="chromium"?chromium:webkit).launch({headless:true,...(kind==="chromium"&&e.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:e.PLAYWRIGHT_CHROMIUM_EXECUTABLE,args:["--no-sandbox","--disable-dev-shm-usage"]}:{})});
 try{
  const p=await b.newPage({viewport:{width:390,height:844},hasTouch:true});p.setDefaultTimeout(15000);
  let allowed=false,posts=[];
  await p.route("**/*",async r=>{
   const u=new URL(r.request().url());if(u.origin!==origin)return r.abort();
   if(r.request().method()==="POST"&&/\/(orders|fulfillments|checkouts)$/.test(u.pathname)){
    posts.push({path:u.pathname,body:r.request().postDataJSON()});if(!allowed)return r.abort();
   }
   return r.continue()
  });
  await p.goto(origin+"/#/product/c"+d.product);
  await p.locator('[data-variant-id="'+d.variant+'"]').click();
  await p.getByRole("button",{name:"Comprar ahora",exact:true}).click();
  await p.locator("#name").fill("Cliente DEMO");await p.locator("#phone").fill("00000000");
  await p.locator("#delivery").selectOption("Retiro en tienda");await p.locator("#payment").selectOption("CASH");
  await p.getByRole("button",{name:"Revisar pedido",exact:true}).click();
  await p.getByRole("heading",{name:"Confirma tu pedido"}).waitFor();
  await p.getByText("Plazo de retiro sin pago",{exact:true}).waitFor();
  assert.match(await p.locator('[aria-label="Plazo de retiro"]').innerText(),/60 minutos transcurridos después de que el pedido esté listo/);
  assert.match(await p.locator('label[for="deliveryReviewConfirm"]').innerText(),/acepto el plazo/);
  assert.equal(await p.locator("#confirmOrderButton").isDisabled(),true);
  assert.equal(posts.length,0);
  for(const width of [320,390]){await p.setViewportSize({width,height:844});assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),"checkout overflow");}
  // Re-enter with transfer: the expiry policy must not be offered for that method.
  await p.getByRole("button",{name:"Editar datos y entrega",exact:true}).click();
  await p.locator("#payment").selectOption("BANK_TRANSFER");
  await p.getByRole("button",{name:"Revisar pedido",exact:true}).click();
  assert.equal(await p.locator('[aria-label="Plazo de retiro"]').count(),0);
  await p.getByRole("button",{name:"Editar datos y entrega",exact:true}).click();
  await p.locator("#payment").selectOption("CASH");await p.getByRole("button",{name:"Revisar pedido",exact:true}).click();
  await p.getByText("Plazo de retiro sin pago",{exact:true}).waitFor();
  assert.equal(posts.length,0);allowed=true;
  await p.locator("#deliveryReviewConfirm").check();await p.locator("#confirmOrderButton").click();
  await p.getByRole("heading",{name:"Pedido recibido",exact:true}).waitFor();
  assert.equal(posts.length,3);
  assert.deepEqual(posts[2].body.pickupHoldConsent,{version:1,locationId:d.location,durationMinutes:60,accepted:true});
  assert.equal(posts[2].body.expectedAmountMinor,3000);
  console.log(kind+": revisión antes del pedido, consentimiento explícito, solo efectivo/retiro, cero POST antes de confirmar, 320/390 px, checkout DEMO exacto");
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
