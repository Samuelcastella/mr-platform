const assert=require("node:assert/strict");
const {chromium,webkit}=require("playwright");
const origin="http://127.0.0.1:37892";
(async()=>{
 const d=JSON.parse(process.env.MR_M01_DATA),kind=process.env.MR_QA_BROWSER||"webkit";
 const b=await (kind==="chromium"?chromium:webkit).launch({headless:true,...(kind==="chromium"&&process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,args:["--no-sandbox"]}:{})});
 try{
  const p=await b.newPage({viewport:{width:390,height:844},hasTouch:true});p.setDefaultTimeout(15000);
  let orderPosts=0,allowDemoCheckout=false,lost=false;const submitted=[];
  await p.route("**/*",async r=>{
    const u=new URL(r.request().url());if(u.origin!==origin)return r.abort();
    if(r.request().method()==="POST"&&/\/(orders|fulfillments|checkouts)$/.test(u.pathname)){
     orderPosts++;if(!allowDemoCheckout)return r.abort();
     if(u.pathname.endsWith("/orders")){
      submitted.push({key:r.request().headers()["idempotency-key"],body:r.request().postDataJSON()});
      if(!lost){const committed=await r.fetch();assert.equal(committed.status(),201);lost=true;return r.abort()}
     }
    }
    return r.continue()
  });
  await p.goto(origin+"/#/product/c"+d.a);await p.locator('[data-variant-id="'+d.av+'"]').waitFor();
  await p.locator('[data-variant-id="'+d.av+'"]').click();
  assert.equal(await p.locator('[data-variant-id="'+d.av+'"]').getAttribute("aria-pressed"),"true");
  await p.getByRole("button",{name:"Agregar al carrito",exact:true}).click();
  assert(await p.getByRole("button",{name:"Agregar al carrito",exact:true}).isDisabled());
  await p.getByText("Ya tienes todas las unidades disponibles de esta variante en tu carrito. Puedes revisar el carrito o comprar solo esta prenda.",{exact:true}).waitFor();
  const habitual=await p.evaluate(()=>localStorage.mrCart);
  await p.goto(origin+"/#/product/c"+d.b);
  const available=p.locator('[data-variant-id="'+d.bv+'"]'),out=p.locator('[data-variant-id="'+d.out+'"]');
  await available.waitFor();assert(await out.isDisabled());assert.match(await out.innerText(),/Agotada/);
  await p.getByText("DEMO descripción <b>real</b>",{exact:false}).first().waitFor();
  assert.equal(await p.locator(".product-detail-info b").filter({hasText:"real"}).count(),0);
  await p.getByRole("button",{name:"Ampliar foto",exact:true}).click();
  await p.getByRole("dialog",{name:"Imagen ampliada",exact:true}).waitFor();
  assert.equal(await p.locator("#productZoomImage").getAttribute("src"),await p.locator("#productHeroPhoto").evaluate(img=>img.src));
  await p.getByRole("button",{name:"Acercar",exact:true}).click();assert(await p.locator("#productZoomArea").evaluate(el=>el.classList.contains("zoomed")));
  await p.getByRole("button",{name:"Cerrar imagen",exact:true}).click();assert.equal(await p.locator("#productZoom").evaluate(el=>el.open),false);
  await available.click();assert.match(await available.innerText(),/6/);
  assert.equal(await p.locator("#variant").inputValue(),String(d.bv));
  await p.locator("#qty").selectOption("2");
  await p.getByRole("button",{name:"Comprar ahora",exact:true}).click();
  await p.getByRole("heading",{name:"Finalizar pedido"}).waitFor();
  const direct=await p.evaluate(()=>({quick:JSON.parse(sessionStorage.mrQuickPurchaseCartV1),usual:localStorage.mrCart}));
  assert.deepEqual(direct.quick,[{id:"c"+d.b,variantId:Number(d.bv),q:2}]);assert.equal(direct.usual,habitual);assert.equal(orderPosts,0);
  await p.reload();await p.getByText("Compra rápida",{exact:true}).waitFor();
  await p.getByRole("button",{name:"Volver al carrito",exact:true}).click();
  await p.getByRole("heading",{name:"Carrito",exact:true}).waitFor();
  assert.equal(await p.locator(".cart-thumb").count(),1);await p.locator(".cart-thumb").evaluate(img=>img.decode());
  await p.getByText("DEMO descripción <b>real</b>",{exact:false}).first().waitFor();
  assert.match(await p.locator(".checkout h2").innerText(),/60/);
  for(const width of [320,390,1280]){await p.setViewportSize({width,height:844});const viewport=await p.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,offenders:[...document.querySelectorAll("body *")].map(el=>({tag:el.tagName,cl:typeof el.className==="string"?el.className:"",r:Math.round(el.getBoundingClientRect().right),w:Math.round(el.getBoundingClientRect().width),sw:el.scrollWidth,cw:el.clientWidth})).filter(x=>x.r>innerWidth+2||x.sw>x.cw+2).slice(0,15)}));if(viewport.scroll>width+2)console.log("overflow",JSON.stringify(viewport));assert(viewport.scroll<=width+2,"cart overflow "+width)}
  await p.getByRole("button",{name:"Volver a mi carrito habitual",exact:true}).click();
  assert.deepEqual(JSON.parse(await p.evaluate(()=>localStorage.mrCart)),JSON.parse(habitual));
  assert.equal(await p.evaluate(()=>sessionStorage.getItem("mrQuickPurchaseCartV1")),null);
  // Confirm only in the disposable fixture, after explicitly reviewing it.
  await p.goto(origin+"/#/product/c"+d.b);await p.locator('[data-variant-id="'+d.bv+'"]').click();
  await p.locator("#qty").selectOption("1");await p.getByRole("button",{name:"Comprar ahora",exact:true}).click();
  await p.locator("#name").fill("Cliente DEMO");await p.locator("#phone").fill("00000000");
  await p.locator("#delivery").selectOption("Retiro en tienda");await p.locator("#payment").selectOption("CASH");
  await p.getByRole("button",{name:"Revisar pedido"}).click();await p.getByRole("heading",{name:"Confirma tu pedido"}).waitFor();
  assert.match(await p.getByRole("heading",{name:/Total a confirmar/}).innerText(),/30/);
  assert.equal(orderPosts,0);allowDemoCheckout=true;
  await p.locator("#deliveryReviewConfirm").check();await p.getByRole("button",{name:"Confirmar pedido"}).click();
  await p.getByRole("button",{name:"Reanudar pedido"}).waitFor();assert(lost);
  await p.reload();await p.getByRole("button",{name:"Reanudar pedido"}).click();
  await p.getByText("Pedido recibido",{exact:true}).first().waitFor();
  assert.equal(submitted.length,2);assert.equal(submitted[0].key,submitted[1].key);
  assert.deepEqual(submitted[0].body.items,[{variantId:Number(d.bv),quantity:1}]);
  assert.deepEqual(submitted[0].body,submitted[1].body);
  assert.deepEqual(JSON.parse(await p.evaluate(()=>localStorage.mrCart)),JSON.parse(habitual));
  assert.equal(await p.evaluate(()=>sessionStorage.getItem("mrQuickPurchaseCartV1")),null);
  await p.goto(origin+"/#/cart");await p.getByRole("heading",{name:"Carrito",exact:true}).waitFor();
  await p.getByRole("button",{name:"Quitar DEMO prenda A",exact:true}).click();
  await p.getByRole("heading",{name:"Tu carrito está vacío"}).waitFor();
  assert.equal(orderPosts,4);
  console.log(kind+": botones talla/color visibles, agotada diferenciada, máximo tras agregar, compra rápida conserva carrito, recarga, foto y descripción literal, dos unidades L60, Quitar, 320/390/1280, cero POST antes de revisión; DEMO exacto recuperado tras respuesta perdida");
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
