const assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{
 const base=process.env.MR_DEST_STOREFRONT,product=Number(process.env.MR_DEST_PRODUCT),variant=Number(process.env.MR_DEST_VARIANT);
 assert(base==='http://127.0.0.1:37922'&&product>0&&variant>0,'DEMO only');
 const browser=await chromium.launch({headless:true,...(process.env.MR_QA_CHROMIUM_PATH?{executablePath:process.env.MR_QA_CHROMIUM_PATH}:{}),args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const posts=[];page.on('request',r=>{if(r.method()==='POST')posts.push({url:r.url(),key:r.headers()['idempotency-key'],body:r.postDataJSON()})});
  await page.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
  const endpoint='**/api/v1/inquiries/more-units/delivery-quote';
  async function fill(contact,country,region,city){
   await page.goto(base+'/#/product/c'+product);await page.locator('[data-variant-id="'+variant+'"]').click();
   await page.getByRole('button',{name:'Solicitar más unidades',exact:true}).click();
   const f=page.locator('#moreUnitsForm');await f.waitFor();await page.waitForTimeout(100);assert.equal(await f.count(),1);
   await f.locator('[name=variantId]').selectOption(String(variant));await f.getByLabel('Cantidad total de unidades',{exact:true}).fill('4');
   await f.locator('[name=name]').fill('Cliente DEMO destino');await f.locator('[name=contact]').fill('destino@example.test');
   await f.locator('[name=countryCode]').selectOption(contact);
   assert.equal(await f.locator('[name=destinationCity]').isVisible(),false);
   await f.locator('[name=deliveryMode]').selectOption('delivery_quote');
   await f.locator('[name=destinationCountryCode]').selectOption('OTHER');
   assert(await f.locator('[name=destinationCountryName]').isVisible());
   assert.equal(await f.locator('[name=destinationCountryName]').getAttribute('required'),'');
   await f.locator('[name=destinationCountryName]').fill('País DEMO alterno');
   assert.equal(await f.locator('[name=destinationRegion]').evaluate(x=>x.tagName),'INPUT');
   await f.locator('[name=destinationRegion]').fill('Región DEMO');
   await f.locator('[name=destinationCity]').fill('Ciudad DEMO');
   await f.locator('[name=destinationCountryCode]').selectOption(country);
   assert.equal(await f.locator('[name=destinationCountryName]').isVisible(),false);
   assert(await f.locator('[name=destinationCountryName]').isDisabled());
   assert.equal(await f.locator('[name=destinationRegion]').evaluate(x=>x.tagName),'SELECT');
   assert.equal(await f.locator('[name=destinationRegion] option').count(),country==='HN'?19:52);
   assert.equal(await f.locator('[name=destinationRegion]').inputValue(),'');
   assert.equal(await f.locator('[name=destinationCity]').inputValue(),'');
   assert(!await f.locator('[name=destinationCityPick]').isVisible(),'no empty city dropdown before region');
   assert(!await f.locator('[name=preferredCarrier]').isVisible(),'no extra carrier input until other');
   await f.locator('[name=destinationRegion]').selectOption(region);
   await f.locator('[name=destinationCityPick]').waitFor({state:'visible'});
   assert(await f.locator('[name=destinationCityPick] option').count()>1);
   if(country==='US'){
    const search=f.getByRole('searchbox',{name:'Buscar ciudad en la lista'});
    await search.fill('tallah');assert.equal(await f.locator('[name=destinationCityPick] option[value="Tallahassee"]').count(),1);
    assert(await f.locator('[name=destinationCityPick] option').count()<20);await search.fill('');
   }
   await f.locator('[name=destinationCityPick]').selectOption(city);
   await f.locator('[name=destinationCityPick]').selectOption('__other__');
   assert(await f.locator('[name=destinationCity]').isVisible());await f.locator('[name=destinationCity]').fill('Localidad no listada DEMO');
   await f.locator('[name=destinationCityPick]').selectOption(city);
   assert(await f.locator('[name=destinationCity]').isDisabled());assert(!await f.locator('[name=destinationCity]').isVisible());
   await f.locator('[name=preferredCarrierPick]').selectOption('FedEx');assert(await f.locator('[name=preferredCarrier]').isDisabled());
   await f.locator('[name=preferredCarrierPick]').selectOption('__other__');await f.locator('[name=preferredCarrier]').fill('Paquetería DEMO');await f.locator('[name=preferredMode]').selectOption(country==='HN'?'CONSOLIDATED':'EXPRESS');
   // Adjust after entering destination: the single form and exact destination
   // stay intact, including optional preferences, and no request is sent.
   const input=f.getByLabel('Cantidad total de unidades',{exact:true});
   const beforeCount=posts.filter(x=>x.url.includes('/inquiries/')).length;
   assert.equal(await f.getByRole('button',{name:/^\d+ unidades$/}).count(),0);
   await f.getByRole('button',{name:'Aumentar cantidad'}).tap();assert.equal(await input.inputValue(),'5');
   await input.focus();await input.press('ArrowDown');assert.equal(await input.inputValue(),'4');
   assert.equal(await f.locator('[name=destinationRegion]').inputValue(),region);
   assert.equal(await f.locator('[name=destinationCityPick]').inputValue(),city);
   assert.equal(await f.locator('[name=preferredCarrier]').inputValue(),'Paquetería DEMO');
   assert.equal(await f.locator('[name=variantId]').inputValue(),String(variant));
   await f.locator('[name=deliveryMode]').selectOption('');
   assert(!await f.locator('[name=destinationCityPick]').isVisible()&&await f.locator('[name=destinationCityPick]').isDisabled());
   assert.equal(await f.evaluate(form=>new FormData(form).has('destinationCity')),false);
   await f.locator('[name=deliveryMode]').selectOption('delivery_quote');
   assert.equal(await f.locator('[name=destinationCityPick]').inputValue(),city);
   assert.equal(await f.locator('[name=destinationRegion]').inputValue(),region);
   await f.locator('[name=contactConsent]').check();assert(await f.evaluate(x=>x.checkValidity()));
   assert.equal(posts.filter(x=>x.url.includes('/inquiries/')).length,beforeCount,'quantity/destination changes never send automatically');
   const draft=await page.evaluate(()=>JSON.stringify({...sessionStorage}));
   assert(!draft.includes(city)&&!draft.includes('Paquetería DEMO')&&!draft.includes('destino@example.test'),'no private destination data in draft');

   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));return f;
  }
  let f=await fill('US','HN','Cortés','Puerto Cortés');
  assert.equal(posts.filter(x=>x.url.includes('/inquiries/')).length,0,'no inquiry before confirm');
  const old=async r=>r.fulfill({status:200,contentType:'application/json',body:JSON.stringify({service:'legacy API',endpoints:[]})});
  await page.route(endpoint,old);await f.getByRole('button',{name:'Enviar solicitud'}).click();await page.getByText('No pudimos confirmar el envío.',{exact:false}).waitFor();
  assert.equal(await page.getByText('Solicitud #',{exact:false}).count(),0,'legacy discovery no success');await page.unroute(endpoint,old);
  // 201 from an API that echoes quantity but drops or changes destination is
  // not success. Hold its response to verify controls stay locked in flight.
  let release,entered;
  const waitForRequest=new Promise(resolve=>{entered=resolve}),gate=new Promise(resolve=>{release=resolve});
  const wrong=async r=>{
   const payload=r.request().postDataJSON(),d=payload.moreUnits.deliveryIntent;
   entered();await gate;
   return r.fulfill({status:201,contentType:'application/json',body:JSON.stringify({inquiry:{id:9999,token:'DEMO-ACK-WRONG',moreUnits:{...payload.moreUnits,deliveryIntent:{...d,city:'DEMO ciudad distinta',quoteStatus:'pending'}}}})});
  };
  await page.route(endpoint,wrong);
  await f.getByRole('button',{name:'Enviar solicitud'}).click();await waitForRequest;
  assert(await f.getByLabel('Cantidad total de unidades',{exact:true}).isDisabled());
  assert(await f.getByRole('button',{name:'Aumentar cantidad'}).isDisabled());
  assert(await f.locator('[name=destinationCityPick]').isDisabled());
  assert(await f.locator('[name=variantId]').isDisabled());
  release();await page.getByText('No pudimos confirmar el envío.',{exact:false}).waitFor();await page.unroute(endpoint,wrong);
  assert(!await f.locator('[name=destinationCityPick]').isDisabled());
  assert(!await f.getByLabel('Cantidad total de unidades',{exact:true}).isDisabled());
  assert(await f.locator('[name=destinationCountryName]').isDisabled(),'keep irrelevant country field disabled after failure');
  assert.equal(await page.getByText('Solicitud #',{exact:false}).count(),0,'mismatched 201 is not success');
  assert(!(await page.evaluate(()=>JSON.stringify({...localStorage}))).includes('DEMO-ACK-WRONG'));
  await f.getByRole('button',{name:'Enviar solicitud'}).click();await page.getByText('Respuesta pendiente. No se hizo un pedido, cobro ni reserva.',{exact:false}).waitFor();
  const sent=posts.filter(x=>x.url.endsWith('/delivery-quote'));assert.equal(sent.length,3);assert(sent.every(x=>x.key===sent[0].key),'exact idempotency key across legacy and bad ACK');
  assert.deepEqual(sent[0].body,sent[1].body);assert.deepEqual(sent[1].body,sent[2].body);
  assert.deepEqual(sent[1].body.moreUnits.deliveryIntent,{kind:'delivery_quote',countryCode:'HN',countryName:'Honduras',region:'Cortés',city:'Puerto Cortés',preferredCarrier:'Paquetería DEMO',preferredMode:'CONSOLIDATED'});
  assert.equal(sent[1].body.countryCode,'US');
  await page.goto(base+'/#/requests');await page.getByText('Destino de entrega solicitado',{exact:false}).waitFor();await page.getByText('Puerto Cortés',{exact:false}).waitFor();await page.getByText('Envío por cotizar',{exact:false}).waitFor();await page.getByText('Modalidad preferida (sin confirmar): Consolidada',{exact:false}).waitFor();
  const storage=await page.evaluate(()=>JSON.stringify({local:{...localStorage},session:{...sessionStorage}}));assert(!storage.includes('Puerto Cortés')&&!storage.includes('destino@example.test')&&!storage.includes('Paquetería DEMO')&&!storage.includes('CONSOLIDATED'),'no destination/contact in browser storage');
  await page.setViewportSize({width:320,height:720});f=await fill('HN','US','Florida','Tallahassee');await f.getByRole('button',{name:'Enviar solicitud'}).click();await page.getByText('Respuesta pendiente. No se hizo un pedido, cobro ni reserva.',{exact:false}).waitFor();
  await page.goto(base+'/#/requests');await page.getByText('Tallahassee',{exact:false}).waitFor();await page.getByText('Modalidad preferida (sin confirmar): Exprés',{exact:false}).waitFor();
  assert(posts.every(x=>/\/api\/v1\/(inquiries\/more-units\/delivery-quote|events)$/.test(x.url)),'no order/payment/fulfillment POST');
  const telemetry=JSON.stringify(posts.filter(x=>x.url.endsWith('/events')));assert(!telemetry.includes('Puerto Cortés')&&!telemetry.includes('Paquetería DEMO')&&!telemetry.includes('CONSOLIDATED'),'no destination/carrier/mode in telemetry');
  console.log('PASS Chromium 320/390: quantity stepper and destination one form, independent contact/destination both directions, false legacy 200 + mismatched 201 fail closed, same key and body, controls locked/restored, pending quote, no destination in storage, no commerce POST.');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
