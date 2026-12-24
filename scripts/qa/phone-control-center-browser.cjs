const assert=require("node:assert/strict");
const {chromium,webkit}=require("playwright");
const origin="https://127.0.0.1:3024";
(async()=>{
 const kind=process.env.MR_QA_BROWSER||"webkit";
 const browser=await (kind==="chromium"?chromium:webkit).launch({headless:true,...(kind==="chromium"&&process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{})});
 try{
  const ctx=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,ignoreHTTPSErrors:true});
  const page=await ctx.newPage();
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  await page.goto(origin+"/login");
  await page.locator("[name=email]").fill(process.env.MR_QA_PHONE_EMAIL);
  await page.locator("[name=password]").fill(process.env.MR_QA_PHONE_PASSWORD);
  await page.locator("form[action='/login'] button").click();
  await page.waitForURL(origin+"/");
  const cookies=await ctx.cookies(origin);
  assert.ok(cookies.some(c=>c.name==="mrstaff"&&c.secure&&c.httpOnly),"Secure session cookie");
  await page.goto(origin+"/orders");
  await page.getByRole("link",{name:"Registrar pedido por teléfono"}).click();
  await page.getByLabel("Ubicación").selectOption(process.env.MR_QA_PHONE_LOC);
  await page.getByLabel("Nombre o SKU").fill("DEMO Phone Precio");
  await page.getByRole("button",{name:"Consultar disponibilidad"}).click();
  await page.getByLabel("Variante exacta").waitFor();
  for(const width of [320,390,1280]){
   await page.setViewportSize({width,height:844});
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+2),"horizontal overflow "+width);
   const rect=await page.getByLabel("Variante exacta").boundingBox();
   assert.ok(rect&&rect.width>0&&rect.x>=0&&rect.x+rect.width<=width+2,"variant selector visible "+width);
  }
  await page.setViewportSize({width:390,height:844});
  await page.getByLabel("Variante exacta").selectOption(process.env.MR_QA_PHONE_VARIANT+":3500");
  await page.getByLabel("Nombre del cliente").fill("DEMO Cliente móvil");
  await page.getByLabel("Teléfono",{exact:true}).fill("00000000");
  await page.getByRole("button",{name:"Revisar pedido"}).click();
  await page.getByRole("heading",{name:"Revisar antes de reservar"}).waitFor();
  assert.match(await page.locator("main").innerText(),/35\.00/);
  await page.getByRole("button",{name:"Confirmar reserva telefónica"}).click();
  await page.waitForURL(/\/orders\/phone\/receipt\/\d+$/);
  assert.match(await page.locator("main").innerText(),/PENDING_CONFIRMATION/);
  await page.reload();
  assert.match(await page.locator("main").innerText(),/35\.00/);
  await page.getByLabel("El cliente confirmó el pedido.").check();
  await page.getByRole("button",{name:"Confirmar pedido",exact:true}).click();
  await page.getByText("Cliente confirmó",{exact:false}).first().waitFor();
  assert.match(await page.locator("main").innerText(),/no vence automáticamente/);
  assert.equal(await page.getByRole("button",{name:"Cancelar y liberar reserva"}).count(),0);
  const receipt=page.url();
  assert.equal(await page.getByRole("button",{name:"Configurar retiro y efectivo"}).count(),0);
  const mgr=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,ignoreHTTPSErrors:true});
  const mp=await mgr.newPage();
  await mp.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  await mp.goto(origin+"/login");
  await mp.locator("[name=email]").fill(process.env.MR_QA_PHONE_ADMIN_EMAIL);
  await mp.locator("[name=password]").fill(process.env.MR_QA_PHONE_ADMIN_PASSWORD);
  await mp.locator("form[action='/login'] button").click();
  await mp.waitForURL(origin+"/");
  await mp.goto(receipt);
  await mp.getByLabel("El cliente acordó retirar en esta ubicación y pagar en efectivo.").check();
  await mp.getByRole("button",{name:"Configurar retiro y efectivo"}).click();
  await mp.getByText("Pendiente de recibir efectivo",{exact:false}).waitFor();
  await mp.getByLabel("Confirmo que inicia la preparación de la prenda.").check();
  await mp.getByRole("button",{name:"Iniciar preparación"}).click();
  await mp.getByLabel("Verifiqué la prenda reservada y está lista.").check();
  await mp.getByRole("button",{name:"Marcar listo para retirar"}).click();
  await mp.getByText("Listo para retirar",{exact:false}).waitFor();
  assert.equal(await mp.getByRole("button",{name:"Registrar retiro físico"}).count(),0);
  await page.reload();
  await page.getByLabel("Importe recibido en lempiras").fill("35.00");
  await page.getByLabel("Referencia de constancia").fill("DEMO móvil L35");
  await page.getByLabel("Recibí físicamente el importe indicado.").check();
  await page.getByRole("button",{name:"Registrar efectivo recibido"}).click();
  await page.getByText("Efectivo registrado",{exact:false}).waitFor();
  await mp.reload();
  await mp.getByLabel("Entregué la prenda al cliente y el pago está registrado.").check();
  await mp.getByRole("button",{name:"Registrar retiro físico"}).click();
  await mp.getByText("Retiro registrado",{exact:false}).waitFor();
  assert.match(await mp.locator("main").innerText(),/COMPLETED/);
  await mp.reload();
  assert.match(await mp.locator("main").innerText(),/Efectivo registrado/);
  for(const width of [320,390,1280]){
   await mp.setViewportSize({width,height:844});
   assert.ok(await mp.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+2),"pickup overflow "+width);
  }
  await mp.setViewportSize({width:1280,height:844});
  await mp.getByRole("link",{name:"Consulta de caja",exact:true}).click();
  await mp.getByLabel("Ubicación").selectOption(process.env.MR_QA_PHONE_LOC);
  await mp.getByRole("button",{name:"Consultar movimientos"}).click();
  await mp.getByRole("heading",{name:"Últimos 50 movimientos del día"}).waitFor();
  assert.match(await mp.locator("main").innerText(),/Entradas con constancia/);
  assert.match(await mp.locator("main").innerText(),/L 5\.00/);
  assert.match(await mp.locator("main").innerText(),/L 30\.00/);
  assert.match(await mp.locator("main").innerText(),/L 35\.00/);
  for(const width of [320,390,1280]){
   await mp.setViewportSize({width,height:844});
   assert.ok(await mp.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+2),"cash log overflow "+width);
  }
  await mp.setViewportSize({width:390,height:844});
  await mp.getByLabel("Efectivo inicial contado (L)").fill("100.00");
  await mp.getByLabel("Efectivo final contado (L)").fill("105.00");
  await mp.getByLabel("Otros movimientos netos declarados (L)").fill("0.00");
  await mp.getByLabel("Nota de revisión", {exact:false}).fill("DEMO arqueo navegador, reembolso registrado tarde");
  await mp.getByLabel("Confirmo que los conteos corresponden a la ubicación y fecha seleccionadas.").check();
  await mp.getByRole("button",{name:"Guardar constancia de revisión"}).click();
  await mp.getByText("DEMO arqueo navegador, reembolso registrado tarde",{exact:false}).waitFor();
  assert.match(await mp.locator("main").innerText(),/Diferencia: L 0\.00/);
  assert.match(await mp.locator("main").innerText(),/Requiere revisión/);
  await mp.reload();
  assert.equal(await mp.getByText("DEMO arqueo navegador, reembolso registrado tarde",{exact:false}).count(),1);
  for(const width of [320,390,1280]){
   await mp.setViewportSize({width,height:844});
   assert.ok(await mp.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+2),"cash count overflow "+width);
  }
  await page.goto(origin+"/orders/phone?locationId="+process.env.MR_QA_PHONE_LOC);
  const noShowLink="/orders/phone/receipt/"+process.env.MR_QA_NO_SHOW_ID;
  const readySection=page.locator("section").filter({has:page.getByRole("heading",{name:"Retiros listos sin efectivo registrado"})});
  await readySection.locator('a[href="'+noShowLink+'"]').click();
  await page.getByText("Prenda apartada sin efectivo registrado.",{exact:false}).waitFor();
  assert.equal(await page.getByRole("button",{name:"Cancelar retiro y liberar reserva"}).count(),0);
  await mp.goto(origin+noShowLink);
  await mp.getByText("Prenda apartada sin efectivo registrado.",{exact:false}).waitFor();
  for(const width of [320,390,1280]){
   await mp.setViewportSize({width,height:844});
   assert.ok(await mp.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+2),"no-show overflow "+width);
  }
  await mp.setViewportSize({width:390,height:844});
  await mp.getByLabel("Motivo",{exact:true}).fill("DEMO inasistencia en móvil");
  await mp.getByLabel("El cliente no retirará la prenda y no se recibió efectivo.").check();
  await mp.getByRole("button",{name:"Cancelar retiro y liberar reserva"}).click();
  await mp.getByText("Preparación: Cancelado",{exact:false}).waitFor();
  await mp.reload();
  assert.match(await mp.locator("main").innerText(),/CANCELLED/);
  await mp.goto(origin+"/orders/phone?locationId="+process.env.MR_QA_PHONE_LOC);
  const afterSection=mp.locator("section").filter({has:mp.getByRole("heading",{name:"Retiros listos sin efectivo registrado"})});
  assert.equal(await afterSection.locator('a[href="'+noShowLink+'"]').count(),0);
  console.log(kind+": registro telefónico, retiro, efectivo, recibo recargable, consulta de caja y constancia de arqueo e inasistencia sin efectivo; 320/390/1280 sin desbordamiento.");
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
