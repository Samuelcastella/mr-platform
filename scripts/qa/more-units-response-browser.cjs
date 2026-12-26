const assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{
 const e=process.env,store='http://127.0.0.1:37922',center='http://127.0.0.1:37923';
 const refs=JSON.parse(e.MR_REPLY_REFS||'[]');
 assert(refs.length===2 && e.ALLOW_DESTRUCTIVE_TEST_DB==='true');
 const browser=await chromium.launch({headless:true,...(e.MR_QA_CHROMIUM_PATH?{executablePath:e.MR_QA_CHROMIUM_PATH}:{}),args:['--no-sandbox']});
 try{
  const staff=await browser.newPage({viewport:{width:390,height:844}});
  await staff.goto(center+'/login');await staff.locator('input[name=email]').fill(e.MR_REPLY_EMAIL);await staff.locator('input[name=password]').fill(e.MR_REPLY_PASSWORD);
  await staff.locator('form button').first().click();await staff.waitForURL(center+'/**');
  const form=staff.locator('form[action="/inquiries/'+refs[0].id+'/more-units-response"]');
  await form.locator('[name=availability]').selectOption('confirmed');await form.locator('[name=quantity]').fill('3');
  await form.getByRole('button',{name:'Aumentar cantidad confirmada'}).click();assert.equal(await form.locator('[name=quantity]').inputValue(),'4');assert(await form.getByRole('button',{name:'Aumentar cantidad confirmada'}).isDisabled());
  await form.getByRole('button',{name:'Disminuir cantidad confirmada'}).click();assert.equal(await form.locator('[name=quantity]').inputValue(),'3');
  await form.locator('[name=priceCurrency]').selectOption('USD');await form.locator('[name=unitPrice]').fill('31,25');await form.getByRole('button',{name:'Aumentar precio un centavo'}).click();assert.equal(await form.locator('[name=unitPrice]').inputValue(),'31.26');
  await form.getByRole('button',{name:'Disminuir precio un centavo'}).click();assert.equal(await form.locator('[name=unitPrice]').inputValue(),'31.25');
  await form.locator('[name=readyDate]').fill('2030-01-15');await form.getByRole('button',{name:'Quitar fecha'}).click();assert.equal(await form.locator('[name=readyDate]').inputValue(),'');await form.locator('[name=readyDate]').fill('2030-01-15');
  await form.locator('[data-message-template]').selectOption('partial');assert.match(await form.locator('[name=message]').inputValue(),/3 de 4/);
  await form.locator('[data-message-template]').selectOption('other');assert.equal(await form.locator('[name=message]').inputValue(),'');
  await form.locator('[name=availability]').selectOption('unconfirmed');assert(await form.locator('[name=quantity]').isDisabled());assert(await form.locator('[name=unitPrice]').isDisabled());
  assert.equal(await form.evaluate(x=>new FormData(x).has('readyDate')),false);
  await form.locator('[name=availability]').selectOption('confirmed');assert.equal(await form.locator('[name=quantity]').inputValue(),'3');
  await form.locator('[name=message]').fill('Respuesta DEMO <literal>');await form.locator('[name=confirmed]').check();
  await form.getByRole('button',{name:'Registrar respuesta visible'}).click();
  await staff.getByText('Revisión 1 · Cantidad confirmada',{exact:false}).first().waitFor();
  const staffCard=staff.locator('form[action="/inquiries/'+refs[0].id+'/more-units-response"]').locator('..').locator('..');assert.match(await staffCard.innerText(),/Respuesta registrada/);assert(!/Respuesta pendiente/.test(await staffCard.innerText()));
  if(e.MR_REPLY_SCREENSHOTS==='1')await staff.locator('form[action="/inquiries/'+refs[0].id+'/more-units-response"]').locator('..').screenshot({path:'/tmp/mr-units-operator-demo.png'});
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await page.goto(store+'/#/');await page.evaluate(refs=>localStorage.mrInquiries=JSON.stringify(refs),refs);
  await page.goto(store+'/#/requests');await page.getByText('Cantidad confirmada: 3 de 4 unidades totales').waitFor();
  assert.match(await page.locator('#app').innerText(),/USD 31[.,]25/);assert.match(await page.locator('#app').innerText(),/USD 93[.,]75/);
  if(e.MR_REPLY_SCREENSHOTS==='1'){await page.waitForTimeout(4500);await page.setViewportSize({width:390,height:1050});await page.getByText('Cantidad confirmada: 3 de 4 unidades totales').locator('..').screenshot({path:'/tmp/mr-units-customer-demo.png'});}
  assert.match(await page.locator('#app').innerText(),/2030-01-15/);
  assert.match(await page.locator('#app').innerText(),/Respuesta DEMO <literal>/);
  assert(!await page.locator('#app literal').count());assert.match(await page.locator('#app').innerText(),/Disponibilidad sin confirmar/);
  const saved=await page.evaluate(()=>localStorage.mrInquiries);assert(!saved.includes('Respuesta DEMO'));assert(!saved.includes(e.MR_REPLY_EMAIL));
  await page.route('**/api/v1/inquiries/*',r=>r.fulfill({status:503,contentType:'application/json',body:'{}'}));
  await page.getByRole('button',{name:'Actualizar estados'}).click();await page.getByText('No pudimos verificar esta solicitud.',{exact:false}).first().waitFor();
  assert(!await page.getByText('Cantidad confirmada: 3 de 4 unidades totales').count());
  await page.unroute('**/api/v1/inquiries/*');
  await page.getByRole('button',{name:'Actualizar estados'}).click();await page.getByText('Cantidad confirmada: 3 de 4 unidades totales').waitFor();
  await page.evaluate(()=>{const refs=JSON.parse(localStorage.mrInquiries);refs[0].token=crypto.randomUUID();localStorage.mrInquiries=JSON.stringify(refs);render()});
  assert(!await page.getByText('Cantidad confirmada: 3 de 4 unidades totales').count(),'changed token invalidates cached response before refresh');
  await page.evaluate(refs=>{localStorage.mrInquiries=JSON.stringify(refs);render()},refs);
  let release;const held=new Promise(r=>release=r);
  await page.route('**/api/v1/inquiries/*',async r=>{await held;return r.continue()});
  await page.getByRole('button',{name:'Actualizar estados'}).click();await page.getByText('Consultando solicitud…').first().waitFor();
  assert(!await page.getByText('Cantidad confirmada: 3 de 4 unidades totales').count(),'refresh hides previously verified response until confirmed');
  release();await page.getByText('Cantidad confirmada: 3 de 4 unidades totales').waitFor();await page.unroute('**/api/v1/inquiries/*');

  await page.route('**/api/v1/inquiries/*',r=>{const id=Number(new URL(r.request().url()).pathname.split('/').at(-1));return r.fulfill({status:200,contentType:'application/json',body:JSON.stringify({inquiry:{id,kind:'product_request',status:'new'}})})});
  await page.getByRole('button',{name:'Actualizar estados'}).click();await page.getByText('Respuesta de cantidad por consultar.').first().waitFor();
  console.log('PASS mobile Control Center manual partial response, public token tracking, old API, failed refresh, escaped text, no contact or response persisted');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
