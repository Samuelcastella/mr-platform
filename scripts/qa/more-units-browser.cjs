const assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{
 const base=process.env.MR_MORE_STOREFRONT, product=Number(process.env.MR_MORE_PRODUCT), available=Number(process.env.MR_MORE_AVAILABLE), out=Number(process.env.MR_MORE_OUT),red=Number(process.env.MR_MORE_RED);
 assert(base==='http://127.0.0.1:37922'&&product>0&&available>0&&out>0&&red>0,'DEMO only');
 const browser=await chromium.launch({headless:true,...(process.env.MR_QA_CHROMIUM_PATH?{executablePath:process.env.MR_QA_CHROMIUM_PATH}:{}),args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const posts=[];
  page.on('request',r=>{if(r.method()==='POST')posts.push({url:r.url(),key:r.headers()['idempotency-key'],body:r.postDataJSON()})});
  await page.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.abort());
  // A catalog photo opens the detail; touching a detail photo, thumbnail
  // or zoom must not add a product, change selected color or enter checkout.
  await page.goto(base+'/#/catalog');
  await page.getByRole('link',{name:'Ver Gorra DEMO',exact:true}).tap();
  await page.locator('[data-variant-id="'+available+'"]').waitFor();
  const productURL=base+'/#/product/c'+product,cartSnapshot=()=>page.evaluate(()=>({cart:JSON.parse(localStorage.getItem('mrCart')||'[]'),quick:JSON.parse(sessionStorage.getItem('mrQuickPurchaseCartV1')||'null')}));
  const initialCart=await cartSnapshot();
  for(const [width,variant] of [[320,available],[390,red]]){
   await page.setViewportSize({width,height:844});
   await page.locator('[data-variant-id="'+variant+'"]').tap();
   assert.equal(await page.locator('#variant').inputValue(),String(variant));
   const hero=page.locator('#productHeroPhoto'),thumb=page.getByRole('button',{name:'Ver foto 2 de 2'});
   await hero.tap();assert.equal(page.url(),productURL);assert.equal(await page.locator('#variant').inputValue(),String(variant));
   await thumb.tap();assert.match(await hero.getAttribute('src'),/monogram-gold.svg$/);assert.equal(await page.locator('#variant').inputValue(),String(variant));
   await page.getByRole('button',{name:'Ampliar foto',exact:true}).tap();
   await page.getByRole('dialog',{name:'Imagen ampliada'}).waitFor();assert.match(await page.locator('#productZoomImage').getAttribute('src'),/monogram-gold.svg$/);
   await page.getByRole('button',{name:'Cerrar imagen',exact:true}).tap();
   assert.equal(page.url(),productURL);assert.equal(await page.locator('#variant').inputValue(),String(variant));assert.deepEqual(await cartSnapshot(),initialCart);
   assert(posts.every(p=>p.url.endsWith('/api/v1/events')),'photo interactions must not send commerce or inquiry requests');
  }
  console.log('PASS DEMO photo audit: catalog photo opens detail; detail photo, thumbnail and zoom retain selected color/cart/route at 320/390; no commerce POST');
  await page.locator('[data-variant-id="'+available+'"]').click();
  await page.getByRole('button',{name:'Agregar al carrito',exact:true}).click();
  await page.goto(base+'/#/cart');
  await page.getByRole('button',{name:'Solicitar más unidades',exact:true}).click();
  const quantityField=()=>page.getByLabel('Cantidad total de unidades',{exact:true});
  const minus=()=>page.getByRole('button',{name:'Disminuir cantidad',exact:true});
  const plus=()=>page.getByRole('button',{name:'Aumentar cantidad',exact:true});
  const input=quantityField();
  await input.waitFor();
  assert.equal(await page.locator('#moreUnitsForm').getByRole('button',{name:/^\d+ unidades$/}).count(),0,'no fake pack presets');
  assert.equal(await input.inputValue(),'2','cart one means request total two by default');
  const beforeAdjustment=await cartSnapshot(),beforePosted=posts.filter(p=>!p.url.endsWith('/api/v1/events')).length;
  await input.fill('5');await minus().tap();assert.equal(await input.inputValue(),'4');await plus().tap();assert.equal(await input.inputValue(),'5');
  await input.focus();await input.press('ArrowUp');assert.equal(await input.inputValue(),'6');await input.press('ArrowDown');assert.equal(await input.inputValue(),'5');
  assert.notEqual(await input.evaluate(el=>getComputedStyle(el).outlineStyle),'none','keyboard focus must be visible');
  for(const width of [320,390]){
   await page.setViewportSize({width,height:844});
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),'quantity layout overflow '+width);
   assert(await minus().evaluate(el=>el.getBoundingClientRect().width>=44&&el.getBoundingClientRect().height>=44));
   assert(await plus().evaluate(el=>el.getBoundingClientRect().width>=44&&el.getBoundingClientRect().height>=44));
  }
  for(const bad of ['','0','1.5','1001','1e2']){
   await input.fill(bad);
   assert.equal(await input.evaluate(el=>el.checkValidity()),false,'reject invalid quantity '+bad);
   assert(await minus().isDisabled()&&await plus().isDisabled());
  }
  await input.fill('1');assert(await minus().isDisabled());assert(!await plus().isDisabled());await plus().tap();assert.equal(await input.inputValue(),'2');
  await input.fill('1000');assert(await plus().isDisabled());assert(!await minus().isDisabled());await minus().tap();assert.equal(await input.inputValue(),'999');
  await input.fill('5');await page.locator('#moreUnitsForm [name=variantId]').selectOption(String(red));
  await page.reload();await quantityField().waitFor();assert.equal(await quantityField().inputValue(),'5');assert.equal(await page.locator('#moreUnitsForm [name=variantId]').inputValue(),String(red),'exact color preserved on reload');
  await page.locator('#moreUnitsForm [name=variantId]').selectOption(String(available));
  assert.deepEqual(await cartSnapshot(),beforeAdjustment);
  assert.equal(posts.filter(p=>!p.url.endsWith('/api/v1/events')).length,beforePosted,'adjusting quantity sends no request');
  console.log('PASS DEMO quantity: freely edited 5, tap +/- and keyboard arrows, 1..1000 bounds and invalid values, exact variant + quantity persisted, 320/390, no request');
  async function fill(quantity,variant,first=false){
   await page.locator('#moreUnitsForm').waitFor();
   const form=page.locator('#moreUnitsForm');
   if(first)assert.equal(await form.locator('[name=variantId]').inputValue(),String(variant),'cart exact variant prefilled');
   else await form.locator('[name=variantId]').selectOption(String(variant));
   await form.getByLabel('Cantidad total de unidades',{exact:true}).fill(String(quantity));
   assert.equal(await form.locator('[name=totalQuantity]').inputValue(),String(quantity));
   await form.locator('[name=name]').fill('Cliente DEMO cantidad');
   await form.locator('[name=contact]').fill('cantidad@example.test');
   assert.equal(await form.evaluate(el=>el.checkValidity()),false,'consent required');
   await form.locator('[name=contactConsent]').check();
   return form;
  }
  let form=await fill(4,available,true),aborted=false;
  const interrupted=async route=>{if(!aborted){aborted=true;const upstream=await route.fetch();assert.equal(upstream.status(),201);await route.abort('failed')}else await route.continue()};
  await page.route('**/api/v1/inquiries/more-units',interrupted);
  await form.getByRole('button',{name:'Enviar solicitud'}).click();
  await page.getByText('No pudimos confirmar el envío.',{exact:false}).waitFor();
  await form.getByRole('button',{name:'Enviar solicitud'}).click();
  await page.getByText('Respuesta pendiente. No se hizo un pedido, cobro ni reserva.',{exact:false}).waitFor();
  await page.unroute('**/api/v1/inquiries/more-units',interrupted);
  let inquiries=posts.filter(p=>p.url.endsWith('/api/v1/inquiries/more-units'));
  assert.equal(inquiries.length,2);assert.equal(inquiries[0].key,inquiries[1].key);
  for(const total of [6,12,5]){
   await page.goto(base+'/#/cart');
   await page.getByRole('button',{name:'Solicitar más unidades',exact:true}).click();
   form=await fill(total,available,true);await form.getByRole('button',{name:'Enviar solicitud'}).click();
   await page.getByText('Respuesta pendiente. No se hizo un pedido, cobro ni reserva.',{exact:false}).waitFor();
  }
  await page.goto(base+'/#/product/c'+product);
  const exhausted=page.locator('[data-variant-id="'+out+'"]');await exhausted.waitFor();
  assert.equal(await exhausted.isDisabled(),true,'sold out stays disabled for purchase');
  // Detect a route race independently of browser timing: each hash navigation
  // must mount the quantity form once. A second render wipes fast user input.
  await page.evaluate(()=>{
    window.__moreUnitsMounts=0;window.__moreUnitsHashes=0;
    window.addEventListener('hashchange',()=>window.__moreUnitsHashes++);
    new MutationObserver(records=>{for(const rec of records)for(const node of rec.addedNodes)
      if(node.nodeType===1&&(node.id==='moreUnitsForm'||node.querySelector('#moreUnitsForm')))window.__moreUnitsMounts++;
    }).observe(document.querySelector('#app'),{childList:true,subtree:true});
  });
  await page.getByRole('button',{name:'Solicitar más unidades',exact:true}).click();
  await page.waitForFunction(()=>window.__moreUnitsHashes===1);
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate(()=>window.__moreUnitsMounts),1,'quantity form mounts once per hash navigation');
  form=await fill(9,out);await form.getByRole('button',{name:'Enviar solicitud'}).click();
  await page.getByText('Respuesta pendiente. No se hizo un pedido, cobro ni reserva.',{exact:false}).waitFor();
  await page.goto(base+'/#/requests');await page.getByText('Seguimiento de intenciones').waitFor();
  assert.equal(await page.locator('b').filter({hasText:/Solicitud #/}).count(),5);
  await page.goto(base+'/#/cart');
  assert.equal(await page.locator('.cart-controls b').innerText(),'1');
  inquiries=posts.filter(p=>p.url.endsWith('/api/v1/inquiries/more-units'));
  assert.deepEqual(inquiries.map(p=>p.body.moreUnits.totalQuantity),[4,4,6,12,5,9]);
  assert.deepEqual(inquiries.map(p=>p.body.moreUnits.variantId),[available,available,available,available,available,out]);
  assert(posts.every(p=>/\/api\/v1\/(inquiries\/more-units|events)$/.test(p.url)),'no POST to orders/payment');
  console.log('PASS storefront mobile: cart 1, totals 4/6/12/5, sold out variant 9, same key after lost response, five tracked requests, no commerce POST');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
