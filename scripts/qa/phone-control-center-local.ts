import { SQL } from "bun";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
if (Bun.env.PGHOST!=="127.0.0.1"||Bun.env.PGPORT!=="55678"||Bun.env.PGDATABASE!=="mr_retiro_demo"||Bun.env.PGUSER!=="mr_demo"||Bun.env.API_BASE_URL!=="http://127.0.0.1:37891"||Bun.env.ALLOW_DESTRUCTIVE_TEST_DB!=="true"||Bun.env.DATABASE_URL||Bun.env.FINANCING_DATABASE_URL||Bun.env.RAILWAY_ENVIRONMENT_ID) throw new Error("DEMO only");
const db=new SQL({hostname:"127.0.0.1",port:55678,username:"mr_demo",password:Bun.env.PGPASSWORD!,database:"mr_retiro_demo",tls:false});
const apiBase=Bun.env.API_BASE_URL!,center="http://127.0.0.1:3023";
let checks=0;
function ok(condition:unknown,message:string){if(!condition)throw new Error(message);checks++;console.log("ok",message);}
const id=(r:any)=>Number(r[0].id);
const suffix=crypto.randomUUID();
const locA=id(await db`INSERT INTO locations(name,country_code,type,active) VALUES('DEMO Phone A','HN','store',TRUE) RETURNING id`);
const locB=id(await db`INSERT INTO locations(name,country_code,type,active) VALUES('DEMO Phone B','HN','store',TRUE) RETURNING id`);
async function variant(name:string,loc:number){
 const product=id(await db`INSERT INTO products(name,slug,status) VALUES(${name},${name+suffix},'active') RETURNING id`);
 const v=id(await db`INSERT INTO product_variants(product_id,sku,size,color,price,currency,active) VALUES(${product},${name+suffix},'10','Negro',30,'HNL',TRUE) RETURNING id`);
 await db`INSERT INTO inventory(variant_id,location_id,quantity,reserved) VALUES(${v},${loc},1,0)`;
 return v;
}
const vA=await variant("DEMO Phone Jean A",locA),vB=await variant("DEMO Phone Jean B",locB),vPrice=await variant("DEMO Phone Precio",locA),vExpire=await variant("DEMO Phone Vence",locA),vLinked=await variant("DEMO Phone Checkout",locA),vLegacy=await variant("DEMO Phone Histórico",locA),vPickup=await variant("DEMO Phone Retiro",locA),vCancel=await variant("DEMO Phone Retiro cancelado",locA),vAtomic=await variant("DEMO Phone Retiro rollback",locA),vHistorical=await variant("DEMO Caja histórico",locA),vTransfer=await variant("DEMO Caja transferencia",locA),vMissing=await variant("DEMO Caja sin evento",locA);
async function staff(role:string,location:number|null){
 const email=role.toLowerCase()+suffix+"@example.test",password="QA-"+crypto.randomUUID()+"-9x!";
 const hash=await Bun.password.hash(password,{algorithm:"argon2id"});
 const uid=id(await db`INSERT INTO staff_users(email_normalized,display_name,password_hash,status,email_verified_at) VALUES(${email},'DEMO Phone staff',${hash},'ACTIVE',NOW()) RETURNING id`);
 const rid=id(await db`SELECT id FROM roles WHERE code=${role}`);
 await db`INSERT INTO user_role_assignments(user_id,role_id,scope_type,scope_location_id) VALUES(${uid},${rid},${location===null?"GLOBAL":"LOCATION"},${location})`;
 return {uid,email,password};
}
const cashier=await staff("CASHIER",locA),admin=await staff("ADMIN",null), viewer=await staff("INVENTORY_OPERATOR",locA),analyst=await staff("ANALYST",locA);
const child=Bun.spawn({cmd:["bun","--no-env-file","run","services/control-center/index.ts"],env:{...Bun.env,PORT:"3023",CATALOG_API_URL:apiBase},stdout:"ignore",stderr:"inherit"});
const cf=async(path:string,jar:string,body?:URLSearchParams)=>fetch(center+path,{method:body?"POST":"GET",headers:{cookie:jar},body,redirect:"manual"});
async function centerLogin(u:any){
 const r=await cf("/login","",new URLSearchParams({email:u.email,password:u.password}));
 ok(r.status===303,"sesión individual en Control Center");
 const jar=r.headers.getSetCookie().map(x=>x.split(";")[0]).join("; ");
 const csrf=jar.match(/mrcc_csrf=([^;]+)/)?.[1]||"";
 const cookie=jar.match(/mrstaff=([^;]+)/)?.[0]||"";
 ok(Boolean(csrf&&cookie),"cookies de sesión y CSRF");
 return {jar,csrf,cookie};
}
async function request(path:string,s:any,body?:any,key=crypto.randomUUID(),csrf=true,method="POST"){
 const r=await fetch(apiBase+path,{method:body===undefined?"GET":method,headers:{cookie:s?.cookie||"","content-type":"application/json","idempotency-key":key,...(csrf&&s?{"x-csrf-token":s.csrf}:{})},body:body===undefined?undefined:JSON.stringify(body)});
 return {status:r.status,data:await r.json()};
}
function hidden(html:string){const params=new URLSearchParams();for(const m of html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g))params.set(m[1],m[2]);return params;}
function payload(v:number,loc=locA,price=3000){return {locationId:loc,expectedPriceMinor:price,items:[{variantId:v,quantity:1}],customer:{name:"DEMO Cliente",phone:"00000000"}};}
const publicPath="/v1/orders",path="/v1/internal/orders/phone";
try{
 for(let i=0;i<60;i++){try{if((await fetch(center+"/ready")).ok)break;}catch{}await Bun.sleep(100);}
 const s=await centerLogin(cashier),a=await centerLogin(admin),v=await centerLogin(viewer),anal=await centerLogin(analyst);
 ok((await (await cf("/orders",s.jar)).text()).includes("Registrar pedido por teléfono"),"cajero acotado puede acceder desde Pedidos");
 const options=await request("/v1/internal/orders/phone-options?locationId="+locA,s);
 ok(options.status===200&&options.data.locations.length===1&&Number(options.data.locations[0].id)===locA,"solo ubicación asignada");
 ok(options.data.variants.some((x:any)=>Number(x.id)===vA)&&!options.data.variants.some((x:any)=>Number(x.id)===vB),"variantes y existencia por ubicación");
 ok((await request("/v1/internal/orders/phone-options?locationId="+locB,s)).status===403,"otra ubicación no visible");
 ok((await request(path,s,payload(vB,locB))).status===403,"no reserva otra ubicación");
 ok((await request(path,v,payload(vA))).status===403,"rol inventario no reserva");
 ok((await request(path,null,payload(vA))).status===401,"sin sesión no reserva");
 ok((await request(path,s,payload(vA),crypto.randomUUID(),false)).status===403,"API exige CSRF");
 const page=await (await cf("/orders/phone?locationId="+locA+"&q=DEMO+Phone+Jean+A",s.jar)).text();
 ok(page.includes("DEMO Phone Jean A")&&!page.includes("DEMO Phone Jean B")&&page.includes("Revisar pedido"),"busca por nombre y muestra variante");
 const review=await cf("/orders/phone/review",s.jar,new URLSearchParams({csrf:s.csrf,locationId:String(locA),q:"DEMO Phone Jean A",variant:vA+":3000",quantity:"1",name:"DEMO Cliente",phone:"00000000"}));
 const reviewHtml=await review.text(), form=hidden(reviewHtml);
 ok(review.status===200&&reviewHtml.includes("Confirmar reserva telefónica")&&reviewHtml.includes("30.00")&&form.has("key"),"revisión real con subtotal y clave");
 ok(Number((await db`SELECT reserved FROM inventory WHERE variant_id=${vA} AND location_id=${locA}`)[0].reserved)===0,"revisión no reserva");
 const badCsrf=new URLSearchParams(form);badCsrf.set("csrf","invalid");
 ok((await cf("/orders/phone/confirm",s.jar,badCsrf)).status===403,"panel exige CSRF");
 const submits=await Promise.all([cf("/orders/phone/confirm",s.jar,form),cf("/orders/phone/confirm",s.jar,form)]);
 ok(submits.every(x=>x.status===303)&&submits[0].headers.get("location")===submits[1].headers.get("location"),"doble confirmación simultánea devuelve mismo pedido");
 const receiptPath=submits[0].headers.get("location")!,orderId=Number(receiptPath.split("/").at(-1));
 const receipt=await (await cf(receiptPath,s.jar)).text();
 ok(receipt.includes("PENDING_CONFIRMATION")&&receipt.includes("Vencimiento")&&receipt.includes("30.00"),"recibo muestra estado, subtotal y vencimiento");
 ok((await cf(receiptPath,v.jar)).status===404,"sin orders.read no accede al recibo");
 const rows=await db`SELECT id,channel,status,grand_total_minor,public_token FROM orders WHERE id=${orderId}`;
 ok(rows.length===1&&rows[0].channel==="PHONE"&&rows[0].status==="PENDING_CONFIRMATION"&&Number(rows[0].grand_total_minor)===3000&&!receipt.includes(rows[0].public_token),"pedido histórico correcto sin exponer token");
 ok(Number((await db`SELECT count(*) AS n FROM orders WHERE idempotency_key=${"staff-phone:"+cashier.uid+":"+form.get("key")}`)[0].n)===1,"una orden por referencia de actor");
 ok(Number((await db`SELECT count(*) AS n FROM audit_events WHERE action='order.phone_created' AND actor_user_id=${cashier.uid} AND resource_id=${String(orderId)}`)[0].n)===1,"auditoría única de actor");
 ok((await db`SELECT actor FROM order_status_history WHERE order_id=${orderId}`)[0].actor==="staff:"+cashier.uid,"historial identifica al staff");
 ok(Number((await db`SELECT reserved FROM inventory WHERE variant_id=${vA} AND location_id=${locA}`)[0].reserved)===1,"reserva exacta de última pieza");
 ok(Number((await db`SELECT count(*) AS n FROM payments WHERE order_id=${orderId}`)[0].n)===0,"sin cobro ni pago creado");
 ok(Number((await db`SELECT count(*) AS n FROM inventory_movements WHERE variant_id=${vA} AND movement_type='SALE'`)[0].n)===0,"sin movimiento SALE");
 const web={channel:"WEB",locationId:locA,items:[{variantId:vA,quantity:1}]};
 ok((await request(publicPath,null,web)).status===409,"WEB no puede reservar pieza telefónica");
 ok((await request(publicPath,null,web,"staff-phone:"+cashier.uid+":"+form.get("key"))).status===400,"ruta pública no puede reutilizar clave staff");
 ok((await request(path,s,{...payload(vA),customer:{name:"Otro",phone:"00000000"}},form.get("key")!)).status===409,"misma clave con cambios se rechaza");
 await db`UPDATE product_variants SET price=35 WHERE id=${vPrice}`;
 ok((await request(path,s,payload(vPrice))).data.error==="price_changed","precio anterior rechazado dentro de la transacción");
 ok(Number((await db`SELECT reserved FROM inventory WHERE variant_id=${vPrice} AND location_id=${locA}`)[0].reserved)===0,"precio cambiado no reserva");
 const statusPath=path+"/"+orderId;
 const change=(target:string,reason="")=>({status:target,reason,confirmed:true});
 const patch=(id:number,actor:any,body:any,csrf=true)=>request(path+"/"+id,actor,body,crypto.randomUUID(),csrf,"PATCH");
 ok(receipt.includes("Confirmar pedido")&&!receipt.includes("Cancelar y liberar reserva"),"cajero puede confirmar pero no cancelar");
 ok((await request(statusPath,s)).data.order.token===undefined,"detalle PHONE no expone token");
 ok((await patch(orderId,s,change("CANCELLED","DEMO"))).status===403,"cajero no cancela mediante API");
 ok((await patch(orderId,s,change("CONFIRMED"),false)).status===403,"cambio exige CSRF");
 ok((await patch(orderId,s,{status:"CONFIRMED"})).status===400,"confirmación explícita requerida");
 ok((await cf(receiptPath+"/status",s.jar,new URLSearchParams({csrf:s.csrf,status:"CONFIRMED"}))).status===403,"panel exige aceptación manual");
 const confirmForm=new URLSearchParams({csrf:s.csrf,status:"CONFIRMED",confirmed:"yes"});
 const confirmed=await Promise.all([cf(receiptPath+"/status",s.jar,confirmForm),cf(receiptPath+"/status",s.jar,confirmForm)]);
 ok(confirmed.every(x=>x.status===303),"doble confirmación de cliente no duplica transición");
 const confirmedReceipt=await (await cf(receiptPath,s.jar)).text();
 ok(confirmedReceipt.includes("Cliente confirmó")&&confirmedReceipt.includes("no vence automáticamente")&&!confirmedReceipt.includes("Confirmar pedido"),"recibo distingue cliente confirmado sin pago");
 const invConfirmed=(await db`SELECT quantity,reserved FROM inventory WHERE variant_id=${vA} AND location_id=${locA}`)[0];
 ok(Number(invConfirmed.quantity)===1&&Number(invConfirmed.reserved)===1,"confirmar mantiene cantidad física y reserva");
 ok((await db`SELECT expires_at FROM inventory_reservations WHERE order_id=${orderId}`)[0].expires_at===null,"confirmada no expira automáticamente");
 ok(Number((await db`SELECT count(*) AS n FROM audit_events WHERE action='order.phone_status_changed' AND resource_id=${String(orderId)}`)[0].n)===1,"confirmación auditada una sola vez");
 ok((await request(publicPath,null,web)).status===409,"WEB sigue bloqueado tras confirmación");
 const adminReceipt=await (await cf(receiptPath,a.jar)).text();
 ok(adminReceipt.includes("Cancelar y liberar reserva"),"admin puede cancelar confirmada");
 ok((await patch(orderId,a,change("CANCELLED"))).status===400,"cancelación exige motivo");
 const cancelForm=new URLSearchParams({csrf:a.csrf,status:"CANCELLED",reason:"DEMO cliente no concretó",confirmed:"yes"});
 const cancels=await Promise.all([cf(receiptPath+"/status",a.jar,cancelForm),cf(receiptPath+"/status",a.jar,cancelForm)]);
 ok(cancels.every(x=>x.status===303),"cancelación doble responde al mismo pedido");
 ok(Number((await db`SELECT count(*) AS n FROM audit_events WHERE action='order.phone_status_changed' AND resource_id=${String(orderId)}`)[0].n)===2,"una auditoría de confirmar y una de cancelar");
 ok(Number((await db`SELECT count(*) AS n FROM payments WHERE order_id=${orderId}`)[0].n)===0&&Number((await db`SELECT count(*) AS n FROM fulfillments WHERE order_id=${orderId}`)[0].n)===0,"sin pagos ni entregas asociados");
 ok(Number((await db`SELECT count(*) AS n FROM inventory_movements WHERE variant_id=${vA} AND movement_type='SALE'`)[0].n)===0,"sin SALE después de confirmar o cancelar");
 ok(Number((await db`SELECT reserved FROM inventory WHERE variant_id=${vA} AND location_id=${locA}`)[0].reserved)===0,"cancelación devuelve pieza");
 ok((await request(publicPath,null,web)).status===201,"WEB vuelve a reservar tras cancelar");
 const listing=await (await cf("/orders/phone?locationId="+locA,s.jar)).text();
 ok(listing.includes(receiptPath)&&listing.includes("CANCELLED"),"historial permite recuperar referencia");
 const exp=(await request(path,s,payload(vExpire))).data.order;
 await db`UPDATE inventory_reservations SET expires_at=NOW()-INTERVAL '1 minute' WHERE order_id=${exp.id}`;
 ok(!(await request(path+"/"+exp.id,s)).data.canConfirm,"API no ofrece confirmar una reserva vencida");
 const expireResult=await patch(exp.id,s,change("CONFIRMED"));
 ok(expireResult.status===409,"reserva vencida no se confirma aunque worker no haya ejecutado");
 const expired=(await db`SELECT status,cancellation_reason FROM orders WHERE id=${exp.id}`)[0];
 ok(expired.status==="CANCELLED"&&expired.cancellation_reason==="reservation_expired","vencida cancelada por sistema");
 ok(Number((await db`SELECT reserved FROM inventory WHERE variant_id=${vExpire} AND location_id=${locA}`)[0].reserved)===0,"vencida libera inventario");
 ok((await patch(exp.id,s,change("CONFIRMED"))).status===409,"reintentar no revive reserva vencida");
 const bOrder=(await request(path,a,payload(vB,locB))).data.order;
 ok((await patch(bOrder.id,s,change("CONFIRMED"))).status===403,"otra ubicación no puede confirmar");
 const linked=(await request(path,s,payload(vLinked))).data.order;
 const token=(await db`SELECT public_token FROM orders WHERE id=${linked.id}`)[0].public_token;
 const checkout=await request("/v1/checkouts",null,{orderId:linked.id,orderToken:token,paymentMethod:"CASH"});
 ok(checkout.status===201,"fixture con checkout PENDING vinculado, no cobrado");
 const linkedDetail=await request(path+"/"+linked.id,a);
 ok(linkedDetail.data.linkedWorkflow&&!linkedDetail.data.canConfirm&&!linkedDetail.data.canCancel,"oculta acciones rápidas con checkout vinculado");
 ok((await patch(linked.id,a,change("CANCELLED","DEMO"))).status===409,"no cancela flujo de checkout por esta ruta");
 const legacy=await request(publicPath,null,{channel:"PHONE",locationId:locA,items:[{variantId:vLegacy,quantity:1}]});
 ok(legacy.status===201,"canal PHONE histórico compatible");
 ok((await patch(legacy.data.order.id,a,change("CONFIRMED"))).status===409,"no gestiona pedido PHONE histórico por vía rápida");
 await db`UPDATE inventory_reservations SET expires_at=NOW()-INTERVAL '1 minute' WHERE order_id=${legacy.data.order.id}`;
 const legacyConfirm=await fetch(apiBase+"/v1/orders/"+legacy.data.order.id+"/confirm?token="+encodeURIComponent(legacy.data.order.token),{method:"POST"});
 ok(legacyConfirm.status===409,"API pública tampoco confirma reserva vencida");
 ok(Number((await db`SELECT reserved FROM inventory WHERE variant_id=${vLegacy} AND location_id=${locA}`)[0].reserved)===0,"API pública libera vencida sin SALE");
 const op=(oid:number,actor:any,action:string,extra:any={},csrf=true)=>request(path+"/"+oid+"/pickup-cash",actor,{action,confirmed:true,...extra},crypto.randomUUID(),csrf);
 const pickup=(await request(path,s,payload(vPickup))).data.order;
 ok((await op(pickup.id,a,"CONFIGURE")).status===409,"no configura retiro antes de confirmar cliente");
 ok((await patch(pickup.id,s,change("CONFIRMED"))).status===200,"confirma pedido de retiro");
 ok((await op(pickup.id,s,"CONFIGURE")).status===403,"cajero sin preparación no configura retiro");
 ok((await op(pickup.id,a,"CONFIGURE",{},false)).status===403,"configuración exige CSRF");
 ok((await op(bOrder.id,s,"CONFIGURE")).status===403,"ubicación ajena no configura");
 ok((await op(linked.id,a,"CONFIGURE")).status===409,"checkout previo no se reemplaza");
 const pickupReceipt="/orders/phone/receipt/"+pickup.id;
 ok((await (await cf(pickupReceipt,a.jar)).text()).includes("Configurar retiro y efectivo"),"admin ve configuración");
 const postPickup=(actor:any,action:string,fields:Record<string,string>={})=>cf(pickupReceipt+"/pickup-cash",actor.jar,new URLSearchParams({csrf:actor.csrf,action,confirmed:"yes",...fields}));
 const configs=await Promise.all([postPickup(a,"CONFIGURE"),postPickup(a,"CONFIGURE")]);
 ok(configs.every(x=>x.status===303),"configuración concurrente idempotente");
 ok((await (await cf("/orders",a.jar)).text()).includes("Gestionar retiro telefónico"),"lista administrativa dirige al flujo administrado");
 ok((await (await cf("/fulfillment",a.jar)).text()).includes("Gestionar retiro telefónico"),"entregas dirige al flujo administrado");
 ok((await request("/v1/checkouts",null,{orderId:pickup.id,orderToken:"DEMO",paymentMethod:"CASH"},"staff-phone-pickup:"+pickup.id+":checkout")).status===400,"prefijo de checkout administrativo no usable públicamente");
 ok((await request("/v1/fulfillments",null,{orderId:pickup.id,orderToken:"DEMO",type:"STORE_PICKUP"},"staff-phone-pickup:"+pickup.id+":fulfillment")).status===400,"prefijo de retiro administrativo no usable públicamente");
 const [records]=await db`SELECT f.id AS fid, c.id AS cid, p.id AS pid, p.status, p.amount_minor, f.type, f.quoted_shipping_minor, c.metadata->>'source' AS source
   FROM fulfillments f JOIN checkout_sessions c ON c.order_id=f.order_id JOIN payments p ON p.order_id=c.order_id WHERE f.order_id=${pickup.id}`;
 ok(records.status==="PENDING"&&Number(records.amount_minor)===3000&&records.type==="STORE_PICKUP"&&Number(records.quoted_shipping_minor)===0&&records.source==="staff_phone_pickup","un checkout, retiro y pago pendiente L30");
 ok(Number((await db`SELECT count(*) AS n FROM audit_events WHERE action='phone_pickup.configured' AND resource_id=${String(pickup.id)}`)[0].n)===1,"una auditoría de configuración");
 ok((await request("/v1/internal/fulfillments/"+records.fid+"/status",a,{status:"PREPARING"},crypto.randomUUID(),true,"PATCH")).status===409,"ruta genérica no elude preparación administrada");
 ok((await request("/v1/internal/orders/"+pickup.id+"/status",a,{status:"PROCESSING"},crypto.randomUUID(),true,"PATCH")).status===409,"ruta genérica no elude estado administrado");
 ok((await request("/v1/internal/payments/"+records.pid+"/status",a,{status:"PAID"},crypto.randomUUID(),true,"PATCH")).status===409,"ruta genérica no registra cobro sin evidencia");
 ok((await op(pickup.id,s,"PAY_CASH",{amountMinor:3000,reference:"DEMO"})).status===409,"pago no se registra antes de listo");
 ok((await postPickup(a,"PREPARING")).status===303&&(await postPickup(a,"READY")).status===303,"prepara y deja listo desde recibo");
 ok((await op(pickup.id,a,"COLLECT")).status===409,"retiro antes del efectivo no permitido");
 ok((await op(pickup.id,s,"PAY_CASH",{amountMinor:2999,reference:"DEMO"})).data.error==="amount_mismatch","rechaza importe incorrecto");
 ok((await (await cf(pickupReceipt,s.jar)).text()).includes("Registrar efectivo recibido"),"cajero ve constancia de efectivo");
 const pays=await Promise.all([postPickup(s,"PAY_CASH",{amount:"30.00",reference:"DEMO-recibo-30"}),postPickup(s,"PAY_CASH",{amount:"30.00",reference:"DEMO-recibo-30"})]);
 ok(pays.every(x=>x.status===303),"doble registro mismo efectivo idempotente");
 ok((await op(pickup.id,s,"PAY_CASH",{amountMinor:3000,reference:"DEMO-otra"})).data.error==="payment_evidence_conflict","otra referencia no reemplaza evidencia");
 ok((await op(pickup.id,a,"CANCEL",{reason:"DEMO"})).status===409,"no cancela pedido ya pagado");
 const collected=await Promise.all([postPickup(a,"COLLECT"),postPickup(a,"COLLECT")]);
 ok(collected.every(x=>x.status===303),"doble retiro devuelve el mismo resultado");
 const [settled]=await db`SELECT o.status AS ord,f.status AS ful,p.status AS pay,p.amount_minor,p.external_reference FROM orders o JOIN fulfillments f ON f.order_id=o.id JOIN payments p ON p.order_id=o.id WHERE o.id=${pickup.id}`;
 ok(settled.ord==="COMPLETED"&&settled.ful==="DELIVERED"&&settled.pay==="PAID"&&Number(settled.amount_minor)===3000&&settled.external_reference==="DEMO-recibo-30","orden, retiro y efectivo exactos");
 const [invPickup]=await db`SELECT quantity,reserved FROM inventory WHERE variant_id=${vPickup}`;
 ok(Number(invPickup.quantity)===0&&Number(invPickup.reserved)===0,"retirada consume exactamente una pieza");
 ok(Number((await db`SELECT count(*) AS n FROM inventory_movements WHERE variant_id=${vPickup} AND movement_type='SALE'`)[0].n)===1,"una salida SALE tras retiro físico");
 ok(Number((await db`SELECT count(*) AS n FROM payment_status_history WHERE payment_id=${records.pid} AND to_status='PAID'`)[0].n)===1,"una constancia de pago");
 const cancelled=(await request(path,s,payload(vCancel))).data.order;
 await patch(cancelled.id,s,change("CONFIRMED"));
 ok((await op(cancelled.id,a,"CONFIGURE")).status===200,"configura otro pedido DEMO");
 ok((await op(cancelled.id,a,"CANCEL",{reason:"DEMO cliente no llegó"})).status===200,"cancela retiro sin recibir dinero");
 ok((await op(cancelled.id,a,"CANCEL",{reason:"DEMO cliente no llegó"})).status===200,"cancelación repetida idempotente");
 const [cancelledState]=await db`SELECT o.status AS ord,f.status AS ful,p.status AS pay,c.status AS chk FROM orders o JOIN fulfillments f ON f.order_id=o.id JOIN payments p ON p.order_id=o.id JOIN checkout_sessions c ON c.order_id=o.id WHERE o.id=${cancelled.id}`;
 ok([cancelledState.ord,cancelledState.ful,cancelledState.pay,cancelledState.chk].every(x=>x==="CANCELLED"),"cancela orden, entrega, checkout y pago juntos");
 ok(Number((await db`SELECT reserved FROM inventory WHERE variant_id=${vCancel}`)[0].reserved)===0&&Number((await db`SELECT quantity FROM inventory WHERE variant_id=${vCancel}`)[0].quantity)===1,"cancelación libera pieza sin SALE");
 const atomic=(await request(path,s,payload(vAtomic))).data.order;
 await patch(atomic.id,s,change("CONFIRMED"));
 // Disposable QA: simulate a failing payment write. PostgreSQL must roll back both earlier inserts.
 if(!Number.isSafeInteger(atomic.id))throw new Error("invalid demo id");
 await db.unsafe("ALTER TABLE payments ADD CONSTRAINT qa_phone_atomic_payment CHECK (order_id <> "+atomic.id+") NOT VALID");
 try{
  ok((await op(atomic.id,a,"CONFIGURE")).status===409,"falla de escritura de pago aborta configuración");
  const [n]=await db`SELECT (SELECT count(*) FROM fulfillments WHERE order_id=${atomic.id})::int AS f,(SELECT count(*) FROM checkout_sessions WHERE order_id=${atomic.id})::int AS c,(SELECT count(*) FROM payments WHERE order_id=${atomic.id})::int AS p`;
  ok(n.f===0&&n.c===0&&n.p===0,"rollback atómico: sin retiro, checkout o pago huérfanos");
 }finally{await db.unsafe("ALTER TABLE payments DROP CONSTRAINT qa_phone_atomic_payment");}
 ok((await op(atomic.id,a,"CONFIGURE")).status===200,"reintento tras rollback crea flujo una vez");
 await db`UPDATE inventory_reservations SET expires_at=NOW()-INTERVAL '1 minute' WHERE order_id=${atomic.id}`;
 ok((await request(path+"/"+atomic.id+"/pickup-cash",a)).data.reservationReview,"reserva inconsistente solicita revisión");
 ok((await op(atomic.id,a,"PREPARING")).status===409,"no continúa retiro si reserva no está íntegra");
 // M03/M09 caja: source evidence from the actual managed pickup and refund flow above.
 const cashPath="/v1/internal/reports/cash-log";
 const cbase=await request(cashPath,anal);
 ok(cbase.status===200&&cbase.data.locations.length===1&&Number(cbase.data.locations[0].id)===locA,"analista caja sólo ubicación asignada");
 const today=cbase.data.today;
 const qcash=cashPath+"?locationId="+locA+"&date="+today;
 // Positive second-location receipt proves aggregation isolation, not merely URL authorization.
 ok((await patch(bOrder.id,a,change("CONFIRMED"))).status===200,"confirma pedido DEMO de segunda ubicación");
 ok((await op(bOrder.id,a,"CONFIGURE")).status===200&&(await op(bOrder.id,a,"PREPARING")).status===200&&(await op(bOrder.id,a,"READY")).status===200&&(await op(bOrder.id,a,"PAY_CASH",{amountMinor:3000,reference:"DEMO CAJA B"})).status===200,"efectivo registrado en ubicación B");
 ok((await request(cashPath+"?locationId="+locB+"&date="+today,a)).data.report.received_minor==="3000","admin ve caja B independiente");
 ok((await request(cashPath,null)).status===401,"consulta requiere sesión individual");
 ok((await request(qcash,s)).status===403,"cajero sin reports.read no consulta caja");
 ok((await request(cashPath+"?locationId="+locB+"&date="+today,anal)).status===403,"caja de otra ubicación bloqueada");
 ok((await request(cashPath+"?locationId="+locA+"&date=2026-02-30",anal)).status===400,"fecha imposible rechazada");
 ok((await request(cashPath+"?locationId="+locA+"&date=2099-01-01",anal)).status===400,"fecha futura rechazada");
 ok((await request(qcash,anal)).data.report.received_minor==="3000","efectivo telefónico registrado de L30");
 async function legacyPayment(variant:number,method:string,paid:boolean){
  const o=(await request(publicPath,null,{channel:"WEB",locationId:locA,items:[{variantId:variant,quantity:1}]})).data.order;
  const ck=await request("/v1/checkouts",null,{orderId:o.id,orderToken:o.token,paymentMethod:method});
  if(ck.status!==201)throw new Error("fixture checkout");
  const paymentId=ck.data.checkout.payment.id;
  if(paid)ok((await request("/v1/internal/payments/"+paymentId+"/status",a,{status:"PAID",reason:"DEMO histórico"},crypto.randomUUID(),true,"PATCH")).status===200,"fixture histórico pagado");
  return paymentId;
 }
 const historical=await legacyPayment(vHistorical,"CASH",true);
 await legacyPayment(vTransfer,"BANK_TRANSFER",true);
 const noEvent=await legacyPayment(vMissing,"CASH",false);
 await db`UPDATE payments SET status='PAID' WHERE id=${noEvent}`;
 const [orderLine]=await db`SELECT id FROM order_items WHERE order_id=${pickup.id}`;
 const createdReturn=await request("/v1/internal/returns",a,{orderId:pickup.id,requestedResolution:"REFUND",reasonCode:"FIT",items:[{orderItemId:Number(orderLine.id),quantity:1}]});
 ok(createdReturn.status===201,"solicitud de devolución sobre retiro PHONE real DEMO");
 const ret=createdReturn.data.returnCase,retPath="/v1/internal/returns/"+ret.id;
 ok((await request(retPath+"/approve",a,{})).status===200,"devolución aprobada");
 ok((await request(retPath+"/receive",a,{locationId:locA})).status===201,"recepción física DEMO");
 ok((await request(retPath+"/inspect",a,{items:[{returnItemId:ret.items[0].id,dispositions:[{disposition:"RESTOCK",quantity:1,notes:"DEMO"}]}]})).status===201,"inspección DEMO");
 ok((await request(retPath+"/complete",a,{})).status===200,"cierre físico sin reembolso");
 const beforeRefund=(await request(qcash,anal)).data.report;
 ok(beforeRefund.refunded_minor==="0"&&beforeRefund.unresolved_returns_count==="1","pendiente de reintegro no se cuenta como salida");
 ok(beforeRefund.review_minor==="3000"&&beforeRefund.review_count==="1"&&beforeRefund.received_minor==="3000","histórico sin constancia separado; transferencia excluida");
 ok(beforeRefund.missing_paid_history_count==="1","pagado sin evento requiere revisión");
 ok(beforeRefund.pending_minor==="6000"&&beforeRefund.pending_count==="2","pendientes actuales exactos, no ingresos");
 const quote=await request(retPath+"/cash-receipt",a);
 ok(quote.status===200&&quote.data.quote.amountMinor===3000,"constancia de devolución usa precio original");
 const refundKey=crypto.randomUUID(),refundPayload={amountMinor:3000,disbursed:true,disbursedOn:today,receiptReference:"DEMO-CAJA-"+crypto.randomUUID().slice(0,8)};
 const receipts=await Promise.all([request(retPath+"/cash-receipt",a,refundPayload,refundKey),request(retPath+"/cash-receipt",a,refundPayload,refundKey)]);
 ok(receipts.map(x=>x.status).sort().join(",")==="200,201","reembolso efectivo DEMO idempotente");
 const report=(await request(qcash,anal)).data.report;
 ok(report.received_minor==="3000"&&report.refunded_minor==="3000"&&report.net_minor==="0"&&report.refund_count==="1","entrada L30 devolución L30, diferencia cero");
 ok(report.unresolved_returns_count==="0"&&report.record_count==="3"&&report.records.length===3,"cada registro una vez y pendiente resuelto");
 ok(!JSON.stringify(report).includes("DEMO Cliente")&&!JSON.stringify(report).includes("00000000")&&!JSON.stringify(report).includes(refundPayload.receiptReference),"reporte excluye PII y referencia privada");
 // DEMO: move the historical payment event to yesterday's Honduras day; pending totals are current.
 const yesterday=new Date(Date.parse(today+"T00:00:00Z")-86400000).toISOString().slice(0,10);
 await db`UPDATE payment_status_history SET created_at=(${yesterday}::date::timestamp AT TIME ZONE 'America/Tegucigalpa')+INTERVAL '23 hours' WHERE payment_id=${historical} AND to_status='PAID'`;
 const yesterdayReport=(await request(cashPath+"?locationId="+locA+"&date="+yesterday,anal)).data.report;
 ok(yesterdayReport.review_minor==="3000"&&yesterdayReport.received_minor==="0"&&yesterdayReport.pending_minor==="6000","día Honduras incluye 23:00 local, pendientes actuales separados");
 await db`INSERT INTO payment_status_history(payment_id,from_status,to_status,actor,reason,created_at) VALUES(${historical},'PENDING','PAID','service:DEMO','DEMO duplicado',(${yesterday}::date::timestamp AT TIME ZONE 'America/Tegucigalpa')+INTERVAL '23 hours 1 minute')`;
 const duplicateHistory=(await request(cashPath+"?locationId="+locA+"&date="+yesterday,anal)).data.report;
 ok(duplicateHistory.review_count==="1"&&duplicateHistory.review_minor==="3000","evento PAID histórico duplicado no suma dos veces");
 const todayReport=(await request(qcash,anal)).data.report;
 ok(todayReport.review_minor==="0"&&todayReport.received_minor==="3000"&&todayReport.refunded_minor==="3000","histórico no duplica entre días");
 const cashPanel=await (await cf("/reports/cash-log?locationId="+locA+"&date="+today,anal.jar)).text();
 ok(cashPanel.includes("Movimientos de caja")&&cashPanel.includes("Entradas con constancia")&&cashPanel.includes("Pendientes actuales")&&cashPanel.includes("L 30.00"),"Control Center muestra consulta real a analista");
 ok(!(await (await cf("/orders",s.jar)).text()).includes("Consulta de caja"),"cajero sin permiso no ve acceso a caja");
 // DEMO only: represent receipt reported today for refund physically delivered yesterday.
 await db`UPDATE orders SET created_at=(${yesterday}::date::timestamp AT TIME ZONE 'America/Tegucigalpa') WHERE id=${pickup.id}`;
 await db`UPDATE payment_status_history SET created_at=(${yesterday}::date::timestamp AT TIME ZONE 'America/Tegucigalpa')+INTERVAL '1 hour' WHERE payment_id=${records.pid} AND to_status='PAID'`;
 await db`UPDATE return_cash_receipts SET disbursed_on=${yesterday}::date WHERE return_case_id=${ret.id}`;
 const late=(await request(qcash,anal)).data.report;
 ok(late.received_minor==="0"&&late.refunded_minor==="3000"&&late.net_minor==="-3000"&&late.refund_other_day_count==="1","registro tardío: salida documentada hoy, entrega declarada ayer");
 const prior=(await request(cashPath+"?locationId="+locA+"&date="+yesterday,anal)).data.report;
 ok(prior.received_minor==="3000"&&prior.refunded_minor==="0"&&prior.net_minor==="3000","entrada anterior no se descuenta otra vez en día físico declarado");

 if(Bun.env.NODE_PATH){
  // Secure session cookies deliberately remain enabled; use a dedicated local HTTPS relay.
  const dir=mkdtempSync(join(tmpdir(),"mr-phone-tls-"));
  let relay:ReturnType<typeof Bun.serve>|undefined;
  try{
   const cert=join(dir,"cert.pem"),key=join(dir,"key.pem");
   const gen=Bun.spawnSync(["openssl","req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=localhost","-addext","subjectAltName=IP:127.0.0.1,DNS:localhost","-keyout",key,"-out",cert],{stdout:"ignore",stderr:"ignore"});
   if(gen.exitCode!==0)throw new Error("local TLS setup failed");
   relay=Bun.serve({hostname:"127.0.0.1",port:3024,tls:{key:Bun.file(key),cert:Bun.file(cert)},fetch(req){
    const u=new URL(req.url);
    return fetch(center+u.pathname+u.search,{method:req.method,headers:req.headers,body:req.body,redirect:"manual"});
   }});
   const browser=Bun.spawn({cmd:["node","scripts/qa/phone-control-center-browser.cjs"],env:{...Bun.env,MR_QA_PHONE_EMAIL:cashier.email,MR_QA_PHONE_PASSWORD:cashier.password,MR_QA_PHONE_LOC:String(locA),MR_QA_PHONE_VARIANT:String(vPrice),MR_QA_PHONE_ADMIN_EMAIL:admin.email,MR_QA_PHONE_ADMIN_PASSWORD:admin.password},stdout:"inherit",stderr:"inherit"});
   ok(await browser.exited===0,"navegador HTTPS: recorrido móvil y escritorio");
  }finally{relay?.stop(true);rmSync(dir,{recursive:true,force:true});}
  const browserOrders=await db`SELECT o.id,o.status,o.grand_total_minor FROM orders o JOIN order_items l ON l.order_id=o.id WHERE l.variant_id=${vPrice} AND o.channel='PHONE'`;
  ok(browserOrders.length===1&&Number(browserOrders[0].grand_total_minor)===3500&&browserOrders[0].status==="COMPLETED","navegador crea y retira pedido exacto de L35");
  ok(Number((await db`SELECT count(*) AS n FROM payments WHERE order_id=${browserOrders[0].id} AND status='PAID' AND amount_minor=3500`)[0].n)===1,"navegador registra efectivo DEMO L35 una vez");
 }
 console.log("PHONE CONTROL CENTER:",checks,"checks passed");
}finally{child.kill();await child.exited;await db.close();}
