const assert=require("node:assert/strict");
const {chromium,webkit}=require("playwright");
const origin="http://127.0.0.1:37892",baseline=process.env.MR_QA_BASELINE==="1";
(async()=>{
 const kind=process.env.MR_QA_BROWSER||"webkit";
 const browser=await (kind==="chromium"?chromium:webkit).launch({headless:true,...(kind==="chromium"&&process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{})});
 async function setup(name){
  const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:"block"});
  const p=await context.newPage();p.setDefaultTimeout(12000);
  await p.goto(origin+"/#/catalog");
  await p.getByRole("link",{name:"Ver Prenda DEMO flete",exact:true}).click();
  await p.locator('[data-variant-id="'+process.env.MR_QA_VARIANT+'"]').click();
  await p.getByRole("button",{name:"Agregar al carrito"}).click();
  await p.locator('a[href="#/cart"]').first().click();await p.getByRole("button",{name:"Continuar compra"}).click();
  await p.locator("#name").fill(name);await p.locator("#phone").fill("00000000");
  await p.locator("#delivery").selectOption("Entrega a domicilio");
  await p.locator("#municipality").fill("Municipio DEMO");await p.locator("#address").fill("Dirección DEMO");await p.locator("#reference").fill("Referencia DEMO");
  await p.locator("#payment").selectOption("CASH");
  return {p,context};
 }
 const quote=p=>p.locator("#deliveryQuote");
 const waitQuote=(p,re)=>p.waitForFunction(re=>new RegExp(re).test(document.querySelector("#deliveryQuote")?.textContent||""),re.source);
 const review=async p=>{await p.getByRole("button",{name:"Revisar pedido"}).click();await p.getByRole("heading",{name:"Confirma tu pedido",exact:true}).waitFor()};
 const confirm=async p=>{if(!baseline)await p.locator("#deliveryReviewConfirm").check();await p.getByRole("button",{name:baseline?"Crear orden, entrega y checkout":"Confirmar pedido"}).click()};
 const success=p=>p.getByRole("heading",{name:"Pedido recibido",exact:true}).waitFor();
 try{
  const {p,context}=await setup("DEMO carrera");let release,received;const hold=new Promise(r=>release=r),started=new Promise(r=>received=r);
  await p.route("**/api/v1/fulfillment/options?*",async r=>{const u=new URL(r.request().url());if(u.searchParams.get("department")==="Cortés"){const response=await r.fetch();received();await hold;return r.fulfill({response})}return r.continue()});
  await p.locator("#department").selectOption("Cortés");await started;
  if(!baseline)assert.equal(await p.getByRole("button",{name:"Revisar pedido"}).isDisabled(),true);
  await p.locator("#department").selectOption("Francisco Morazán");await waitQuote(p,/120/);
  release();await p.waitForTimeout(400);
  const seen=await quote(p).innerText();console.log("RACE:",seen);
  assert.match(seen,baseline?/60/:/120/);
  await review(p);
  const summary=await p.locator("#app").innerText();assert.match(summary,baseline?/60/:/620/);
  if(!baseline){
   assert.match(summary,/Total a confirmar/);assert.match(summary,/Departamento:\s*Francisco Morazán/);
   assert.match(summary,/Dirección:\s*Dirección DEMO/);assert.match(summary,/Referencia:\s*Referencia DEMO/);
   assert.equal(await p.locator("#confirmOrderButton").isDisabled(),true);
   let orderPostsBeforeReview=0;await p.route("**/api/v1/orders",r=>{if(r.request().method()==="POST")orderPostsBeforeReview++;return r.continue()});
   await p.evaluate(()=>confirmOrder());assert.equal(orderPostsBeforeReview,0);
   await p.locator("#deliveryReviewConfirm").check();assert.equal(await p.locator("#confirmOrderButton").isDisabled(),false);
   await p.getByRole("button",{name:"Editar datos y entrega"}).click();
   assert.equal(await p.locator("#delivery").inputValue(),"Entrega a domicilio");
   assert.equal(await p.locator("#department").inputValue(),"Francisco Morazán");
   assert.equal(await p.locator("#address").inputValue(),"Dirección DEMO");
   assert.equal(await p.locator("#reference").inputValue(),"Referencia DEMO");
   await p.locator("#address").fill("Dirección DEMO corregida");
   await p.locator("#reference").fill("Referencia DEMO corregida");
   await waitQuote(p,/120/);await review(p);
   assert.match(await p.locator("#app").innerText(),/Dirección DEMO corregida/);
   assert.match(await p.locator("#app").innerText(),/Referencia DEMO corregida/);
   assert.equal(await p.locator("#deliveryReviewConfirm").isChecked(),false);
   assert.equal(await p.locator("#confirmOrderButton").isDisabled(),true);
   assert.equal(orderPostsBeforeReview,0);
   await p.route("**/api/v1/fulfillments",r=>{if(r.request().method()==="POST"){
    const body=r.request().postDataJSON();assert.equal(body.addressLine,"Dirección DEMO corregida");assert.equal(body.addressReference,"Referencia DEMO corregida");assert.equal(body.department,"Francisco Morazán");
   }return r.continue()});
   console.log("PASS: revisión obligatoria y edición conserva datos, recotiza y confirma destino corregido");
  }
  if(!baseline){let checked=false;await p.route("**/api/v1/checkouts",async r=>{
   if(r.request().method()==="POST"&&!checked){checked=true;const body=r.request().postDataJSON();
    const reject=await r.fetch({headers:{...r.request().headers(),"idempotency-key":"DEMO-expected-amount-test"},postData:{...body,expectedAmountMinor:56000}});
    assert.equal(reject.status(),409);assert.equal((await reject.json()).error,"checkout_amount_changed");console.log("PASS: servidor rechaza expectativa de L560; no modifica precio");
   }return r.continue()
  });await confirm(p);await success(p);assert.ok(checked)}else{await confirm(p);await success(p)}
  await context.close();
  const second=await setup("DEMO retiro");await second.p.locator("#department").selectOption("Cortés");await waitQuote(second.p,/60/);
  await second.p.locator("#delivery").selectOption("Retiro en tienda");
  if(!baseline){assert.equal(await second.p.locator("#addressFields").isVisible(),false);assert.equal(await second.p.locator("#address").isDisabled(),true)}
  await review(second.p);const pickup=await second.p.locator("#app").innerText();
  assert.equal(pickup.includes("Dirección DEMO"),baseline);
  if(!baseline){assert.match(pickup,/No se enviará a domicilio/);assert.equal(await second.p.locator("#confirmOrderButton").isDisabled(),true)}
  if(!baseline)await second.p.route("**/api/v1/fulfillments",r=>r.request().method()==="POST"?r.continue({postData:JSON.stringify({...r.request().postDataJSON(),department:"Cortés",municipality:"Municipio DEMO",addressLine:"Dirección DEMO",addressReference:"Referencia DEMO"})}):r.continue());
  await confirm(second.p);await success(second.p);await second.context.close();
  const third=await setup("DEMO tarifa cambia");await third.p.locator("#department").selectOption("Francisco Morazán");await waitQuote(third.p,/120/);await review(third.p);
  // Authorized DEMO-only configuration update, deliberately between review and creation.
  assert.equal(process.env.API_BASE_URL,"http://127.0.0.1:37891");
  const changed=await fetch(process.env.API_BASE_URL+"/v1/internal/delivery-zones/"+encodeURIComponent("Francisco Morazán"),{method:"PUT",headers:{"content-type":"application/json","x-internal-key":process.env.INTERNAL_API_TOKEN},body:JSON.stringify({serviceType:"COURIER",shippingMinor:15000,etaMinDays:3,etaMaxDays:4,currency:"HNL",provider:"DEMO"})});assert.ok(changed.ok);
  let checkoutPosts=0;await third.p.route("**/api/v1/checkouts",r=>{if(r.request().method()==="POST")checkoutPosts++;return r.continue()});
  await confirm(third.p);
  if(baseline){await success(third.p);assert.equal(checkoutPosts,1);console.log("BASELINE: tariff changed after review, checkout created without re-confirmation");}
  else{
   await third.p.getByRole("heading",{name:"Revisa el total actualizado"}).waitFor();
   assert.equal(checkoutPosts,0);assert.match(await third.p.locator("#app").innerText(),/650/);await third.p.reload();
   await third.p.getByRole("button",{name:"Aceptar total actualizado"}).click();await success(third.p);assert.equal(checkoutPosts,1);
   console.log("PASS: total 650 accepted explicitly after reload; one checkout");
  }
  await third.context.close();
  if(!baseline){
   // Late errors and missing rates must not overwrite or resurrect a quote.
   const late=await setup("DEMO error tardío");let rejectOld,oldStarted;const ready=new Promise(r=>oldStarted=r),held=new Promise(r=>rejectOld=r);
   await late.p.route("**/api/v1/fulfillment/options?*",async r=>{if(new URL(r.request().url()).searchParams.get("department")==="Cortés"){oldStarted();await held;return r.fulfill({status:503,contentType:"application/json",body:'{"error":"DEMO timeout"}'})}return r.continue()});
   await late.p.locator("#department").selectOption("Cortés");await ready;
   await late.p.locator("#department").selectOption("Francisco Morazán");await waitQuote(late.p,/150/);rejectOld();await late.p.waitForTimeout(250);
   assert.match(await quote(late.p).innerText(),/150/);assert.equal(await late.p.getByRole("button",{name:"Revisar pedido"}).isDisabled(),false);
   await late.p.locator("#department").selectOption("Yoro");await waitQuote(late.p,/Cotización por confirmar/);
   assert.equal(await late.p.getByRole("button",{name:"Revisar pedido"}).isDisabled(),true);
   await late.p.locator("#delivery").selectOption("Retiro en tienda");await late.p.locator("#delivery").selectOption("Entrega a domicilio");assert.equal(await late.p.locator("#department").inputValue(),"");
   assert.equal(await late.p.getByRole("button",{name:"Revisar pedido"}).isDisabled(),true);
   console.log("PASS: error obsoleto ignorado, Yoro sin tarifa bloqueado y cambio a retiro invalida domicilio");
   await late.context.close()
  }

 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
