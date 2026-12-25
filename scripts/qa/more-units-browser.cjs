const assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{
 const base=process.env.MR_MORE_STOREFRONT, product=Number(process.env.MR_MORE_PRODUCT), available=Number(process.env.MR_MORE_AVAILABLE), out=Number(process.env.MR_MORE_OUT);
 assert(base==='http://127.0.0.1:37922'&&product>0&&available>0&&out>0,'DEMO only');
 const browser=await chromium.launch({headless:true,...(process.env.MR_QA_CHROMIUM_PATH?{executablePath:process.env.MR_QA_CHROMIUM_PATH}:{}),args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const posts=[];
  page.on('request',r=>{if(r.method()==='POST')posts.push({url:r.url(),key:r.headers()['idempotency-key'],body:r.postDataJSON()})});
  await page.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.abort());
  await page.goto(base+'/#/product/c'+product);
  await page.locator('[data-variant-id="'+available+'"]').click();
  await page.getByRole('button',{name:'Agregar al carrito',exact:true}).click();
  await page.goto(base+'/#/cart');
  await page.getByRole('button',{name:'Solicitar más unidades',exact:true}).click();
  async function fill(quantity,variant,first=false){
   await page.locator('#moreUnitsForm').waitFor();
   const form=page.locator('#moreUnitsForm');
   if(first)assert.equal(await form.locator('[name=variantId]').inputValue(),String(variant),'cart exact variant prefilled');
   else await form.locator('[name=variantId]').selectOption(String(variant));
   if([4,6,12].includes(quantity))await form.getByRole('button',{name:quantity+' unidades',exact:true}).click();
   else await form.locator('[name=totalQuantity]').fill(String(quantity));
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
