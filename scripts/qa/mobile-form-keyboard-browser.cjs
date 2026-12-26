const assert=require('node:assert/strict');
const {chromium,webkit}=require('playwright');
(async()=>{
 const e=process.env,base=e.MR_DEST_STOREFRONT,product=Number(e.MR_DEST_PRODUCT),variant=Number(e.MR_DEST_VARIANT);
 assert(base==='http://127.0.0.1:37922'&&product>0&&variant>0,'DEMO only');
 const engines=(e.MR_KEYBOARD_BROWSERS||'chromium,webkit').split(',');
 for(const kind of engines){
  assert(['chromium','webkit'].includes(kind));
  const browser=await (kind==='chromium'?chromium:webkit).launch({headless:true,...(kind==='chromium'&&e.MR_QA_CHROMIUM_PATH?{executablePath:e.MR_QA_CHROMIUM_PATH,args:['--no-sandbox','--disable-dev-shm-usage']}:{})});
  try{for(const width of [320,390]){
   const full=width===320?720:844,short=width===320?360:420;
   const page=await browser.newPage({viewport:{width,height:full},isMobile:true,hasTouch:true,deviceScaleFactor:2});
   const posts=[];page.on('request',r=>{if(r.method()==='POST')posts.push(r.url())});
   await page.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
   await page.goto(base+'/#/product/c'+product);await page.locator('[data-variant-id="'+variant+'"]').click();await page.getByRole('button',{name:'Solicitar más unidades',exact:true}).click();
   const form=page.locator('#moreUnitsForm');await form.waitFor();await page.waitForTimeout(100);
   const quantity=form.locator('[name=totalQuantity]'),name=form.locator('[name=name]');
   const style=()=>page.evaluate(()=>({header:getComputedStyle(document.querySelector('header')).position,nav:getComputedStyle(document.querySelector('.mobile-nav')).display,editing:document.documentElement.classList.contains('mr-form-editing')}));
   const before=await style();assert.equal(before.header,'sticky');assert.notEqual(before.nav,'none');
   for(const selector of ['[name=totalQuantity]','[name=name]','[name=contact]','[name=variantId]','[name=message]'])assert(Number.parseFloat(await form.locator(selector).evaluate(x=>getComputedStyle(x).fontSize))>=16,'iOS minimum '+selector);
   const meta=await page.locator('meta[name=viewport]').getAttribute('content');assert(!/user-scalable\s*=\s*no|maximum-scale\s*=\s*1(?:\.0)?(?:,|$)/i.test(meta||''),'pinch zoom not disabled');
   await quantity.fill('5');await page.waitForFunction(()=>document.documentElement.classList.contains('mr-form-editing'));
   assert.deepEqual(await style(),{header:'static',nav:'none',editing:true});
   await page.setViewportSize({width,height:short});
   await page.waitForFunction(()=>{const f=document.activeElement,r=f?.getBoundingClientRect(),v=window.visualViewport;return f?.id==='requestedQuantity'&&r.top>=-1&&r.bottom<=(v?.offsetTop||0)+(v?.height||innerHeight)+1});
   // A manual scroll while typing is not trapped or snapped back by a sticky bar.
   const prior=await page.evaluate(()=>window.scrollY);await page.evaluate(()=>window.scrollBy(0,180));await page.waitForTimeout(120);assert(await page.evaluate(()=>window.scrollY)>prior,'can scroll while reduced viewport/focus');
   assert.deepEqual(await style(),{header:'static',nav:'none',editing:true});assert.equal(await quantity.inputValue(),'5');
   // Restore viewport with input still focused, just as a closed virtual keyboard.
   await page.setViewportSize({width,height:full});await page.waitForFunction(()=>!document.documentElement.classList.contains('mr-form-editing'));
   assert.equal(await quantity.evaluate(x=>document.activeElement===x),true,'keyboard close simulated without blur');assert.equal((await style()).header,'sticky');assert.notEqual((await style()).nav,'none');
   await name.fill('Cliente ficticio DEMO');await page.waitForFunction(()=>document.documentElement.classList.contains('mr-form-editing'));
   const consent=form.locator('[name=contactConsent]');await consent.check();assert(await consent.isChecked(),'checkbox tap while text field loses focus is not swallowed');
   await page.waitForFunction(()=>!document.documentElement.classList.contains('mr-form-editing'));assert.notEqual((await style()).nav,'none');
   await name.focus();await page.waitForFunction(()=>document.documentElement.classList.contains('mr-form-editing'));await name.blur();await page.waitForFunction(()=>!document.documentElement.classList.contains('mr-form-editing'));assert.notEqual((await style()).nav,'none');
   await form.locator('[name=deliveryMode]').selectOption('delivery_quote');for(const selector of ['[name=destinationCountryCode]','[name=destinationRegion]','[name=destinationCity]','[name=preferredCarrier]','[name=preferredMode]'])assert(Number.parseFloat(await form.locator(selector).evaluate(x=>getComputedStyle(x).fontSize))>=16,'iOS minimum destination '+selector);
   await name.focus();await page.waitForFunction(()=>document.documentElement.classList.contains('mr-form-editing'));await page.evaluate(()=>location.hash='#/catalog');await page.waitForFunction(()=>!document.documentElement.classList.contains('mr-form-editing'));assert.equal((await style()).header,'sticky');assert.notEqual((await style()).nav,'none');
   assert(posts.every(url=>url.endsWith('/api/v1/events')),'no inquiry or commerce POST');await page.close();
  }console.log('PASS '+kind+' 320/390: input >=16px, pinch zoom allowed, reduced viewport focus and manual scroll, bars restore on keyboard-close/blur/route, no commerce POST.');}finally{await browser.close()}
 }
})().catch(e=>{console.error(e);process.exitCode=1});
