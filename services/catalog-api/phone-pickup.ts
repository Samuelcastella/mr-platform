import { auditActor, permissionAllowed, requireStaffPermission, writeAuditEvent } from "./auth";
import { insertFulfillmentRecordsInTx, transitionFulfillmentInTx } from "./fulfillment";
import { insertCheckoutRecordsInTx } from "./checkout";
type DB=any;
const source="staff_phone_pickup";
const json=(b:unknown,status=200)=>Response.json(b,{status,headers:{"cache-control":"no-store","x-content-type-options":"nosniff"}});
const createPermissions=["orders.confirm","fulfillment.read","fulfillment.prepare","payments.read","payments.confirm_manual"];
const cancelPermissions=["orders.cancel","fulfillment.dispatch","payments.confirm_manual","payments.read"];
const hash=(s:string)=>new Bun.CryptoHasher("sha256").update(s).digest("hex");

async function snapshot(db:DB,id:number){
 const [row]=await db`
  SELECT o.id,o.status AS order_status,o.currency,o.grand_total_minor,o.shipping_total_minor,o.customer_name,o.customer_phone,
         o.idempotency_key LIKE 'staff-phone:%' AS staff_registered,
         f.id AS fulfillment_id,f.status AS fulfillment_status,f.type,f.quoted_shipping_minor,f.currency AS fulfillment_currency,
         c.id AS checkout_id,c.metadata->>'source' AS checkout_source,c.payment_method,c.amount_minor AS checkout_amount,c.currency AS checkout_currency,
         p.id AS payment_id,p.status AS payment_status,p.provider,p.method,p.amount_minor,p.currency AS payment_currency,p.external_reference,
         EXISTS(SELECT 1 FROM inventory_reservations r WHERE r.order_id=o.id AND r.status='ACTIVE') AS reserved,
         NOT EXISTS(SELECT 1 FROM order_items i WHERE i.order_id=o.id AND NOT EXISTS(
          SELECT 1 FROM inventory_reservations r WHERE r.order_id=o.id AND r.variant_id=i.variant_id AND r.location_id=o.location_id
            AND r.status='ACTIVE' AND r.quantity=i.quantity AND (r.expires_at IS NULL OR r.expires_at > clock_timestamp())
         )) AS intact
  FROM orders o LEFT JOIN fulfillments f ON f.order_id=o.id LEFT JOIN checkout_sessions c ON c.order_id=o.id
  LEFT JOIN payments p ON p.order_id=o.id AND p.checkout_session_id=c.id
  WHERE o.id=${id} AND o.channel='PHONE'`;
 return row;
}
function managed(r:any){return r?.staff_registered&&r.checkout_source===source&&r.type==="STORE_PICKUP"&&r.payment_method==="CASH"&&r.method==="CASH"&&r.provider==="OFFLINE"&&r.currency==="HNL"&&r.fulfillment_currency==="HNL"&&r.checkout_currency==="HNL"&&r.payment_currency==="HNL"&&Number(r.shipping_total_minor)===0&&Number(r.quoted_shipping_minor)===0&&Number(r.checkout_amount)===Number(r.amount_minor)&&Number(r.amount_minor)===Number(r.grand_total_minor);}
function canConfigure(r:any){return r?.staff_registered&&r.order_status==="CONFIRMED"&&r.currency==="HNL"&&Number(r.shipping_total_minor)===0&&r.reserved&&r.intact&&!r.fulfillment_id&&!r.checkout_id&&!r.payment_id;}
function actions(r:any,can:(...p:string[])=>boolean){
 const list:string[]=[];
 if(canConfigure(r)&&can(...createPermissions))list.push("CONFIGURE");
 if(!managed(r)||!r.reserved||!r.intact)return list;
 if(r.fulfillment_status==="PENDING"&&r.order_status==="CONFIRMED"&&can("fulfillment.prepare"))list.push("PREPARING");
 if(r.fulfillment_status==="PREPARING"&&r.order_status==="PROCESSING"&&can("fulfillment.prepare"))list.push("READY");
 if(r.fulfillment_status==="READY"&&r.order_status==="READY"&&r.payment_status==="PENDING"&&can("payments.read","payments.confirm_manual"))list.push("PAY_CASH");
 if(r.fulfillment_status==="READY"&&r.order_status==="READY"&&r.payment_status==="PAID"&&can("fulfillment.deliver"))list.push("COLLECT");
 if(["PENDING","PREPARING","READY"].includes(r.fulfillment_status)&&["CONFIRMED","PROCESSING","READY"].includes(r.order_status)&&r.payment_status==="PENDING"&&can(...cancelPermissions))list.push("CANCEL");
 return list;
}

