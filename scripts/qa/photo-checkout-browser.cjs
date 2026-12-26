const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {webkit,chromium}=require('playwright');
const origin='http://127.0.0.1:37892';
(async()=>{
 const kind=process.env.MR_QA_BROWSER||'webkit';
 assert(['webkit','chromium'].includes(kind));
 const engine=kind==='webkit'?webkit:chromium;
 const browser=await engine.launch({headless:true,...(kind==='chromium'&&process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{})});
 try{
  const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,deviceScaleFactor:2,serviceWorkers:'block'});
  const page=await context.newPage();
  page.setDefaultTimeout(12000);
  const variant=process.env.MR_QA_VARIANT;
  let lost=false;
  await page.route('**/*',async route=>{
   const u=new URL(route.request().url());
   if(u.origin!==origin)return route.abort();
   if(!lost&&u.pathname==='/api/v1/orders'&&route.request().method()==='POST'){
    const response=await route.fetch();
    assert.equal(response.status(),201);
    lost=true;
    return route.abort('failed');
   }
   return route.continue();
  });
  await page.goto(origin+'/#/catalog');
  assert.equal(await page.evaluate(()=>localStorage.getItem('mrOrderRefs')),null);
  await page.getByRole('link',{name:'Ver Prenda DEMO una foto',exact:true}).click();
  await page.locator('#productHeroPhoto').evaluate(img=>img.decode());
  assert.ok(await page.locator('#productHeroPhoto').evaluate(img=>img.naturalWidth>0&&img.naturalHeight>0));
  assert.equal(await page.locator('.product-thumb').count(),0);
  await page.getByRole('button',{name:'Volver al catálogo'}).click();
  await page.getByRole('link',{name:'Ver Prenda DEMO cuatro fotos',exact:true}).click();
  const hero=page.locator('#productHeroPhoto');
  const thumbs=page.locator('.product-thumb');
  await thumbs.nth(3).waitFor();
  assert.equal(await thumbs.count(),4);
  await page.locator('[data-variant-id="'+variant+'"]').click();
  const price=await page.locator('#variantPrice').innerText();
  assert.match(price,/30/);
  assert.equal(await page.locator('#qty').inputValue(),'1');
  const urls=new Set();
  for(let i=0;i<4;i++){
   await thumbs.nth(i).click();
   await hero.evaluate(img=>img.decode());
   assert.equal(await hero.evaluate(img=>img.naturalWidth),16+i);
   assert.equal(await hero.evaluate(img=>img.naturalHeight),16);
   assert.equal(await hero.getAttribute('alt'),['Frente','Espalda','Etiqueta','Parche'][i]+' DEMO');
   urls.add(await hero.getAttribute('src'));
   assert.equal(await thumbs.nth(i).getAttribute('aria-pressed'),'true');
   assert.equal(await page.locator('.product-thumb[aria-pressed="true"]').count(),1);
   assert.equal(await page.locator('#variant').inputValue(),variant);
   assert.equal(await page.locator('#variantPrice').innerText(),price);
   assert.equal(await page.locator('#qty').inputValue(),'1');
  }
  assert.equal(urls.size,4);
  await page.getByRole('button',{name:'Agregar al carrito'}).click();
  await page.locator('a[href="#/cart"]').first().click();
  await page.getByRole('button',{name:'Continuar compra'}).click();
  await page.locator('#name').fill('Cliente DEMO WebKit');
  await page.locator('#phone').fill('0000-0000');
  await page.locator('#delivery').selectOption('Retiro en tienda');
  await page.locator('#payment').selectOption('CASH');
  await page.getByRole('button',{name:'Revisar pedido'}).click();
  await page.locator("#deliveryReviewConfirm").check();await page.getByRole('button',{name:'Confirmar pedido'}).click();
  await page.getByRole('button',{name:'Reanudar pedido'}).waitFor();
  assert.ok(lost);
  await page.reload();
  await page.getByRole('button',{name:'Reanudar pedido'}).click();
  await page.getByRole('heading',{name:'Pedido recibido',exact:true}).waitFor();
  assert.match(await page.locator('#app').innerText(),/Pago: Efectivo · Pendiente/);
  await page.getByRole('button',{name:'Seguir pedido'}).click();
  await page.getByText(/Pago: Efectivo · Pendiente/).waitFor();
  await page.reload();
  await page.getByText(/Pago: Efectivo · Pendiente/).waitFor();
  assert.equal(await page.locator('.order-card').count(),1);
  const info=await page.evaluate(()=>({count:JSON.parse(localStorage.mrOrderRefs||'[]').length,width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));
  assert.equal(info.count,1);
  assert.ok(info.scroll<=info.width+2);
  console.log(kind+': 4/4 decoded labeled images, single photo fallback, exact variant and price, checkout recovered after committed response loss and reload.');
  await context.close();

  // A separate customer chooses the one-piece DEMO garment. Editing the cart
  // while a request is unresolved must not initiate a second order.
  const ctx2=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,serviceWorkers:'block'});
  const p2=await ctx2.newPage();p2.setDefaultTimeout(12000);
  let pendingId=null,orderPosts=0,fulfillmentPosts=0,checkoutPosts=0;
  await p2.route('**/*',async route=>{
   const u=new URL(route.request().url());
   if(u.origin!==origin)return route.abort();
   if(route.request().method()==='POST'){
    if(u.pathname==='/api/v1/orders'){
     orderPosts++;
     if(!pendingId){
      const r=await route.fetch();assert.equal(r.status(),201);
      pendingId=(await r.json()).order.id;
      return route.abort('failed');
     }
    }else if(u.pathname==='/api/v1/fulfillments')fulfillmentPosts++;
    else if(u.pathname==='/api/v1/checkouts')checkoutPosts++;
   }
   return route.continue();
  });
  await p2.goto(origin+'/#/catalog');
  await p2.getByRole('link',{name:'Ver Prenda DEMO una foto',exact:true}).click();
  await p2.locator('[data-variant-id="'+process.env.MR_QA_VARIANT_SINGLE+'"]').click();
  await p2.getByRole('button',{name:'Agregar al carrito'}).click();
  await p2.locator('a[href="#/cart"]').first().click();
  await p2.getByRole('button',{name:'Continuar compra'}).click();
  await p2.locator('#name').fill('Cliente DEMO reserva vencida');
  await p2.locator('#phone').fill('0000-0000');
  await p2.locator('#delivery').selectOption('Retiro en tienda');
  await p2.locator('#payment').selectOption('CASH');
  await p2.getByRole('button',{name:'Revisar pedido'}).click();
  await p2.locator("#deliveryReviewConfirm").check();await p2.getByRole('button',{name:'Confirmar pedido'}).click();
  await p2.getByRole('button',{name:'Reanudar pedido'}).waitFor();
  assert.ok(pendingId);assert.equal(orderPosts,1);
  const saved=await p2.evaluate(()=>localStorage.mrCart);
  await p2.locator('a[href="#/cart"]').first().click();
  await p2.getByRole('button',{name:'Reanudar pedido'}).waitFor();
  assert.equal(await p2.evaluate(()=>localStorage.mrCart),saved);
  // A user trying another product cannot edit the pending order.
  await p2.goto(origin+'/#/catalog');
  await p2.getByRole('link',{name:'Ver Prenda DEMO alternativa',exact:true}).click();
  await p2.locator('[data-variant-id="'+process.env.MR_QA_VARIANT_OTHER+'"]').click();
  await p2.getByRole('button',{name:'Agregar al carrito'}).click();
  await p2.getByRole('button',{name:'Reanudar pedido'}).waitFor();
  assert.ok(await p2.evaluate(()=>Boolean(sessionStorage.mrCheckoutAttemptV1)));
  assert.equal(orderPosts,1);
  assert.equal(await p2.evaluate(()=>localStorage.mrCart),saved);
  execFileSync('bun',['--no-env-file','run','scripts/qa/expire-browser-reservation-local.ts',String(pendingId)],{stdio:'inherit'});
  await p2.goto(origin+'/#/cart');
  await p2.getByRole('button',{name:'Reanudar pedido'}).click();
  await p2.getByRole('heading',{name:'Carrito',exact:true}).waitFor();
  assert.equal(await p2.evaluate(()=>sessionStorage.getItem('mrCheckoutAttemptV1')),null);
  assert.equal(orderPosts,2);assert.equal(fulfillmentPosts,0);assert.equal(checkoutPosts,0);
  // The mobile header now discloses the full navigation on demand.
  const menu=p2.getByRole('button',{name:'Abrir menú',exact:true});
  if(await menu.isVisible())await menu.click();
  await p2.locator('#topMenu a[href="#/orders"]').click();
  await p2.waitForURL('**/#/orders');
  await p2.getByText('Cancelado',{exact:true}).first().waitFor();
  assert.equal(await p2.locator('.order-card').count(),1);
  console.log(kind+': expired reservation released, pending cart protected, history retained, no fulfillment/checkout/payment.');
  await ctx2.close();
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
