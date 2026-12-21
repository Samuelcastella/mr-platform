const assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{
 const exe=process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
 const b=await chromium.launch({...(exe?{executablePath:exe}:{}),headless:true});
 try {
  for(const width of [320,390,1280]){
   const p=await b.newPage({viewport:{width,height:844}});
   let ref=JSON.parse(process.env.MR_BROWSER_REF);
   await p.route("**/*",route=>{const url=new URL(route.request().url());return url.origin==="http://127.0.0.1:37892"?route.continue():route.abort()});
   await p.addInitScript(r=>{if(!localStorage.mrOrderRefs)localStorage.mrOrderRefs=JSON.stringify([r])},ref);
   await p.goto('http://127.0.0.1:37892/#/orders');
   await p.getByText(/Pago: Efectivo · Reembolsado/).waitFor();
   await p.getByRole('link',{name:'Devoluciones y cambios'}).click();
   await p.getByText('Reembolso registrado en efectivo',{exact:true}).first().waitFor();
   assert.equal(await p.getByText('Reembolso registrado en efectivo',{exact:true}).count(),2);
   assert.equal(await p.getByText(/Reembolso registrado L\s30/).count(),2);
   assert.equal(await p.getByText(/Fecha informada de entrega del dinero:/).count(),2);
   assert.ok(!(await p.locator('#app').innerText()).includes('DEMO-RC-'));
   assert.ok(!(await p.locator('#app').innerHTML()).includes(ref.token));
   await p.reload();
   await p.getByText('Reembolso registrado en efectivo',{exact:true}).first().waitFor();
   assert.equal(await p.getByText('Reembolso registrado en efectivo',{exact:true}).count(),2);
   const dimensions=await p.evaluate(()=>({width:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth}));
   assert.ok(dimensions.scrollWidth<=dimensions.width+2,'horizontal overflow '+JSON.stringify(dimensions));
   console.log('Browser '+width+' px: cliente muestra dos reintegros de L30, fechas, efectivo y estado pagado/reembolsado real; sin datos del recibo interno.');
   await p.close();
  }
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