export async function handlePhonePickup(req:Request,url:URL,db:DB,clean:(v:unknown,max:number)=>string){
 const match=url.pathname.match(/^\/v1\/internal\/orders\/phone\/(\d+)\/pickup-cash$/);
 if(!match)return null;
 if(!["GET","POST"].includes(req.method))return json({error:"method_not_allowed"},405);
 const id=Number(match[1]);
 const [loc]=await db`SELECT location_id FROM orders WHERE id=${id} AND channel='PHONE'`;
 if(!loc)return json({error:"not_found"},404);
 const locationId=Number(loc.location_id);
 const auth=await requireStaffPermission(req,db,"orders.read",{locationId,requireCsrf:req.method==="POST"});
 if(!auth.ok)return auth.response;
 const can=(...p:string[])=>p.every(x=>permissionAllowed(auth.actor.grants,x,locationId));
 const detail=async()=>{
  const r=await snapshot(db,id);
  if(!r)return json({error:"not_found"},404);
  return json({managed:Boolean(managed(r)),linked:Boolean(r.fulfillment_id||r.checkout_id||r.payment_id),
    actions:actions(r,can),orderStatus:r.order_status,reservationReview:Boolean(managed(r)&&["PENDING","PREPARING","READY"].includes(r.fulfillment_status)&&(!r.reserved||!r.intact)),
    pickup:managed(r)?{status:r.fulfillment_status,shippingMinor:0}:null,
    payment:managed(r)&&can("payments.read")?{status:r.payment_status,amountMinor:Number(r.amount_minor),currency:"HNL",reference:r.external_reference||null}:null});
 };
 if(req.method==="GET")return detail();
 if(Number(req.headers.get("content-length")||0)>32768)return json({error:"payload_too_large"},413);
 let body:any;try{body=await req.json()}catch{return json({error:"invalid_json"},400)}
 const action=clean(body?.action,32).toUpperCase(),reference=clean(body?.reference,160),reason=clean(body?.reason,240);
 if(!["CONFIGURE","PREPARING","READY","PAY_CASH","COLLECT","CANCEL"].includes(action)||body?.confirmed!==true||
   (action==="PAY_CASH"&&(!reference||!Number.isSafeInteger(body?.amountMinor)))||(action==="CANCEL"&&!reason))return json({error:"confirmation_required"},400);
 const permissions=action==="CONFIGURE"?createPermissions:action==="CANCEL"?cancelPermissions:action==="PAY_CASH"?["payments.read","payments.confirm_manual"]:action==="COLLECT"?["fulfillment.deliver"]:["fulfillment.prepare"];
 if(!can(...permissions))return json({error:"forbidden"},403);
 const actor="staff:"+auth.actor.userId;
 const result=await db.begin(async(tx:DB)=>{
  await tx`SELECT id FROM orders WHERE id=${id} FOR UPDATE`;
  const r=await snapshot(tx,id);
  if(!r)return {error:"not_found",status:404};
  if(action==="CONFIGURE"&&managed(r))return {ok:true};
  if(managed(r)){
   if(action==="PREPARING"&&r.fulfillment_status==="PREPARING"||action==="READY"&&r.fulfillment_status==="READY"||action==="COLLECT"&&r.fulfillment_status==="DELIVERED"||action==="CANCEL"&&r.fulfillment_status==="CANCELLED")return {ok:true};
   if(action==="PAY_CASH"&&r.payment_status==="PAID")return Number(r.amount_minor)===body.amountMinor&&r.external_reference===reference?{ok:true}:{error:"payment_evidence_conflict",status:409};
  }
  if(!actions(r,can).includes(action))return {error:"action_not_available",status:409};
  if(action==="CONFIGURE"){
   // Same Order lock as public fulfillment and checkout; all three records commit together.
   const key="staff-phone-pickup:"+id;
   const f=await insertFulfillmentRecordsInTx(tx,{orderId:id,type:"STORE_PICKUP",quote:{shippingMinor:0,currency:"HNL",etaMinDays:0,etaMaxDays:0,provider:"MR"},
     department:null,municipality:null,addressLine:null,addressReference:null,recipientName:r.customer_name,recipientPhone:r.customer_phone,key:key+":fulfillment",hash:hash(key+":fulfillment"),actor});
   const c=await insertCheckoutRecordsInTx(tx,{orderId:id,order:r,paymentMethod:"CASH",evidence:{reference:null,note:null},key:key+":checkout",hash:hash(key+":checkout"),fulfillmentRows:[{id:f,type:"STORE_PICKUP"}],source,actor});
   await writeAuditEvent(tx,{...auditActor(auth.actor),action:"phone_pickup.configured",resourceType:"Order",resourceId:id,locationId,outcome:"SUCCESS",metadata:{fulfillmentId:f,paymentId:c.paymentId}});
   return {ok:true};
  }
  if(action==="PAY_CASH"){
   if(body.amountMinor!==Number(r.amount_minor))return {error:"amount_mismatch",status:409};
   const updated=await tx`UPDATE payments SET status='PAID',external_reference=${reference},evidence=jsonb_build_object('reference',${reference}::text,'mode','cash_received_by_staff'),updated_at=NOW() WHERE id=${Number(r.payment_id)} AND status='PENDING' RETURNING id`;
   if(!updated.length)throw new Error("payment_state_changed");
   await tx`INSERT INTO payment_status_history(payment_id,from_status,to_status,actor,reason) VALUES(${Number(r.payment_id)},'PENDING','PAID',${actor},'cash_received_by_staff')`;
  }else{
   if(action==="CANCEL"){
    const updated=await tx`UPDATE payments SET status='CANCELLED',updated_at=NOW() WHERE id=${Number(r.payment_id)} AND status='PENDING' RETURNING id`;
    if(!updated.length)throw new Error("payment_state_changed");
    await tx`UPDATE checkout_sessions SET status='CANCELLED',updated_at=NOW() WHERE id=${Number(r.checkout_id)}`;
    await tx`INSERT INTO payment_status_history(payment_id,from_status,to_status,actor,reason) VALUES(${Number(r.payment_id)},'PENDING','CANCELLED',${actor},${reason})`;
   }
   const target=action==="COLLECT"?"DELIVERED":action==="CANCEL"?"CANCELLED":action;
   const changed=await transitionFulfillmentInTx(tx,Number(r.fulfillment_id),target,actor,reason||"phone_pickup:"+action,action==="COLLECT"?{receivedBy:"Cliente, retiro confirmado por personal"}:{});
   // Roll back all changes (including pending payment cancellation) on failed transition.
   if(changed.error)throw new Error(changed.error);
  }
  await writeAuditEvent(tx,{...auditActor(auth.actor),action:"phone_pickup."+action.toLowerCase(),resourceType:"Order",resourceId:id,locationId,outcome:"SUCCESS",reason:reason||null,metadata:{fulfillmentId:Number(r.fulfillment_id),paymentId:Number(r.payment_id)}});
  return {ok:true};
 }).catch(()=>({error:"transition_failed",status:409}));
 if(result.error)return json(result,result.status||409);
 return detail();
}
