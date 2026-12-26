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
   await page.goto(base+'/#/product/c'+product);
   const menu=page.locator('#mobileMenuToggle'),topMenu=page.locator('#topMenu'),bottomNav=page.locator('.mobile-nav');
   await menu.waitFor({state:'visible'});assert.equal(await menu.getAttribute('aria-expanded'),'false');assert(!await topMenu.isVisible());
   const collapsed=await page.locator('header').boundingBox();assert(collapsed.height<=72,'compact header '+collapsed.height);
   assert.deepEqual(await bottomNav.locator('a').evaluateAll(a=>a.map(x=>x.getAttribute('href'))),['#/','#/catalog','#/brand','#/account','#/cart']);
   assert(await bottomNav.locator('a').first().evaluate(x=>x.getBoundingClientRect().height)>=44);
   assert(await page.locator('#searchInput').evaluate(x=>parseFloat(getComputedStyle(x).fontSize))>=16);
   await menu.click();assert.equal(await menu.getAttribute('aria-expanded'),'true');assert(await topMenu.isVisible());
   assert.deepEqual(await topMenu.locator('a').evaluateAll(a=>a.map(x=>x.getAttribute('href'))),['#/','#/catalog','#/brand','#/orders','#/connect']);
   assert(await page.locator('header').evaluate(x=>x.getBoundingClientRect().height)>collapsed.height);
   await page.keyboard.press('Escape');assert(!await topMenu.isVisible());assert.equal(await menu.getAttribute('aria-expanded'),'false');
   await menu.click();await topMenu.locator('a[href="#/connect"]').click();await page.waitForURL('**/#/connect');assert(!await topMenu.isVisible());
   await page.goto(base+'/#/product/c'+product);
   await page.locator('[data-variant-id="'+variant+'"]').click();await page.getByRole('button',{name:'Solicitar más unidades',exact:true}).click();
   const form=page.locator('#moreUnitsForm');await form.waitFor();await page.waitForTimeout(100);
   const quantity=form.locator('[name=totalQuantity]'),name=form.locator('[name=name]');
   const style=()=>page.evaluate(()=>({header:getComputedStyle(document.querySelector('header')).position,nav:getComputedStyle(document.querySelector('.mobile-nav')).position,display:getComputedStyle(document.querySelector('.mobile-nav')).display,toast:getComputedStyle(document.querySelector('.status')).position,flow:document.documentElement.classList.contains('mr-inquiry-flow'),editing:document.documentElement.classList.contains('mr-form-editing')}));
   const inline={header:'static',nav:'static',display:'grid',toast:'static',flow:true,editing:false};
   assert.deepEqual(await style(),inline,'no overlay even before focus');
   for(const selector of ['[name=totalQuantity]','[name=name]','[name=contact]','[name=variantId]','[name=message]'])assert(Number.parseFloat(await form.locator(selector).evaluate(x=>getComputedStyle(x).fontSize))>=16,'iOS minimum '+selector);
   const meta=await page.locator('meta[name=viewport]').getAttribute('content');assert(!/user-scalable\s*=\s*no|maximum-scale\s*=\s*1(?:\.0)?(?:,|$)/i.test(meta||''),'pinch zoom not disabled');
   await quantity.fill('5');assert.deepEqual(await style(),inline);
   await page.setViewportSize({width,height:short});
   await page.waitForFunction(()=>document.activeElement?.id==='requestedQuantity');
   // Native scrolling is deliberately left to the user/UA. Simulate moving to the input.
   await quantity.scrollIntoViewIfNeeded();
   // Resize/focus reveal can schedule scrollIntoView and a compositor scroll
   // after the field first becomes visible. Wait for stable geometry in frames,
   // not just one rectangle or a fixed 120ms assumption (WebKit CI regression).
   const travel=await page.evaluate(async()=>{
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const sample=()=>({y:window.scrollY,h:visualViewport?.height||innerHeight,top:visualViewport?.offsetTop||0,max:document.scrollingElement.scrollHeight-document.scrollingElement.clientHeight});
    let prior=sample(),stable=0;const deadline=performance.now()+2000;
    while(stable<5&&performance.now()<deadline){await frame();const now=sample();stable=Object.keys(prior).every(k=>Math.abs(prior[k]-now[k])<1)?stable+1:0;prior=now}
    if(stable<5)throw Error('viewport did not stabilize before manual scroll: '+JSON.stringify(prior));
    const direction=prior.max-prior.y>=180?1:-1;
    const room=direction===1?prior.max-prior.y:prior.y;
    if(room<180)throw Error('fixture has insufficient manual scroll room: '+JSON.stringify(prior));
    const target=prior.y+direction*180;
    window.scrollTo({top:target,behavior:'instant'});
    const movementDeadline=performance.now()+2000;
    let after=sample();while(Math.abs(after.y-target)>2&&performance.now()<movementDeadline){await frame();after=sample()}
    // Detect later snapback, including delayed focus/resize callbacks.
    let minTravel=direction*(after.y-prior.y);const holdUntil=performance.now()+350;
    while(performance.now()<holdUntil){await frame();minTravel=Math.min(minTravel,direction*(sample().y-prior.y))}
    return {prior,after:sample(),target,room,minTravel,direction};
   });
   console.log('SCROLL '+kind+' '+width+' '+JSON.stringify(travel));
   assert(Math.abs(travel.after.y-travel.target)<=2,'can scroll full 180px while reduced viewport/focus');
   assert(travel.minTravel>=178,'manual scroll persists without snapping back');
   assert.deepEqual(await style(),inline);assert.equal(await quantity.inputValue(),'5');
   const order=await page.evaluate(()=>{const main=document.querySelector('#app').getBoundingClientRect(),nav=document.querySelector('.mobile-nav').getBoundingClientRect();return nav.top>=main.bottom-1});assert(order,'nav follows form in document flow');
   // Restore viewport with input still focused, just as a closed virtual keyboard.
   await page.setViewportSize({width,height:full});
   assert.equal(await quantity.evaluate(x=>document.activeElement===x),true,'keyboard close simulated without blur');assert.deepEqual(await style(),inline,'bars never restore while on inquiry route');
   await name.fill('Cliente ficticio DEMO');assert.deepEqual(await style(),inline);
   const consent=form.locator('[name=contactConsent]');await consent.check();assert(await consent.isChecked(),'checkbox tap while text field loses focus is not swallowed');
   assert.deepEqual(await style(),inline);
   await name.focus();assert.deepEqual(await style(),inline);await name.blur();assert.deepEqual(await style(),inline);
   await form.locator('[name=deliveryMode]').selectOption('delivery_quote');for(const selector of ['[name=destinationCountryCode]','[name=destinationRegion]','[name=destinationCity]','[name=preferredCarrierPick]','[name=preferredMode]'])assert(Number.parseFloat(await form.locator(selector).evaluate(x=>getComputedStyle(x).fontSize))>=16,'iOS minimum destination '+selector);
   await name.focus();assert.deepEqual(await style(),inline);await page.evaluate(()=>location.hash='#/catalog');await page.waitForFunction(()=>!document.documentElement.classList.contains('mr-inquiry-flow'));assert.equal((await style()).header,'sticky');assert.equal((await style()).nav,'fixed');
   assert(posts.every(url=>url.endsWith('/api/v1/events')),'no inquiry or commerce POST');await page.close();
  }console.log('PASS '+kind+' 320/390: input >=16px, pinch zoom allowed, reduced viewport focus and manual scroll, bars in flow through focus/blur/resize; normal nav restored only leaving route, no commerce POST.');}finally{await browser.close()}
 }
})().catch(e=>{console.error(e);process.exitCode=1});
