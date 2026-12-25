const assert=require("node:assert/strict");
const {chromium,webkit}=require("playwright");
const origin="http://127.0.0.1:37892";
(async()=>{
 const kind=process.env.MR_QA_BROWSER||"webkit";
 const browser=await (kind==="chromium"?chromium:webkit).launch({headless:true,...(kind==="chromium"&&process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{})});
 try{
 for(const [stage,name] of [["fulfillments","DEMO corte entrega"],["checkouts","DEMO corte checkout"]]){
  const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:"block"});
  const p=await context.newPage();p.setDefaultTimeout(12000);
  let lost=false,posts={orders:[],fulfillments:[],checkouts:[]};
  await p.route("**/*",async r=>{
   const u=new URL(r.request().url());if(u.origin!==origin)return r.abort();
   const key=u.pathname.split("/").at(-1);
   if(r.request().method()==="POST"&&posts[key]){
    posts[key].push(r.request().headers()["idempotency-key"]);
    if(key===stage&&!lost){const response=await r.fetch();assert.equal(response.status(),201);lost=true;return r.abort("failed")}
   }return r.continue()
  });
  await p.goto(origin+"/#/catalog");
  await p.getByRole("link",{name:"Ver Prenda DEMO recuperación",exact:true}).click();
  await p.locator('[data-variant-id="'+process.env.MR_QA_VARIANT+'"]').click();
  await p.getByRole("button",{name:"Agregar al carrito"}).click();await p.locator('a[href="#/cart"]').first().click();await p.getByRole("button",{name:"Continuar compra"}).click();
  await p.locator("#name").fill(name);await p.locator("#phone").fill("00000000");await p.locator("#delivery").selectOption("Retiro en tienda");await p.locator("#payment").selectOption("CASH");
  await p.getByRole("button",{name:"Revisar pedido"}).click();await p.locator("#deliveryReviewConfirm").check();await p.getByRole("button",{name:"Confirmar pedido"}).click();
  await p.getByRole("button",{name:"Reanudar pedido"}).waitFor();assert(lost);
  await p.reload();await p.getByRole("button",{name:"Reanudar pedido"}).click();
  await p.getByRole("heading",{name:"Pedido recibido",exact:true}).waitFor();assert.match(await p.locator("#app").innerText(),/Pago: Efectivo · Pendiente/);
  assert.equal(new Set(posts.orders).size,1);assert.equal(new Set(posts.fulfillments).size,1);assert.equal(new Set(posts.checkouts).size,1);
  assert.equal(posts[stage].length,2);assert.equal(await p.evaluate(()=>JSON.parse(localStorage.mrOrderRefs).length),1);
  assert.equal(await p.evaluate(()=>sessionStorage.getItem("mrCheckoutAttemptV1")),null);
  console.log(kind+" PASS: committed "+stage+" response lost, same reference after reload");
  await context.close();
 }
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
