const assert=require("node:assert/strict");
const {chromium,webkit}=require("playwright");
const origin="http://127.0.0.1:37892";
(async()=>{
 const kind=process.env.MR_QA_BROWSER||"webkit";
 const b=await (kind==="chromium"?chromium:webkit).launch({headless:true,...(kind==="chromium"&&process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{})});
 try{
  const p=await b.newPage({viewport:{width:390,height:844},hasTouch:true});
  p.setDefaultTimeout(12000);
  const ref=JSON.parse(process.env.MR_BROWSER_REF);
  let lost=false;
  await p.route("**/*",async route=>{
    const u=new URL(route.request().url());if(u.origin!==origin)return route.abort();
    if(!lost&&route.request().method()==="POST"&&u.pathname.endsWith("/cancellation-review")){
      const committed=await route.fetch();assert.equal(committed.status(),201);lost=true;return route.abort();
    }
    return route.continue();
  });
  await p.addInitScript(r=>{if(!localStorage.mrOrderRefs)localStorage.mrOrderRefs=JSON.stringify([r])},ref);
  await p.goto(origin+"/#/orders");
  const card=p.locator(".order-card");
  await card.getByText("DEMO cancelación móvil",{exact:true}).waitFor();
  await card.getByText("Talla 10 · Color Negro",{exact:true}).waitFor();
  await card.getByText("Cantidad: 1",{exact:true}).waitFor();
  assert.match(await card.innerText(),/Precio unitario: [^\n]*30/);
  assert.match(await card.innerText(),/Total del pedido[\s\S]*30/);
  await card.getByText("Sede registrada:",{exact:true}).waitFor();
  assert.match(await card.innerText(),/Puerto Cortés/);
  await card.getByText("Foto actual",{exact:true}).waitFor();
  assert.equal(await card.locator("img[alt='Foto actual del producto']").count(),1);
  await p.waitForFunction(()=>document.querySelector(".order-detail-line img")?.naturalWidth>0);
  assert(!((await card.innerHTML()).includes(ref.token)));
  assert(!((await card.innerText()).includes("999")));
  for(const width of [320,390,1280]){
    await p.setViewportSize({width,height:844});
    assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),"order overflow "+width);
  }
  await p.setViewportSize({width:390,height:844});
  await p.getByRole("link",{name:"Solicitar cancelación"}).click();
  await p.getByText("DEMO cancelación móvil",{exact:true}).waitFor();
  await p.getByLabel("Motivo",{exact:true}).selectOption("CANNOT_PICK_UP");
  for(const width of [320,390,1280]){
   await p.setViewportSize({width,height:844});
   assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),"overflow "+width);
  }
  await p.setViewportSize({width:390,height:844});
  await p.locator("#cancelConfirmed").check();
  await p.getByRole("button",{name:"Enviar solicitud de cancelación"}).click();
  await p.getByText("Solicitud recibida",{exact:true}).waitFor();
  assert(lost,"lost response injected after actual commit");
  await p.reload();
  await p.getByText("Solicitud recibida",{exact:true}).waitFor();
  assert(!(await p.locator("#app").innerHTML()).includes(ref.token));
  await p.getByRole("button",{name:"Volver a mis pedidos"}).click();
  await p.getByText("Revisión de cancelación activa. No vayas a retirar la prenda hasta conocer el resultado.").waitFor();
  await p.getByRole("link",{name:"Consultar cancelación"}).click();
  await p.getByText("Solicitud recibida",{exact:true}).waitFor();
  await p.getByRole("button",{name:"Actualizar estado"}).waitFor();
  assert(!(await p.getByRole("button",{name:"Retirar mi solicitud"}).isVisible()));
  await p.getByText("¿Quieres mantener el pedido?",{exact:true}).click();
  await p.locator("#cancelConfirmed").check();
  await p.getByRole("button",{name:"Retirar mi solicitud"}).click();
  await p.getByText("Solicitud retirada",{exact:true}).waitFor();
  await p.reload();
  await p.getByText("Solicitud retirada",{exact:true}).waitFor();
  console.log(kind+": solicitud móvil desde pedidos, respuesta perdida tras commit, recarga, aviso de pausa, retiro voluntario y 320/390/1280 sin desbordamiento");
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
