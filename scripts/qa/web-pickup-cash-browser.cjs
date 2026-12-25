const assert=require("node:assert/strict");
const {chromium,webkit}=require("playwright");
const origin=process.env.MR_QA_WEB_CASH_ORIGIN;
assert.match(origin||"", /^https:\/\/127\.0\.0\.1:[0-9]{1,5}$/,"Local TLS relay only");
(async()=>{
 const kind=process.env.MR_QA_BROWSER||"webkit";
 const browser=await (kind==="chromium"?chromium:webkit).launch({headless:true,...(kind==="chromium"&&process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{})});
 try{
  const ctx=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,ignoreHTTPSErrors:true});
  const page=await ctx.newPage();page.setDefaultTimeout(10000);
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  await page.goto(origin+"/login");
  await page.locator("[name=email]").fill(process.env.MR_QA_WEB_CASH_EMAIL);
  await page.locator("[name=password]").fill(process.env.MR_QA_WEB_CASH_PASSWORD);
  await page.locator("form[action='/login'] button").click();
  await page.waitForURL(origin+"/");
  await page.locator(".ws-search").fill("Cobros de retiro web");
  await page.locator("#ws-side.ws-open").waitFor();
  assert.equal(await page.locator("#ws-search-status").textContent(),"1 módulo encontrado");
  assert.equal(await page.locator(".ws-menu").getAttribute("aria-expanded"),"true");
  await page.keyboard.press("Escape");
  await page.locator("#ws-side.ws-open").waitFor({state:"detached"});
  await page.locator(".ws-search").fill("");
  await page.locator(".ws-menu").click();
  await page.locator(".ws-nav a[href='/payments/web-pickup'],#ws-nav a[href='/payments/web-pickup']").click();
  await page.waitForURL(origin+"/payments/web-pickup");
  assert.equal(await page.locator("#ws-nav a[href='/payments/web-pickup']").getAttribute("aria-current"),"page");
  await page.locator("[name=locationId]").selectOption(process.env.MR_QA_WEB_CASH_LOCATION);
  await page.getByRole("button",{name:"Consultar cobros"}).click();
  const card=page.locator("#web-cash-"+process.env.MR_QA_WEB_CASH_ORDER);
  await card.waitFor();
  for(const width of [320,390,1280]){
   await page.setViewportSize({width,height:844});
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"horizontal overflow "+width);
  }
  await page.setViewportSize({width:390,height:844});
  await card.locator("[name=amount]").fill("29");
  await card.locator("[name=reference]").fill(process.env.MR_QA_WEB_CASH_REFERENCE);
  await card.locator("[name=confirmed]").check();
  await card.getByRole("button",{name:"Registrar efectivo recibido"}).click();
  await page.getByText("El importe no coincide con el pedido. No se registró efectivo.").waitFor();
  await page.getByRole("link",{name:"Consultar pedido"}).click();
  await page.locator("[name=amount]").fill("30,00");
  await page.locator("[name=reference]").fill(process.env.MR_QA_WEB_CASH_REFERENCE);
  await page.locator("[name=confirmed]").check();
  await page.getByRole("button",{name:"Registrar efectivo recibido"}).click();
  await page.getByText("Efectivo registrado: L 30.00").waitFor();
  await page.reload();
  await page.getByText("Efectivo registrado: L 30.00").waitFor();
  assert.equal(await page.getByRole("button",{name:"Registrar efectivo recibido"}).count(),0);
  console.log(kind+": caja web móvil desde menú, importe incorrecto rechazado, L30 comprobado y recarga de constancia; 320/390/1280 sin desbordamiento");
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
