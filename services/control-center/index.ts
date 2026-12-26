import { workspaceScript } from "./workspace-script";
import { recoveryPage, recoveryScript, recoveryUnavailablePage } from "./staff-recovery-page";
import { catalogPhotoForm, photoBase64, photoPicker, photoScript } from "./catalog-photo-form";
import { integrationBaseline } from "./integration-matrix";
import { renderWorkspaceFlowMap } from "./workspace-flow-map";
import { loadOperationalSnapshots, renderOperationalOverview } from "./operational-overview";
import { renderPriorityQueue } from "./priority-work-queue";
// bootstrap-ui-v2
const API_BASE = (Bun.env.CATALOG_API_URL || "").replace(/\/+$/, "");
const SESSION_COOKIE = "mrstaff";
const CSRF_COOKIE = "mrcc_csrf";
const VENDOR_COOKIE = "mrvendor";
const VENDOR_CSRF_COOKIE = "mrvc_csrf";
const statuses = new Set(["new","reviewing","contacted","qualified","converted","closed","rejected"]);

const labels: Record<string,string> = {
  new:"Nueva", reviewing:"En revisión", contacted:"Contactada", qualified:"Calificada",
  converted:"Convertida", closed:"Cerrada", rejected:"No procede",
  supplier:"Proveedor", product_request:"Solicitud de producto", support:"Soporte",
  partnership:"Alianza", notify:"Disponibilidad"
};

function esc(v: unknown) {
  return String(v ?? "").replace(/[&<>"']/g, c =>
    ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"} as any)[c]
  );
}

function securityHeaders(extra: Record<string,string> = {}) {
  return {
    "x-content-type-options":"nosniff",
    "x-frame-options":"DENY",
    "referrer-policy":"no-referrer",
    "permissions-policy":"camera=(), microphone=(), geolocation=()",
    "content-security-policy":"default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data: https:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    ...extra
  };
}

function html(body:string, status=200, headers:Record<string,string>={}) {
  return new Response(body,{
    status,
    headers:securityHeaders({
      "content-type":"text/html; charset=utf-8",
      "cache-control":"no-store",
      ...headers
    })
  });
}

function json(body:unknown,status=200){
  return Response.json(body,{
    status,
    headers:securityHeaders({"cache-control":"no-store"})
  });
}

function redirect(path:string,cookies:string[]=[]){
  const headers=new Headers(securityHeaders({location:path}));
  for(const cookie of cookies) headers.append("set-cookie",cookie);
  return new Response(null,{status:303,headers});
}

function cookie(req:Request,name:string){
  const header=req.headers.get("cookie")||"";
  for(const item of header.split(";")){
    const [key,...rest]=item.trim().split("=");
    if(key===name)return rest.join("=");
  }
  return "";
}

function sessionCookieHeader(req:Request){
  const token=cookie(req,SESSION_COOKIE);
  return token ? `${SESSION_COOKIE}=${token}` : "";
}

function csrfCookie(value:string,maxAge=28800){
  return `${CSRF_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

function vendorCsrfCookie(value:string,maxAge=28800){
  return `${VENDOR_CSRF_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

function vendorSessionCookieHeader(req:Request){
  const token=cookie(req,VENDOR_COOKIE);
  return token ? `${VENDOR_COOKIE}=${token}` : "";
}

function clearCookie(name:string){
  return `${name}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

function safeEqual(a:string,b:string){
  if(a.length!==b.length)return false;
  let diff=0;
  for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);
  return diff===0;
}

async function api(
  path:string,
  options:{
    method?:string;
    cookieHeader?:string;
    csrf?:string;
    idempotencyKey?:string;
    body?:unknown;
    signal?:AbortSignal;
  }={}
){
  if(!API_BASE) return {response:null,body:{error:"api_not_configured"} as any};
  const headers:Record<string,string>={"accept":"application/json"};
  if(options.cookieHeader)headers.cookie=options.cookieHeader;
  if(options.csrf)headers["x-csrf-token"]=options.csrf;
  if(options.idempotencyKey)headers["idempotency-key"]=options.idempotencyKey;
  if(options.body!==undefined)headers["content-type"]="application/json";

  try{
    const response=await fetch(API_BASE+path,{
      method:options.method||"GET",
      headers,
      body:options.body===undefined?undefined:JSON.stringify(options.body),
      signal:options.signal,
      redirect:"manual"
    });
    const body=await response.json().catch(()=>({}));
    return {response,body};
  }catch{
    return {response:null,body:{error:"api_unavailable"} as any};
  }
}

type Session = {
  csrf:string;
  actor:string;
  user:any;
  cookieHeader:string;
};

async function readSession(req:Request):Promise<Session|null>{
  const cookieHeader=sessionCookieHeader(req);
  const csrf=cookie(req,CSRF_COOKIE);
  if(!cookieHeader||!csrf)return null;

  const result=await api("/v1/auth/me",{cookieHeader});
  if(!result.response?.ok||!result.body?.user)return null;

  return {
    csrf,
    actor:String(result.body.user.displayName||result.body.user.email||"staff"),
    user:result.body.user,
    cookieHeader
  };
}

function requireFormCsrf(fd:FormData,session:Session){
  const supplied=String(fd.get("csrf")||"");
  return Boolean(supplied)&&safeEqual(supplied,session.csrf);
}

type VendorSession = {
  csrf:string;
  cookieHeader:string;
  user:any;
};

async function readVendorSession(req:Request):Promise<VendorSession|null>{
  const cookieHeader=vendorSessionCookieHeader(req);
  const csrf=cookie(req,VENDOR_CSRF_COOKIE);
  if(!cookieHeader||!csrf)return null;

  const result=await api("/v1/vendor/auth/me",{cookieHeader});
  if(!result.response?.ok||!result.body?.user)return null;

  return {csrf,cookieHeader,user:result.body.user};
}

function requireVendorCsrf(fd:FormData,session:VendorSession){
  const supplied=String(fd.get("csrf")||"");
  return Boolean(supplied)&&safeEqual(supplied,session.csrf);
}

const css=`
:root{--ink:#171513;--cream:#f4efe7;--gold:#b7923b;--line:#ded5c8;--muted:#6c645a}
*{box-sizing:border-box}body{margin:0;background:var(--cream);color:var(--ink);font-family:Inter,system-ui,sans-serif}
header{background:#111;color:white;padding:16px 28px;display:flex;justify-content:space-between;align-items:center;gap:16px;position:sticky;top:0;z-index:3}
header b{font:400 22px Georgia,serif;color:#e7cf89}.user{font-size:12px;color:#cfc5b8;margin-left:auto}
.wrap{max-width:1280px;margin:auto;padding:30px 20px 60px}
h1,h2,h3{font-family:Georgia,serif;font-weight:400}.eyebrow{font-size:10px;letter-spacing:.16em;text-transform:uppercase;font-weight:900;color:#947127}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}.metric,.panel{background:white;border:1px solid var(--line);border-radius:18px;padding:18px}
.metric span{display:block;color:var(--muted);font-size:12px}.metric b{display:block;font:400 28px Georgia,serif;margin-top:8px}
.toolbar{display:flex;gap:10px;flex-wrap:wrap;margin:22px 0}.toolbar input,.toolbar select,input,select,textarea{border:1px solid #d8cfc2;border-radius:11px;padding:10px 11px;background:white;color:var(--ink)}
.phone-form.toolbar{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;margin:16px 0}.phone-form label{min-width:0;font-size:14px;line-height:20px}.phone-form input:not([type=hidden]):not([type=checkbox]),.phone-form select{min-width:0;width:100%;font-size:16px;line-height:24px}.phone-form input[type=checkbox]{width:20px;min-width:20px;height:20px;margin:0}.phone-form button{justify-self:start;font-size:16px;line-height:24px;font-weight:600;padding:8px 12px}.toolbar input{min-width:240px}.queue{display:grid;gap:10px}.item{background:white;border:1px solid var(--line);border-radius:18px;padding:18px}
.item-head{display:flex;justify-content:space-between;gap:18px}.pill{display:inline-flex;padding:5px 9px;border-radius:999px;background:#f1eadf;font-size:11px;font-weight:800}.pill.high{background:#fff0e7;color:#8f3d1c}
.meta{font-size:12px;color:var(--muted);line-height:1.6}.message{padding:12px 0;line-height:1.6}.actions{display:grid;grid-template-columns:1fr 90px 1fr 1.4fr auto;gap:8px;align-items:end;border-top:1px solid #eee5d9;padding-top:14px;margin-top:10px}
label{display:grid;gap:5px;font-size:11px;font-weight:800}textarea{min-height:70px;resize:vertical}
button{border:0;border-radius:999px;padding:11px 14px;font-weight:900;cursor:pointer;background:#171513;color:white}.ghost{background:#eee6db;color:#171513}
.login{max-width:430px;margin:10vh auto;background:white;border:1px solid var(--line);border-radius:24px;padding:28px}.login input{width:100%;margin:10px 0 16px}.login button{width:100%}
.notice{padding:12px 14px;border-radius:12px;background:#fff6dc;margin:12px 0;color:#725817}.empty{text-align:center;padding:45px;color:var(--muted)}
.intel-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-top:12px}.intel-card{background:#171513;color:white;border-radius:18px;padding:18px}.intel-card h3{margin:7px 0 12px;color:#efd98b}.intel-card ol{margin:0;padding-left:20px}.intel-card li{padding:6px 0;color:#ddd3c4}.score{display:inline-flex;padding:4px 8px;border-radius:999px;background:#d4af3722;color:#efd98b;font-size:11px;font-weight:900;margin-left:6px}.suggest{font-size:12px;color:#705b27;background:#fbf3dd;border-radius:10px;padding:8px 10px;margin-top:10px}
@media(max-width:900px){.intel-grid{grid-template-columns:1fr}.grid{grid-template-columns:1fr 1fr}.actions{grid-template-columns:1fr 1fr}.actions label:nth-child(4){grid-column:1/-1}.item-head{flex-direction:column}}
@media(max-width:600px){.grid{grid-template-columns:1fr}.toolbar{display:grid}.toolbar input{min-width:0;width:100%}.user{display:none}}
`;

const workflowStyles = `
.wf-intro{max-width:880px;margin-bottom:18px}
.wf-intro h1{margin:7px 0 10px}
.wf-intro p{line-height:1.6}
.wf-filters{display:flex;flex-wrap:wrap;gap:8px;margin:20px 0}
.wf-filter{color:#473b27;background:#fffdf9;text-decoration:none;border:1px solid #d8cfc2;border-radius:999px;padding:9px 13px;font-size:12px;font-weight:750}
.wf-filter:hover,.wf-filter[aria-current=page]{background:#211e1a;color:#f4e4b7;border-color:#211e1a}
.wf-filter:focus-visible,.wf-action:focus-visible{outline:3px solid #b7923b;outline-offset:3px}
.wf-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;align-items:start}
.wf-card{min-width:0}.wf-card h2{margin:8px 0}.wf-card>.meta{min-height:44px}
.wf-steps{list-style:none;padding:0;margin:16px 0 0;display:grid;gap:10px}
.wf-step{display:flex;align-items:center;gap:12px;border:1px solid #e6ddcf;background:#fffdf9;padding:12px;border-radius:12px;min-width:0;flex-wrap:wrap}
.wf-step-number{font-size:11px;color:#796744;font-weight:900;flex:none}
.wf-step-info{display:grid;gap:3px;flex:1 1 150px;min-width:0}
.wf-step-info strong{font-size:13px}.wf-step-info span{font-size:11px;color:#645c51}
.wf-action{font-size:11px;font-weight:900;color:#211e1a;border:1px solid #b7923b;border-radius:999px;padding:8px 10px;text-decoration:none;background:#f8efd9;white-space:nowrap}
.wf-restricted{font-size:11px;color:#675d51;background:#eee9e1;border-radius:8px;padding:7px 9px}
.wf-disclaimer{margin-top:20px;font-size:12px;line-height:1.6;color:#6c645a}
@media(max-width:950px){.wf-grid{grid-template-columns:1fr}.wf-card>.meta{min-height:0}}
@media(max-width:480px){.wf-step{align-items:flex-start}.wf-action,.wf-restricted{margin-left:28px}}
`;

const overviewStyles = `
.ov-overview{margin-bottom:30px}
.ov-overview>h1{margin:8px 0 8px}
.ov-overview>.meta{margin-bottom:18px;max-width:880px}
.ov-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.ov-metric{display:grid;gap:8px;background:white;border:1px solid #ded5c8;border-radius:18px;padding:18px;color:#171513;text-decoration:none;min-width:0}
.ov-metric:hover{border-color:#b7923b;box-shadow:0 4px 16px #00000010}
.ov-metric:focus-visible,.ov-shortcut:focus-visible,.ov-alerts a:focus-visible,.ov-map:focus-visible{outline:3px solid #b7923b;outline-offset:3px}
.ov-label{font-size:12px;color:#5c5043;font-weight:800}
.ov-value{font-size:30px;font-weight:500;font-family:Georgia,serif}
.ov-context{font-size:11px;color:#716656;line-height:1.5}
.ov-columns{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px;margin-top:14px}
.ov-columns h2{margin:0 0 14px;font-size:21px}
.ov-alerts{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.ov-alerts a{display:block;padding:10px 12px;border:1px solid #e6dbcc;border-radius:10px;text-decoration:none;color:#342c24;background:#fffaf1;font-size:12px;line-height:1.55}
.ov-shortcuts{display:flex;flex-wrap:wrap;gap:8px}
.ov-shortcut{border:1px solid #dfd5c6;border-radius:999px;padding:10px 12px;text-decoration:none;color:#342c24;background:#faf6ed;font-size:12px;font-weight:800}
.ov-map{display:inline-block;margin-top:16px;color:#70551d;font-size:12px;font-weight:900}
@media(max-width:1050px){.ov-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:650px){.ov-grid,.ov-columns{grid-template-columns:minmax(0,1fr)}.ov-columns h2{font-size:19px}}
`;

const priorityQueueStyles = `
.wq-section{margin:24px 0 30px;min-width:0}
.wq-header h1,.wq-header h2{margin:8px 0}
.wq-header .meta{max-width:880px;line-height:1.6}
.wq-filters{display:grid;gap:10px;margin:15px 0}
.wq-filter-group{display:flex;flex-wrap:wrap;gap:8px}
.wq-filter{display:inline-flex;align-items:center;color:#443a2d;background:#fffdf9;border:1px solid #ded5c8;border-radius:999px;padding:9px 12px;font-weight:700;font-size:12px;text-decoration:none}
.wq-filter[aria-current=page],.wq-filter:hover{background:#27211a;border-color:#27211a;color:#f4e4b7}
.wq-filter:focus-visible,.wq-open:focus-visible,.wq-all:focus-visible{outline:3px solid #b7923b;outline-offset:3px}
.wq-result-count{margin:15px 0 12px}
.wq-list{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.wq-item{background:#fff;border:1px solid #ded5c8;border-radius:16px;padding:17px;min-width:0}
.item:target{outline:3px solid #b7923b;outline-offset:2px;scroll-margin-top:100px}
.wq-item-head{display:flex;align-items:center;flex-wrap:wrap;gap:8px;font-size:11px}
.wq-priority{display:inline-flex;border-radius:999px;padding:4px 9px;font-weight:850;background:#efe9df;color:#544631}
.wq-urgent{background:#fce9e6;color:#8e2a25}
.wq-high{background:#fff1d4;color:#79551d}
.wq-area{color:#6d6253}
.wq-item h3{margin:11px 0 7px;font:400 19px Georgia,serif;overflow-wrap:anywhere}
.wq-detail{font-size:13px;margin:0 0 7px;font-weight:750}
.wq-reason{font-size:12px;line-height:1.5;color:#6c645a;margin:0 0 12px}
.wq-open{display:inline-block;padding:8px 10px;border-radius:999px;text-decoration:none;color:#302617;font-size:12px;font-weight:850;border:1px solid #b7923b;background:#fbf3df}
.wq-caution{font-size:11px;line-height:1.6;color:#6c645a;margin-top:14px}
.wq-all{display:inline-flex;padding:10px 13px;margin-top:12px;border:1px solid #b7923b;border-radius:999px;text-decoration:none;color:#4f3a14;font-size:12px;font-weight:850;background:#fcf6e8}
.wq-empty{margin-bottom:12px}
@media(max-width:700px){.wq-list{grid-template-columns:minmax(0,1fr)}.wq-item{padding:14px}}
`;

function shell(content:string,session:Session){
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MR עדולם · Workspace</title><style>${css}</style><style>${workflowStyles}${overviewStyles}${priorityQueueStyles}
.ws-skip{position:absolute;left:12px;top:-80px;z-index:100;background:#fffdf9;color:#171513;padding:12px;border:2px solid #b7923b;border-radius:8px}.ws-skip:focus{top:8px}.ws-layout{display:grid;grid-template-columns:260px minmax(0,1fr);min-height:100vh}.ws-side{background:#171513;color:#f5eddd;padding:22px 16px;overflow-y:auto}.ws-brand{font-size:19px;font-weight:900;color:#e7cf89;padding:10px 12px 24px}.ws-brand small{display:block;color:#c4b9a6;font-size:11px;margin-top:5px;letter-spacing:.13em}.ws-group{margin:0 0 19px}.ws-group h2{font-size:10px;letter-spacing:.13em;color:#a99b85;margin:0 12px 8px}.ws-link{display:block;color:#eee4d5;text-decoration:none;border-radius:10px;padding:10px 12px;font-size:13px}.ws-link:hover,.ws-link:focus-visible,.ws-link[aria-current=page]{background:#493e2a;color:#f5d77d;outline-offset:2px}.ws-main{min-width:0}.ws-top{display:flex;align-items:center;gap:14px;justify-content:space-between;padding:14px 24px;background:#fffdf9;border-bottom:1px solid #e5dbcc}.ws-top form{margin:0}.ws-search{max-width:290px;width:100%;border:1px solid #d8cfc2;border-radius:10px;padding:10px}.ws-search-status{font-size:12px;color:#6c6255;min-width:0}.ws-menu{display:none}.ws-main .wrap{max-width:1400px;margin:auto;padding:24px}.ws-side[hidden]{display:none}.ws-link[hidden],.ws-group[hidden]{display:none!important}.ws-link:focus-visible,.ws-menu:focus-visible,.ws-search:focus-visible{outline:3px solid #b7923b;outline-offset:3px}@media(max-width:850px){.ws-layout{display:block}.ws-side{position:fixed;z-index:50;inset:0 auto 0 0;width:min(290px,86vw);box-shadow:10px 0 30px #0004}.ws-side:not(.ws-open){display:none}.ws-menu{display:inline-flex}.ws-main .wrap{padding:16px}.ws-top{padding:12px}.ws-search{max-width:180px}}@media(prefers-reduced-motion:reduce){.ws-link{transition:none}}
</style></head><body><div class="ws-layout"><aside class="ws-side" id="ws-side" aria-label="Navegación principal"><div class="ws-brand">MR עדולם<small>CONTROL CENTER · WORKSPACE</small></div><nav id="ws-nav"><section class="ws-group"><h2>GENERAL</h2><a href="/" class="ws-link" data-route="/">Inicio</a><a href="/workspace" class="ws-link" data-route="/workspace">Mapa operativo</a><a href="/work-queue" class="ws-link" data-route="/work-queue">Bandejas de trabajo</a><a href="/health-desk" class="ws-link" data-route="/health-desk">Health Desk</a><a href="/integration-matrix" class="ws-link" data-route="/integration-matrix">Integraciones</a></section><section class="ws-group"><h2>COMERCIO</h2><a href="/orders" class="ws-link" data-route="/orders">Pedidos</a>${cancelReviewLink(session)?'<a href="/cancellation-reviews" class="ws-link" data-route="/cancellation-reviews">Revisión de cancelaciones</a>':""}${webCashLink(session)?'<a href="/payments/web-pickup" class="ws-link" data-route="/payments/web-pickup">Cobros de retiro web</a>':""}<a href="/customers" class="ws-link" data-route="/customers">Clientes</a><a href="/catalog" class="ws-link" data-route="/catalog">Catálogo</a><a href="/credit" class="ws-link" data-route="/credit">Crédito</a><a href="/returns" class="ws-link" data-route="/returns">Devoluciones</a>${cashLogLink(session)?'<a href="/reports/cash-log" class="ws-link" data-route="/reports/cash-log">Consulta de caja</a>':""}</section><section class="ws-group"><h2>OPERACIONES</h2><a href="/inventory-adjustments" class="ws-link" data-route="/inventory-adjustments">Inventario</a><a href="/purchases" class="ws-link" data-route="/purchases">Compras</a><a href="/fulfillment" class="ws-link" data-route="/fulfillment">Entregas</a><a href="/traceability" class="ws-link" data-route="/traceability">Trazabilidad</a><a href="/quality-control" class="ws-link" data-route="/quality-control">Calidad</a></section><section class="ws-group"><h2>PROVEEDORES Y PRODUCCIÓN</h2><a href="/suppliers" class="ws-link" data-route="/suppliers">Proveedores</a><a href="/manufacturers" class="ws-link" data-route="/manufacturers">Fabricantes</a><a href="/product-specifications" class="ws-link" data-route="/product-specifications">Especificaciones</a><a href="/production" class="ws-link" data-route="/production">Producción</a><a href="/landed-cost" class="ws-link" data-route="/landed-cost">Costeo</a><a href="/vendor-review" class="ws-link" data-route="/vendor-review">Revisión</a><a href="/sourcing" class="ws-link" data-route="/sourcing">Sourcing</a><a href="/supplier-evaluations" class="ws-link" data-route="/supplier-evaluations">Evaluaciones</a></section><section class="ws-group"><h2>INTELIGENCIA</h2><a href="/product-intelligence" class="ws-link" data-route="/product-intelligence">Inteligencia</a><a href="/assortment-decisions" class="ws-link" data-route="/assortment-decisions">Decisiones</a><a href="/economic-readiness" class="ws-link" data-route="/economic-readiness">Políticas</a></section></nav></aside><div class="ws-main"><div class="ws-top"><a class="ws-skip" href="#main-content">Saltar al contenido</a><button class="ws-menu" type="button" aria-controls="ws-side" aria-expanded="false"">☰ Menú</button><input class="ws-search" type="search" placeholder="Buscar módulo…" aria-label="Buscar módulo" aria-controls="ws-nav""><span id="ws-search-status" role="status" aria-live="polite" class="ws-search-status"></span><span class="user">${esc(session.actor)}</span><form method="post" action="/logout"><input type="hidden" name="csrf" value="${esc(session.csrf)}"><button class="ghost">Salir</button></form></div><main class="wrap" id="main-content">${content}</main></div></div><script src="/assets/workspace.js" defer></script></body></html>`;
}

function recoveryOrigin() {
  if (Bun.env.STAFF_RECOVERY_ENABLED !== "true") return null;
  const raw = Bun.env.STAFF_RECOVERY_ORIGIN || "";
  try {
    const origin = new URL(raw);
    const localQa = origin.protocol === "http:" && origin.hostname === "127.0.0.1";
    if (origin.origin === raw && !origin.username && !origin.password &&
        (origin.protocol === "https:" || localQa)) return raw;
  } catch {}
  return null;
}

function loginPage(message=""){
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Acceso · MR עדולם</title><style>${css}</style></head><body><main class="login"><div class="eyebrow">Acceso privado</div><h1>MR עדולם Control Center</h1><p class="meta">Usa tu identidad individual de StaffUser. Las acciones quedan vinculadas a tu usuario y permisos.</p>${message?`<div class="notice">${esc(message)}</div>`:""}<form method="post" action="/login"><label>Correo<input type="email" name="email" autocomplete="username" required maxlength="254"></label><label>Contraseña<input type="password" name="password" autocomplete="current-password" required maxlength="256"></label><button>Entrar</button></form><p class="meta"><strong>¿Olvidaste la contraseña?</strong> Solicita ayuda al responsable autorizado de MR עדולם desde tu correo registrado. No compartas tu contraseña ni códigos. ${recoveryOrigin()?"Si recibes un enlace de recuperación, ábrelo completo desde tu correo.":"El envío por correo no está habilitado en este panel."}</p></main></body></html>`;
}

function setupPage(){
  return loginPage("El Control Center requiere CATALOG_API_URL para usar la identidad de StaffUser del Commerce Core.");
}

function vendorLoginPage(message=""){
  return '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Portal de proveedor · MR</title><style>'+css+'</style></head><body><main class="login"><div class="eyebrow">Portal de proveedor</div><h1>Tu catálogo en MR</h1><p class="meta">Este acceso es independiente del Control Center administrativo.</p>'+(message?'<div class="notice">'+esc(message)+'</div>':'')+'<form method="post" action="/vendor/login"><label>Correo<input type="email" name="email" required maxlength="254"></label><label>Contraseña<input type="password" name="password" required maxlength="256"></label><button>Entrar</button></form></main></body></html>';
}

function vendorAcceptPage(token:string,invitation:any,message=""){
  const email=String(invitation?.email||"");
  const supplier=String(invitation?.supplierName||"Proveedor");
  return '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Activar catálogo · MR</title><style>'+css+'</style></head><body><main class="login"><div class="eyebrow">Invitación de proveedor</div><h1>'+esc(supplier)+'</h1><p class="meta">Crea tu acceso para administrar únicamente el catálogo de tu negocio.</p>'+(message?'<div class="notice">'+esc(message)+'</div>':'')+'<form method="post" action="/vendor/accept"><input type="hidden" name="token" value="'+esc(token)+'"><label>Correo<input type="email" name="email" value="'+esc(email)+'" required maxlength="254"></label><label>Nombre<input name="displayName" required maxlength="120"></label><label>Contraseña<input type="password" name="password" required minlength="12" maxlength="256"></label><label>Confirmar contraseña<input type="password" name="confirmPassword" required minlength="12" maxlength="256"></label><button>Crear acceso</button></form></main></body></html>';
}

async function vendorCatalogPage(url:URL,session:VendorSession){
  const result=await api("/v1/vendor/catalog",{cookieHeader:session.cookieHeader});
  if(!result.response?.ok)return vendorLoginPage("No se pudo cargar tu catálogo.");
  const rows:any[]=Array.isArray(result.body?.data)?result.body.data:[];
  const n=url.searchParams.get("n")||"";
  const msg=n==="created"?"Producto guardado como borrador.":n==="submitted"?"Producto enviado a revisión.":n==="error"?"No se pudo completar la acción.":"";
  const cards=rows.length?rows.map((p:any)=>{
    const variants=Array.isArray(p.variants)?p.variants:[];
    const images=Array.isArray(p.images)?p.images:[];
    const first=variants[0]||{};
    const submit=(p.review_status==="DRAFT"||p.review_status==="REJECTED")
      ?'<form method="post" action="/vendor/products/'+Number(p.id)+'/submit"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><button>Enviar a revisión</button></form>'
      :"";
    return '<article class="item"><div class="item-head"><div><div class="eyebrow">'+esc(session.user.supplierName||"Proveedor")+'</div><h3>'+esc(p.name)+'</h3><div class="meta">'+esc(p.category||"Sin categoría")+' · '+esc(p.brand||"Sin marca")+' · SKU '+esc(first.sku||"—")+' · '+esc(first.currency||"HNL")+' '+esc(first.price||"0")+'</div><div class="meta">'+images.length+' imagen(es)</div></div><span class="pill">'+esc(p.review_status||p.status)+'</span></div>'+(p.review_note?'<div class="notice">'+esc(p.review_note)+'</div>':'')+'<div style="margin-top:10px">'+submit+'</div></article>';
  }).join(""):'<div class="panel empty">Todavía no has agregado productos.</div>';

  return '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mi catálogo · MR</title><style>'+css+'</style></head><body><header><b>MR · Portal de proveedor</b><span class="user">'+esc(session.user.displayName||session.user.email)+'</span><form method="post" action="/vendor/logout"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><button class="ghost">Salir</button></form></header><main class="wrap"><div class="eyebrow">Mi catálogo</div><h1>'+esc(session.user.supplierName||"Proveedor")+'</h1>'+(msg?'<div class="notice">'+esc(msg)+'</div>':'')+'<section class="panel" style="margin-bottom:14px"><h3>Agregar producto</h3><p class="meta">Se guarda como borrador. Al enviarlo a revisión, MR decide si se publica.</p><form method="post" action="/vendor/products" class="toolbar"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><label>Nombre<input name="name" required maxlength="180"></label><label>Categoría<input name="category" maxlength="120"></label><label>Marca<input name="brand" maxlength="120"></label><label>SKU<input name="sku" required maxlength="100"></label><label>Precio HNL<input name="price" type="number" min="0" step=".01" required></label><label>Costo<input name="cost" type="number" min="0" step=".01"></label><label>Talla<input name="size" maxlength="80"></label><label>Color<input name="color" maxlength="80"></label><label>Stock<input name="stock" type="number" min="0" step="1" value="0"></label><label>Imagen (URL)<input name="imageUrl" type="url" required maxlength="1000" placeholder="https://..."></label><button>Guardar borrador</button></form></section><section class="queue">'+cards+'</section></main></body></html>';
}


function bootstrapPage(message=""){
  return '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Crear administrador · MR עדולם</title><style>'+css+'</style></head><body><main class="login"><div class="eyebrow">Configuración inicial</div><h1>Crear primer administrador</h1><p class="meta">Este formulario funciona una sola vez. Tu contraseña se envía directamente al Commerce Core y no se guarda en el Control Center.</p>'+(message?'<div class="notice">'+esc(message)+'</div>':'')+'<form method="post"><label>Correo<input type="email" name="email" autocomplete="username" required maxlength="254"></label><label>Nombre<input type="text" name="displayName" autocomplete="name" required maxlength="120"></label><label>Contraseña de administrador<input type="password" name="password" autocomplete="new-password" required minlength="12" maxlength="256"></label><label>Confirmar contraseña<input type="password" name="confirmPassword" autocomplete="new-password" required minlength="12" maxlength="256"></label><button>Crear administrador</button></form><p class="meta" style="margin-top:16px"><a href="/login">Volver al inicio de sesión</a></p></main></body></html>';
}

function suggestedAction(kind:string){
  return ({
    product_request:"Buscar disponibilidad, comparar proveedores y evaluar incorporación al catálogo.",
    notify:"Revisar reposición y contactar cuando exista stock.",
    supplier:"Evaluar catálogo, precios, MOQ, tiempos y confiabilidad.",
    partnership:"Clasificar propuesta y asignar responsable comercial.",
    support:"Responder, resolver y cerrar con trazabilidad."
  } as Record<string,string>)[kind]||"Revisar y clasificar.";
}

function csvCell(v:unknown){
  const x=String(v??"");
  return /[",\n]/.test(x)?'"'+x.replace(/"/g,'""')+'"':x;
}

async function operationalContextForSession(session:Session){
  const permissions:string[]=Array.isArray(session.user?.permissions)
    ? session.user.permissions.filter((permission:unknown):permission is string=>typeof permission==="string")
    : [];
  const snapshots=await loadOperationalSnapshots(permissions,async (path:string)=>{
    const response=await api(path,{cookieHeader:session.cookieHeader});
    return {ok:Boolean(response.response?.ok),body:response.body};
  });
  return {permissions,snapshots};
}

async function operationalOverviewForSession(session:Session){
  const {permissions,snapshots}=await operationalContextForSession(session);
  // Reuse the exact same authorized API snapshots for the home cards and queue.
  return renderOperationalOverview(permissions,snapshots)+
    renderPriorityQueue(permissions,snapshots,{compact:true});
}

async function dashboard(url:URL,session:Session){
  const overview=await operationalOverviewForSession(session);
  const permissions=Array.isArray(session.user?.permissions)?session.user.permissions:[];
  if(!permissions.includes("inquiries.read"))return shell(overview,session);
  const canManageInquiries=permissions.includes("inquiries.write");
  const query=new URLSearchParams();
  for(const key of ["status","kind","q"]){
    const value=(url.searchParams.get(key)||"").slice(0,key==="q"?120:32);
    if(value)query.set(key,value);
  }

  const result=await api(
    "/v1/internal/control-center/dashboard"+(query.size?"?"+query.toString():""),
    {cookieHeader:session.cookieHeader}
  );

  if(result.response?.status===403){
    return shell(overview+`<div class="panel empty"><h2>Bandeja restringida</h2><p>No hay acceso a las intenciones en esta ubicación.</p></div>`,session);
  }
  if(!result.response?.ok){
    return shell(overview+`<div class="panel empty"><h2>Intenciones no disponibles</h2><p>No se pudo consultar la bandeja.</p></div>`,session);
  }

  const data=result.body||{};
  const rows:any[]=Array.isArray(data.inquiries)?data.inquiries:[];
  const events:any[]=Array.isArray(data.events)?data.events:[];
  const demand:any[]=Array.isArray(data.demand)?data.demand:[];
  const restock:any[]=Array.isArray(data.restock)?data.restock:[];
  const supplierCats:any[]=Array.isArray(data.supplierCategories)?data.supplierCategories:[];
  const historyRows:any[]=Array.isArray(data.history)?data.history:[];
  const opportunities:any[]=Array.isArray(data.opportunities)?data.opportunities:[];
  const s:any=data.summary||{};
  const opp:any=data.opportunitySummary||{};

  const ev=Object.fromEntries(events.map((x:any)=>[x.event_name,Number(x.count)||0]));
  const historyBy=new Map<number,any[]>();
  for(const h of historyRows){
    const id=Number(h.inquiry_id);
    const arr=historyBy.get(id)||[];
    if(arr.length<8){arr.push(h);historyBy.set(id,arr)}
  }

  const list=(items:any[])=>items.length
    ?`<ol>${items.map(x=>`<li><b>${esc(x.item)}</b><span class="score">${esc(x.count)}</span></li>`).join("")}</ol>`
    :`<p class="meta">Aún sin señales suficientes.</p>`;

  const ctaRate=(ev.cta_click||0)?Math.round((ev.intent_submit||0)/(ev.cta_click||1)*100):0;
  const checkoutRate=(ev.add_to_cart||0)?Math.round((ev.checkout_start||0)/(ev.add_to_cart||1)*100):0;

  const intelligence=`<div class="intel-grid"><section class="intel-card"><div class="eyebrow" style="color:#d8b96d">Demanda no cubierta</div><h3>Productos solicitados</h3>${list(demand)}</section><section class="intel-card"><div class="eyebrow" style="color:#d8b96d">Reposición</div><h3>Interés por disponibilidad</h3>${list(restock)}</section><section class="intel-card"><div class="eyebrow" style="color:#d8b96d">Sourcing</div><h3>Oferta de proveedores</h3>${list(supplierCats)}</section></div><div class="panel" style="margin-top:12px"><div class="eyebrow">Conversión de intención</div><p class="meta">CTA → solicitud: <b>${ctaRate}%</b> · Carrito → checkout: <b>${checkoutRate}%</b>.</p></div>`;

  const metrics=`
    <div class="grid">
      <div class="metric"><span>Nuevas</span><b>${Number(s.new_count)||0}</b></div>
      <div class="metric"><span>Solicitudes producto</span><b>${Number(s.product_requests)||0}</b></div>
      <div class="metric"><span>Proveedores</span><b>${Number(s.suppliers)||0}</b></div>
      <div class="metric"><span>Últimas 24 h</span><b>${Number(s.last_24h)||0}</b></div>
      <div class="metric"><span>Sin asignar</span><b>${Number(s.unassigned)||0}</b></div>
      <div class="metric"><span>Nuevas &gt;24h</span><b>${Number(s.overdue_new)||0}</b></div>
      <div class="metric"><span>Oportunidades abiertas</span><b>${Number(opp.open_count)||0}</b></div>
    </div>
    <div class="panel" style="margin-top:12px"><div class="eyebrow">Embudo · 7 días</div><p class="meta">Vistas ${ev.page_view||0} · CTA ${ev.cta_click||0} · Intenciones ${ev.intent_submit||0} · Carrito ${ev.add_to_cart||0} · Checkout ${ev.checkout_start||0}</p></div>`;

  const opts=(set:string[],value:string)=>set
    .map(x=>`<option value="${x}" ${x===value?"selected":""}>${esc(labels[x]||x)}</option>`)
    .join("");

  const items=rows.length?rows.map((r:any)=>`
    <article class="item">
      <div class="item-head"><div><span class="pill ${Number(r.priority)>=2?"high":""}">${esc(labels[r.kind]||r.kind)}</span><h3>#${r.id} · ${esc(r.name)}</h3><div class="meta">${esc(r.contact)} · País de contacto: ${esc(r.country_code||"Sin indicar")} · ${new Date(r.created_at).toLocaleString("es-HN")}${r.product_name?" · "+esc(r.product_name):""}</div></div><span class="pill">${esc(labels[r.status]||r.status)}</span></div>
      <div class="message">${esc(r.message||"Sin mensaje")}</div>
      ${r.more_units?.quantityMeaning==="total_requested"?`<div class="suggest"><b>Solicitud de cantidad total: ${Number(r.more_units.totalQuantity)} unidades</b><br>${esc(r.more_units.productName)} · SKU ${esc(r.more_units.sku)} · Talla ${esc(r.more_units.size||"—")} · Color ${esc(r.more_units.color||"—")}<br>${r.more_units_response?"Respuesta registrada. ":"Respuesta pendiente. "}Contacto autorizado solamente para esta solicitud; no es un pedido ni confirma stock, precio o plazo.</div>`:""}
      ${r.more_units?.deliveryIntent?.kind==="delivery_quote"&&r.more_units.deliveryIntent.quoteStatus==="pending"?`<div class="suggest"><b>Destino de entrega solicitado:</b> ${esc([r.more_units.deliveryIntent.city,r.more_units.deliveryIntent.region,r.more_units.deliveryIntent.countryName].filter(Boolean).join(", "))}${r.more_units.deliveryIntent.preferredCarrier?`<br>Paquetería preferida (sin confirmar): ${esc(r.more_units.deliveryIntent.preferredCarrier)}`:""}${r.more_units.deliveryIntent.preferredMode?`<br>Modalidad preferida (sin confirmar): ${esc(({CONSOLIDATED:"Consolidada",STANDARD:"Estándar",EXPRESS:"Exprés",FLEXIBLE:"Flexible, comparar opciones"} as Record<string,string>)[r.more_units.deliveryIntent.preferredMode]||"Sin confirmar")}`:""}<br>Envío por cotizar. No hay tarifa, cobertura ni plazo confirmado. La respuesta de precio del producto no incluye transporte.</div>`:""}

      ${Bun.env.ENABLE_INQUIRY_SHIPPING_CHOICES==="true"&&r.more_units?.deliveryIntent?.kind==="delivery_quote"?`<p><a href="/inquiries/${Number(r.id)}/shipping-choices">Gestionar cotización de envío</a></p>`:""}
      ${r.more_units?.quantityMeaning==="total_requested"?`<div class="panel"><b>Respuesta al cliente</b>
        ${r.more_units_response?`<p>Revisión ${Number(r.more_units_response.revision)} · ${esc(({confirmed:"Cantidad confirmada",unconfirmed:"Sin confirmar",unavailable:"No disponible"} as Record<string,string>)[r.more_units_response.availability]||"Sin confirmar")} · Cantidad total: ${esc(r.more_units_response.confirmedQuantity??"Sin confirmar")} · Precio unitario: ${r.more_units_response.unitPriceMinor==null?"Sin confirmar":esc(hnlMinor(r.more_units_response.unitPriceMinor))} · Fecha: ${esc(r.more_units_response.readyDate||"Sin confirmar")}</p><p>${esc(r.more_units_response.message||"")}</p>`:"<p>Sin respuesta registrada.</p>"}
        ${canManageInquiries?`<form class="actions" method="post" action="/inquiries/${r.id}/more-units-response">
        <input type="hidden" name="csrf" value="${esc(session.csrf)}"><input type="hidden" name="key" value="${crypto.randomUUID()}"><input type="hidden" name="expectedRevision" value="${Number(r.more_units_response?.revision||0)}">
        <label>Disponibilidad<select name="availability" required><option value="">Seleccionar</option><option value="confirmed">Cantidad confirmada</option><option value="unconfirmed">Aún no confirmada</option><option value="unavailable">No disponible</option></select></label>
        <label>Cantidad total confirmada (no adicional)<input type="number" name="quantity" min="1" max="${Number(r.more_units.totalQuantity)}" step="1"></label>
        <label>Precio por unidad HNL (opcional)<input name="unitPrice" inputmode="decimal" placeholder="Sin confirmar"></label>
        <label>Fecha de disponibilidad confirmada (opcional)<input type="date" name="readyDate"></label>
        <label>Mensaje visible para el cliente (opcional)<textarea name="message" maxlength="500"></textarea></label>
        <label><input type="checkbox" name="confirmed" value="yes" required> Confirmo que esta respuesta es verificable. No reserva ni genera pedido, pago o mensaje externo.</label>
        <button>Registrar respuesta visible</button></form><p>Si no confirmas unidades, deja cantidad, precio y fecha vacíos.</p>`:"<p>Solo consulta.</p>"}</div>`:""}
      <div class="suggest"><b>Acción sugerida:</b> ${esc(suggestedAction(r.kind))}</div>
      <details><summary class="meta">Datos estructurados</summary><pre class="meta">${esc(JSON.stringify(r.metadata||{},null,2))}</pre></details>
      ${(historyBy.get(Number(r.id))||[]).length?`<details><summary class="meta">Historial interno</summary>${(historyBy.get(Number(r.id))||[]).map((h:any)=>`<div class="meta" style="padding:6px 0;border-bottom:1px solid #eee5d9"><b>${esc(h.actor)}</b> · ${esc(labels[h.from_status]||h.from_status||"—")} → ${esc(labels[h.to_status]||h.to_status||"—")} · ${new Date(h.created_at).toLocaleString("es-HN")}${h.note?`<br>${esc(h.note)}`:""}</div>`).join("")}</details>`:""}
      ${canManageInquiries?`<form class="actions" method="post" action="/inquiries/${r.id}/update">
        <input type="hidden" name="csrf" value="${esc(session.csrf)}">
        <label>Estado<select name="status">${opts([...statuses],r.status)}</select></label>
        <label>Prioridad<select name="priority">${[0,1,2,3].map(x=>`<option value="${x}" ${x===Number(r.priority)?"selected":""}>${x}</option>`).join("")}</select></label>
        <label>Asignado a<input name="assigned_to" maxlength="120" value="${esc(r.assigned_to||"")}"></label>
        <label>Notas internas<textarea name="internal_notes" maxlength="4000">${esc(r.internal_notes||"")}</textarea></label>
        <button>Guardar</button>
      </form>`:""}
      ${canManageInquiries&&["product_request","notify","supplier","partnership"].includes(r.kind)?`<form method="post" action="/inquiries/${r.id}/opportunity" style="margin-top:10px"><input type="hidden" name="csrf" value="${esc(session.csrf)}"><button class="ghost">Crear oportunidad</button></form>`:""}
    </article>`).join(""):`<div class="panel empty">No hay intenciones con estos filtros.</div>`;

  const q=(url.searchParams.get("q")||"").slice(0,120);
  const kind=(url.searchParams.get("kind")||"").slice(0,32);
  const status=(url.searchParams.get("status")||"").slice(0,32);

  const opportunityPanel=opportunities.length
    ?`<div class="panel" style="margin-top:12px"><div class="eyebrow">Oportunidades abiertas</div>${opportunities.map((o:any)=>`<p class="meta"><b>${esc(o.title)}</b> · ${esc(o.opportunity_type)} · ${esc(o.owner||"sin asignar")}</p>`).join("")}</div>`
    :"";

  return shell(overview+`
    <section id="inquiries" aria-label="Bandeja de intenciones">
    <div class="eyebrow">Bandeja de Intenciones</div>
    <h1>Señales del mercado convertidas en trabajo.</h1>
    <p class="meta">Sesión individual StaffUser · permisos efectivos del Commerce Core.</p>
    ${metrics}${intelligence}${opportunityPanel}
    <form class="toolbar" method="get">
      <a href="/export/inquiries.csv" style="align-self:center;text-decoration:none;font-weight:900;color:#705b27">Exportar CSV ↓</a>
      <input type="search" name="q" value="${esc(q)}" placeholder="Buscar nombre, contacto o mensaje">
      <select name="kind"><option value="">Todos los tipos</option>${["product_request","notify","supplier","partnership","support"].map(x=>`<option value="${x}" ${x===kind?"selected":""}>${esc(labels[x])}</option>`).join("")}</select>
      <select name="status"><option value="">Todos los estados</option>${opts([...statuses],status)}</select>
      <button>Filtrar</button>
    </form>
    <section class="queue">${items}</section></section>
  `,session);
}


function opsNotice(url:URL){
  const n=url.searchParams.get("n")||"";
  const messages:Record<string,string>={
    created:"Creado correctamente.",
    updated:"Actualizado correctamente.",
    action:"Acción completada.",
    error:"No se pudo completar la acción.",
    cancellation_review:"Este pedido tiene gestión de pago asociada. Requiere revisión financiera antes de cancelar; no se ha registrado ningún reembolso.",
    fulfillment_required:"Gestiona el avance de este pedido en Entregas.",
    pickup_payment_required:"Confirma el pago completo del retiro antes de entregar la pieza.",
    pickup_dispatch_not_allowed:"El retiro en tienda no requiere despacho.",
    order_payment_required:"Confirma el pago completo antes de completar el pedido.",
    cancellation_review_active:"Hay una solicitud de cancelación activa. No avances preparación ni entrega."
  };
  return messages[n]?'<div class="notice">'+esc(messages[n])+'</div>':"";
}

function shippingQuoteMoney(v:any,currency:any){if(!Number.isSafeInteger(v)||v<0||!["HNL","USD"].includes(currency))return "Sin confirmar";const n=BigInt(v);return currency+" "+(n/100n).toString()+"."+(n%100n).toString().padStart(2,"0")}
const shippingLevelLabels:Record<string,string>={CONSOLIDATED:"Consolidada",STANDARD:"Estándar",EXPRESS:"Exprés"};
async function shippingQuotePage(id:number,session:Session){
 const r=await api(`/v1/internal/inquiries/${id}/shipping-choices`,{cookieHeader:session.cookieHeader});
 if(!r.response?.ok)return shell('<h1>Cotización de envío no disponible</h1><p>Regresa a la bandeja y verifica acceso y versión.</p><a href="/?kind=product_request">Volver a solicitudes</a>',session);
 const d=r.body,dest=d.destination||{},rows=(d.currentQuote?.groups||[]).flatMap((g:any)=>g.options||[]),selected=d.selection?.selectedOption;
 const options=rows.map((o:any)=>'<article class="item"><b>'+esc(shippingLevelLabels[o.serviceLevel]||"Modalidad")+' · '+esc(o.carrierName)+' · '+esc(o.carrierServiceName)+'</b><p>'+esc(shippingQuoteMoney(o.shippingMinor,o.currency))+' · preparación '+esc(o.preparation.minMinutes)+'–'+esc(o.preparation.maxMinutes)+' min · tránsito '+esc(o.transit.minMinutes)+'–'+esc(o.transit.maxMinutes)+' min</p><p>Vence UTC: '+esc(o.validUntil)+(o.consolidationCutoffAt?' · Corte UTC '+esc(o.consolidationCutoffAt):'')+'</p></article>').join("");
 const fields=Object.entries(shippingLevelLabels).map(([level,title])=>{
 const n=(name:string)=>level+"_"+name;
 return '<fieldset class="panel"><legend>'+esc(title)+'</legend><label><input type="checkbox" name="'+n("enabled")+'" value="yes"> Incluir opción verificada</label><div class="toolbar"><label>Transportista<input name="'+n("carrierName")+'" maxlength="160"></label><label>Servicio confirmado<input name="'+n("carrierServiceName")+'" maxlength="160"></label><label>Modalidad de transporte<select name="'+n("fulfillmentModality")+'"><option value="">Selecciona</option><option value="LOCAL_DELIVERY">Entrega local</option><option value="COURIER">Paquetería</option></select></label><label>Precio del envío<input name="'+n("price")+'" inputmode="decimal" placeholder="Sin estimar"></label><label>Moneda<select name="'+n("currency")+'"><option value="">Selecciona</option><option>HNL</option><option>USD</option></select></label><label>Preparación mínima (min)<input name="'+n("prepMin")+'" type="number" min="0" step="1"></label><label>Preparación máxima (min)<input name="'+n("prepMax")+'" type="number" min="0" step="1"></label><label>Tránsito mínimo (min)<input name="'+n("transitMin")+'" type="number" min="0" step="1"></label><label>Tránsito máximo (min)<input name="'+n("transitMax")+'" type="number" min="0" step="1"></label><label>Distancia confirmada (metros; opcional)<input name="'+n("distanceMeters")+'" type="number" min="0" step="1"></label><label>Vencimiento UTC<input name="'+n("validUntil")+'" placeholder="AAAA-MM-DDTHH:mm:ss.sssZ"></label>'+(level==="CONSOLIDATED"?'<label>Corte confirmado UTC<input name="'+n("cutoff")+'" placeholder="AAAA-MM-DDTHH:mm:ss.sssZ"></label>':'')+'<label>Versión de política (referencia)<input name="'+n("policyVersion")+'" maxlength="128"></label><label>Evidencia privada (identificador, no datos personales)<input name="'+n("verificationReference")+'" maxlength="128"></label></div></fieldset>';
 }).join("");
 const withdraw=d.canWithdraw?'<form method="post" action="/inquiries/'+id+'/shipping-choices/withdraw" class="panel"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><input type="hidden" name="key" value="'+crypto.randomUUID()+'"><input type="hidden" name="expectedRevision" value="'+Number(d.expectedRevision)+'"><label><input type="checkbox" name="confirmed" value="yes" required> Confirmo retirar todas las opciones vigentes sin reemplazo. El envío vuelve a estar por cotizar; la solicitud de producto sigue abierta.</label><button>Retirar cotización de envío</button></form>':'';
 const form=d.canRecord&&d.origins?.length?'<form method="post" action="/inquiries/'+id+'/shipping-choices"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><input type="hidden" name="key" value="'+crypto.randomUUID()+'"><input type="hidden" name="expectedRevision" value="'+Number(d.expectedRevision)+'"><label>Origen confirmado<select name="originLocationId" required><option value="">Selecciona</option>'+d.origins.map((l:any)=>'<option value="'+Number(l.id)+'">'+esc(l.name)+'</option>').join("")+'</select></label><label>Referencia privada del paquete verificado<input name="parcelProfileReference" required maxlength="128"></label>'+fields+'<label><input type="checkbox" name="confirmed" value="yes" required> Confirmo transportista, cobertura del destino indicado, paquete, precio total del envío, política, tiempos y vigencia. Si falta algún dato, no cotizo. No es pedido ni reserva.</label><button>Registrar nueva revisión de cotización</button></form>':'<p>Sin permiso, origen habilitado o destino verificable para cotizar.</p>';
 return shell('<h1>Cotización de envío</h1><p>Solicitud #'+id+' · '+esc(d.productName)+' · '+esc(d.quantity)+' unidades</p><p>Destino indicado: '+esc([dest.city,dest.region,dest.countryName].filter(Boolean).join(", "))+'</p><p>Solo transporte. El precio de producto no incluye envío. No confirma compras, despacho ni cargos.</p><a href="/?kind=product_request">Volver a solicitudes</a><h2>Revisión vigente #'+Number(d.expectedRevision)+'</h2>'+(options||'<p>Sin opciones vigentes verificadas.</p>')+(selected?'<p>Preferencia registrada por el cliente: '+esc(shippingLevelLabels[selected.serviceLevel]||"Modalidad")+' · '+esc(shippingQuoteMoney(selected.shippingMinor,selected.currency))+'. No es pedido.</p>':'')+withdraw+form,session);
}
function shippingQuoteForm(fd:FormData){
 const get=(name:string)=>String(fd.get(name)||"").trim();
 const num=(name:string)=>/^\d{1,9}$/.test(get(name))?Number(get(name)):null;
 const money=(name:string)=>{const raw=get(name).replace(",",".");if(!/^\d{1,12}(\.\d{1,2})?$/.test(raw))return null;const [whole,frac=""]=raw.split(".");return Number(whole)*100+Number(frac.padEnd(2,"0"))};
 const options=Object.keys(shippingLevelLabels).filter(level=>get(level+"_enabled")==="yes").map(level=>{const n=(name:string)=>level+"_"+name;return {serviceLevel:level,fulfillmentModality:get(n("fulfillmentModality")),carrierName:get(n("carrierName")),carrierServiceName:get(n("carrierServiceName")),policyVersion:get(n("policyVersion")),verificationReference:get(n("verificationReference")),shippingMinor:money(n("price")),currency:get(n("currency")),distanceMeters:get(n("distanceMeters"))?num(n("distanceMeters")):null,preparation:{minMinutes:num(n("prepMin")),maxMinutes:num(n("prepMax"))},transit:{minMinutes:num(n("transitMin")),maxMinutes:num(n("transitMax"))},validUntil:get(n("validUntil")),consolidationCutoffAt:level==="CONSOLIDATED"?get(n("cutoff")):null}});
 return {expectedRevision:num("expectedRevision"),originLocationId:num("originLocationId"),parcelProfileReference:get("parcelProfileReference"),confirmed:get("confirmed")==="yes",options};
}

function hnlMinor(value:unknown,currency="HNL"){
  const amount=(Number(value)||0)/100;
  return (currency==="HNL"?"L ":currency+" ")+amount.toLocaleString("es-HN",{minimumFractionDigits:2,maximumFractionDigits:2});
}

function cashLogLink(session:Session){
  const permissions=Array.isArray(session.user?.permissions)?session.user.permissions:[];
  return permissions.includes("reports.read")&&permissions.includes("payments.read")?'<p><a href="/reports/cash-log">Consulta de caja</a></p>':"";
}
function exactHnl(minor:unknown){
  if(!/^-?\d+$/.test(String(minor)))return "Por verificar";
  const n=BigInt(String(minor)),abs=n<0n?-n:n;
  return (n<0n?"−":"")+"L "+(abs/100n).toLocaleString("es-HN")+"."+(abs%100n).toString().padStart(2,"0");
}
async function cashLogPage(url:URL,session:Session){
  const loc=url.searchParams.get("locationId"),date=url.searchParams.get("date");
  const query=new URLSearchParams();
  if(loc!==null)query.set("locationId",loc);
  if(date!==null)query.set("date",date);
  const r=await api("/v1/internal/reports/cash-log?"+query.toString(),{cookieHeader:session.cookieHeader});
  const title='<div class="eyebrow">Finanzas · Consulta</div><h1>Movimientos de caja</h1>';
  if(!r.response?.ok)return shell(title+'<section class="panel"><p>Consulta no disponible para esa ubicación o fecha.</p><a href="/reports/cash-log">Volver a seleccionar</a></section>',session);
  const locations:any[]=r.body.locations||[],d=r.body.report;
  const options=locations.map(l=>'<option value="'+Number(l.id)+'" '+(Number(l.id)===Number(loc)?'selected':'')+'>'+esc(l.name)+(l.active?"":" (inactiva)")+'</option>').join("");
  const form='<form class="toolbar phone-form" method="get" action="/reports/cash-log"><label>Ubicación<select name="locationId" required><option value="">Elige una ubicación</option>'+options+'</select></label><label>Fecha de registro (Honduras)<input type="date" name="date" value="'+esc(r.body.date)+'" max="'+esc(r.body.today)+'" min="2000-01-01" required></label><button>Consultar movimientos</button></form>';
  if(!d)return shell(title+'<section class="panel">'+form+'</section><p>Elige ubicación y día de registro para consultar. Sin modificaciones de caja.</p>',session);
  const labels:Record<string,string>={CASH_RECEIVED:"Efectivo registrado",CASH_REFUND:"Reembolso registrado",LEGACY_REVIEW:"Pago histórico por revisar"};
  const reviews:any[]=Array.isArray(r.body.reviews)?r.body.reviews:[];
  const latest=reviews[0];
  const reviewHistory=reviews.map(x=>'<article class="item"><h3>Constancia #'+esc(x.id)+' · '+(x.reviewRequired?"Requiere revisión":"Coincidencia aritmética")+'</h3><p>Referencia esperada: '+esc(exactHnl(x.expectedMinor))+' · Final contado: '+esc(exactHnl(x.countedMinor))+' · Diferencia: '+esc(exactHnl(x.differenceMinor))+'</p><p>Inicial: '+esc(exactHnl(x.openingMinor))+' · Otros movimientos declarados: '+esc(exactHnl(x.otherMinor))+'</p><p>Entradas de referencia: '+esc(exactHnl(x.report?.received_minor))+' · Reembolsos de referencia: '+esc(exactHnl(x.report?.refunded_minor))+'</p><p class="meta">Operador #'+esc(x.staffUserId)+' · '+esc(new Date(x.recordedAt).toLocaleString("es-HN",{timeZone:"America/Tegucigalpa",dateStyle:"medium",timeStyle:"short"}))+(x.previousId?' · Revisión de #'+esc(x.previousId):'')+'</p>'+(x.note?'<p>Nota: '+esc(x.note)+'</p>':'')+'</article>').join("");
  const hidden=Object.entries({csrf:session.csrf,key:crypto.randomUUID(),locationId:r.body.locationId,date:r.body.date,reportDigest:r.body.reportDigest,previousId:latest?.id||""}).map(([k,v])=>'<input type="hidden" name="'+k+'" value="'+esc(v)+'">').join("");
  const reviewForm=r.body.canRecordReview?'<section class="panel"><h2>Registrar revisión de arqueo</h2><p>Referencia esperada = efectivo inicial + diferencia documentada del día + otros movimientos declarados. Indica efectivo contado real, no ingresos previstos. La diferencia se calcula al guardar; no cambia el saldo ni cierra caja.</p><form class="toolbar phone-form" method="post" action="/reports/cash-log/reviews">'+hidden+'<label>Efectivo inicial contado (L)<input name="opening" inputmode="decimal" required pattern="[0-9]+([.,][0-9]{1,2})?"></label><label>Efectivo final contado (L)<input name="counted" inputmode="decimal" required pattern="[0-9]+([.,][0-9]{1,2})?"></label><label>Otros movimientos netos declarados (L)<input name="other" inputmode="decimal" value="0.00" required pattern="-?[0-9]+([.,][0-9]{1,2})?"></label><p>Positivo si hubo entrada, negativo si hubo salida; 0 si no hubo otros movimientos. No se crean cargos.</p><label>Nota de revisión (obligatoria si hay diferencias, incidencias u otra revisión; sin datos personales)<textarea name="note" maxlength="240"></textarea></label><label><input type="checkbox" name="confirmed" value="yes" required> Confirmo que los conteos corresponden a la ubicación y fecha seleccionadas.</label><button>Guardar constancia de revisión</button></form></section>':'<p>Tu sesión permite consultar, no registrar el arqueo.</p>';
  const reviewPanel='<section class="panel"><h2>Constancias de revisión</h2><p>La coincidencia numérica no demuestra un cierre físico o fiscal.</p>'+(latest&&latest.reportDigest!==r.body.reportDigest?'<p role="status">Los registros o pendientes cambiaron desde la última revisión. Es necesario cotejarlos de nuevo.</p>':'')+(reviewHistory||'<p>No hay constancias para esta fecha.</p>')+'</section>'+reviewForm;
  const rows=(Array.isArray(d.records)?d.records:[]).map((x:any)=>'<article class="item"><h3>'+esc(labels[x.kind]||x.kind)+' · '+esc(exactHnl(x.amountMinor))+'</h3><p>'+esc(x.reference)+' · '+esc(x.channel)+'</p><p class="meta">Registro: '+esc(new Date(x.registeredAt).toLocaleString("es-HN",{timeZone:"America/Tegucigalpa",dateStyle:"medium",timeStyle:"short"}))+(x.disbursedOn?' · Devolución informada: '+esc(x.disbursedOn):'')+'</p></article>').join("");
  const metrics='<section class="grid" aria-label="Movimientos del día"><div class="metric"><span>Entradas con constancia</span><b>'+esc(exactHnl(d.received_minor))+'</b><p>'+esc(d.received_count)+' registros</p></div><div class="metric"><span>Reembolsos con constancia</span><b>'+esc(exactHnl(d.refunded_minor))+'</b><p>'+esc(d.refund_count)+' registros</p></div><div class="metric"><span>Diferencia documentada</span><b>'+esc(exactHnl(d.net_minor))+'</b><p>No es saldo de caja física</p></div><div class="metric"><span>Histórico por revisar</span><b>'+esc(exactHnl(d.review_minor))+'</b><p>'+esc(d.review_count)+' registros excluidos de entradas</p></div></section>';
  const pending='<section class="panel"><h2>Pendientes actuales (no históricos)</h2><p>Efectivo pendiente registrado: '+esc(exactHnl(d.pending_minor))+' · '+esc(d.pending_count)+' pagos. No constituye dinero recibido.</p><p>Devoluciones físicas sin constancia de reintegro: '+esc(d.unresolved_returns_count)+ '</p><p>Cancelaciones previas a la entrega autorizadas sin constancia de devolución: '+esc(d.unresolved_paid_cancellations_count??'Por verificar')+'</p><p>Pagos en estado cobrado sin evento PAID: '+esc(d.missing_paid_history_count)+'</p></section>';
  return shell(title+'<p>Consulta operativa en lempiras. Registros de Honduras, no utilidad, facturación fiscal ni saldo físico de la caja. Solo se suman entradas con constancia explícita; los pagos históricos no verificados se separan.</p><section class="panel">'+form+'</section>'+metrics+'<p>Reembolsos registrados este día cuya fecha declarada de entrega fue otra: '+esc(d.refund_other_day_count)+'.</p>'+pending+reviewPanel+'<h2>Últimos 50 movimientos del día</h2><p>Total de registros: '+esc(d.record_count)+'. Los totales incluyen todos los registros elegibles.</p><section class="queue">'+(rows||'<div class="panel">No hay movimientos registrados para este día.</div>')+'</section>',session);
}

function cancelReviewLink(session:Session){
 const permissions=Array.isArray(session.user?.permissions)?session.user.permissions:[];
 return ["orders.read","orders.cancel","payments.read"].every(p=>permissions.includes(p))?'<p><a href="/cancellation-reviews">Revisión de cancelaciones</a></p>':"";
}
function webCashLink(session:Session){
 const permissions=Array.isArray(session.user?.permissions)?session.user.permissions:[];
 return permissions.includes("orders.read")&&permissions.includes("payments.read")?'<p><a href="/payments/web-pickup">Cobros de retiro web</a></p>':"";
}
function phoneLink(session:Session){
  const permissions=Array.isArray(session.user?.permissions)?session.user.permissions:[];
  return permissions.includes("orders.create")&&permissions.includes("orders.read")
    ? '<p><a href="/orders/phone">Registrar pedido por teléfono</a></p>' : "";
}

function phoneFields(d:any,session:Session){
  return Object.entries({csrf:session.csrf,key:d.key,locationId:d.locationId,variantId:d.variantId,expectedPriceMinor:d.expectedPriceMinor,quantity:d.quantity,name:d.name,phone:d.phone})
    .map(([k,v])=>'<input type="hidden" name="'+k+'" value="'+esc(v)+'">').join("");
}

function phoneDraft(fd:FormData){
  const d={key:String(fd.get("key")||""),locationId:Number(fd.get("locationId")),variantId:Number(fd.get("variantId")),expectedPriceMinor:Number(fd.get("expectedPriceMinor")),quantity:Number(fd.get("quantity")),name:String(fd.get("name")||"").trim(),phone:String(fd.get("phone")||"").trim()};
  return /^[0-9a-f-]{36}$/i.test(d.key)&&[d.locationId,d.variantId,d.expectedPriceMinor,d.quantity].every(Number.isSafeInteger)&&d.locationId>0&&d.variantId>0&&d.expectedPriceMinor>=0&&Number.isSafeInteger(d.expectedPriceMinor*d.quantity)&&d.quantity>=1&&d.quantity<=99&&d.name.length>0&&d.name.length<=120&&d.phone.length>0&&d.phone.length<=80 ? d : null;
}

const phoneHeading='<div class="eyebrow">Pedidos · Teléfono</div><h1>Registrar pedido telefónico</h1>';
async function phonePage(url:URL,session:Session){
  const locationId=Number(url.searchParams.get("locationId")||0);
  const q=(url.searchParams.get("q")||"").slice(0,100);
  const path="/v1/internal/orders/phone-options"+(locationId>0?"?locationId="+locationId+"&q="+encodeURIComponent(q):"");
  const r=await api(path,{cookieHeader:session.cookieHeader});
  if(!r.response?.ok)return shell(phoneHeading+'<div class="panel">No hay acceso a esta ubicación o el servicio no está disponible. <a href="/orders/phone">Volver</a></div>',session);
  const locations:any[]=r.body.locations||[], variants:any[]=r.body.variants||[], recent:any[]=r.body.recent||[];
  const options=locations.map(l=>'<option value="'+Number(l.id)+'" '+(Number(l.id)===locationId?'selected':'')+'>'+esc(l.name)+'</option>').join("");
  const find='<form method="get" action="/orders/phone" class="toolbar phone-form"><label>Ubicación<select name="locationId" required><option value="">Elige una ubicación</option>'+options+'</select></label><label>Nombre o SKU<input name="q" value="'+esc(q)+'" maxlength="100"></label><button>Consultar disponibilidad</button></form>';
  const choices=variants.map(v=>'<option value="'+Number(v.id)+':'+Number(v.price_minor)+'">'+esc([v.name,v.sku,v.size,v.color,hnlMinor(v.price_minor),v.available+' disponibles'].filter(x=>x!=null&&x!=="").join(" · "))+'</option>').join("");
  const form=locationId>0?(choices?'<section class="panel"><h2>Datos del pedido</h2><p>Una variante por pedido en este piloto. La disponibilidad se verifica nuevamente al reservar.</p><form method="post" action="/orders/phone/review" class="toolbar phone-form"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><input type="hidden" name="locationId" value="'+locationId+'"><input type="hidden" name="q" value="'+esc(q)+'"><label>Variante exacta<select name="variant" required><option value="">Elige una variante</option>'+choices+'</select></label><label>Cantidad<input name="quantity" type="number" min="1" max="99" value="1" required></label><label>Nombre del cliente<input name="name" maxlength="120" required></label><label>Teléfono<input name="phone" type="tel" maxlength="80" required></label><button>Revisar pedido</button></form></section>':'<section class="panel">No hay variantes disponibles para esta búsqueda. Prueba otro nombre o SKU.</section>'):'';
  const history=locationId>0?'<section class="panel"><h2>Últimos pedidos telefónicos de esta ubicación</h2><p>Si una confirmación se interrumpió, comprueba aquí antes de iniciar otro pedido.</p>'+ (recent.length?recent.map(o=>'<p><a href="/orders/phone/receipt/'+Number(o.id)+'">'+esc(o.order_number)+'</a> · '+esc(o.status)+' · '+esc(hnlMinor(o.grand_total_minor,o.currency))+'</p>').join(""):'<p>No hay pedidos telefónicos registrados.</p>')+'</section>':'';
  const ready=Array.isArray(r.body.readyPickupPending)?r.body.readyPickupPending:null;
  const readyTotal=Number(r.body.readyPickupPendingTotal||0);
  const readyPanel=locationId>0&&ready?'<section class="panel"><h2>Retiros listos sin efectivo registrado</h2><p>Revisa los acuerdos pendientes con los clientes. Estas reservas no vencen automáticamente; no implican que haya pasado un plazo. Si el cliente no retirará la prenda, gestiona la cancelación con el responsable autorizado.</p><p>Mostrando '+ready.length+' de '+esc(readyTotal)+' · actualización más antigua primero.</p>'+
    (ready.length?ready.map((o:any)=>'<p><a href="/orders/phone/receipt/'+Number(o.id)+'">'+esc(o.order_number)+'</a> · '+esc(new Date(o.pickup_updated_at).toLocaleString("es-HN",{timeZone:"America/Tegucigalpa",dateStyle:"medium",timeStyle:"short"}))+' (Honduras)</p>').join(""):'<p>No hay retiros listos con efectivo pendiente en esta ubicación.</p>')+'</section>':"";
  return shell(phoneHeading+'<p>Consulta existencias y registra una reserva. No se realiza ningún cobro ni se confirma una entrega.</p><section class="panel">'+find+'</section>'+form+readyPanel+history,session);
}

async function reviewPhone(fd:FormData,session:Session){
  const [variant,price]=String(fd.get("variant")||"").split(":");
  fd.set("variantId",variant||"");fd.set("expectedPriceMinor",price||"");fd.set("key",crypto.randomUUID());
  const d=phoneDraft(fd);
  if(!d)return html(shell(phoneHeading+'<p>Datos incompletos o cantidad inválida. <a href="/orders/phone">Volver</a></p>',session),400);
  const r=await api("/v1/internal/orders/phone-options?locationId="+d.locationId+"&q="+encodeURIComponent(String(fd.get("q")||"").slice(0,100)),{cookieHeader:session.cookieHeader});
  const v=r.response?.ok&&r.body.variants?.find((v:any)=>Number(v.id)===d.variantId&&Number(v.price_minor)===d.expectedPriceMinor);
  const loc=r.response?.ok&&r.body.locations?.find((l:any)=>Number(l.id)===d.locationId);
  if(!v||!loc||Number(v.available)<d.quantity)return html(shell(phoneHeading+'<p>El precio o la disponibilidad cambió. <a href="/orders/phone?locationId='+d.locationId+'">Consultar otra vez</a></p>',session),409);
  return html(shell(phoneHeading+'<section class="panel"><h2>Revisar antes de reservar</h2><p>'+esc(loc.name)+'</p><p>'+esc([v.name,v.sku,v.size,v.color].filter(Boolean).join(" · "))+'</p><p>'+esc(d.name)+' · '+esc(d.phone)+'</p><p>'+d.quantity+' × '+esc(hnlMinor(d.expectedPriceMinor))+'</p><h3>Subtotal de productos: '+esc(hnlMinor(d.expectedPriceMinor*d.quantity))+'</h3><p>Reserva temporal, pendiente de confirmación. Sin cobro, factura o entrega registrada.</p><form method="post" action="/orders/phone/confirm">'+phoneFields(d,session)+'<button>Confirmar reserva telefónica</button></form><p><a href="/orders/phone?locationId='+d.locationId+'">Volver sin reservar</a></p></section>',session));
}

async function phonePickupPanel(id:number,session:Session){
  const r=await api("/v1/internal/orders/phone/"+id+"/pickup-cash",{cookieHeader:session.cookieHeader});
  if(!r.response?.ok)return {html:"",managed:false};
  const d=r.body,actions=new Set(d.actions||[]);
  if(!d.managed&&!actions.has("CONFIGURE"))return {html:"",managed:false};
  const action="/orders/phone/receipt/"+id+"/pickup-cash";
  const form=(code:string,label:string,notice:string,extra="")=>actions.has(code)
    ? '<form method="post" action="'+action+'" class="toolbar phone-form"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><input type="hidden" name="action" value="'+code+'">'+extra+'<label><input type="checkbox" name="confirmed" value="yes" required> '+esc(notice)+'</label><button>'+esc(label)+'</button></form>':"";
  if(!d.managed)return {managed:false,html:'<section class="panel"><h2>Retiro en tienda y efectivo</h2><p>Se abrirá la preparación y se registrará el pago pendiente, sin realizar ningún cobro. Confirma la ubicación y el acuerdo con el cliente antes de continuar.</p>'+form("CONFIGURE","Configurar retiro y efectivo","El cliente acordó retirar en esta ubicación y pagar en efectivo.")+'</section>'};
  const pickupLabels:Record<string,string>={PENDING:"Por preparar",PREPARING:"En preparación",READY:"Listo para retirar",DELIVERED:"Retiro registrado",CANCELLED:"Cancelado"};
  const payLabels:Record<string,string>={PENDING:"Pendiente de recibir efectivo",PAID:"Efectivo registrado",CANCELLED:"Cancelado",REFUNDED:"Reembolsado",PARTIALLY_REFUNDED:"Reembolso parcial"};
  const payment=d.payment?'<p>Pago: '+esc(payLabels[d.payment.status]||d.payment.status)+' · '+esc(hnlMinor(d.payment.amountMinor,d.payment.currency))+'</p>'+(d.payment.reference?'<p>Referencia: '+esc(d.payment.reference)+'</p>':''):'<p>El estado financiero requiere permiso de lectura.</p>';
  const payFields='<label>Importe recibido en lempiras<input name="amount" inputmode="decimal" required pattern="[0-9]+([.,][0-9]{1,2})?" placeholder="'+esc((Number(d.payment?.amountMinor||0)/100).toFixed(2))+'"></label><label>Referencia de constancia<input name="reference" maxlength="160" required></label>';
  const readyHelp=d.pickup.status==="READY"&&d.payment?.status==="PENDING"
    ? '<p><strong>Prenda apartada sin efectivo registrado.</strong> La reserva no vence automáticamente. Revisa el acuerdo con el cliente. '+(actions.has("CANCEL")?'Si confirma que no retirará, puedes cancelar con motivo y devolver la prenda a disponibilidad.':'Si no retirará, solicita revisión al responsable autorizado para cancelar.')+'</p>'
    : d.pickup.status==="READY"&&d.payment?.status==="PAID" ? '<p>El efectivo ya está registrado. Si el cliente no retira, remite a revisión; no canceles ni reembolses desde este flujo.</p>' : "";
  return {managed:true,html:'<section class="panel"><h2>Retiro en tienda</h2><p>Preparación: '+esc(pickupLabels[d.pickup.status]||d.pickup.status)+' · Envío L 0.00</p>'+payment+readyHelp+(d.reservationReview?'<p>La reserva necesita revisión de inventario. No registres efectivo ni retires mercancía.</p>':'')+'<p>Estados separados. Registrar efectivo no emite factura ni confirma el retiro.</p>'+
    form("PREPARING","Iniciar preparación","Confirmo que inicia la preparación de la prenda.")+
    form("READY","Marcar listo para retirar","Verifiqué la prenda reservada y está lista.")+
    form("PAY_CASH","Registrar efectivo recibido","Recibí físicamente el importe indicado.",payFields)+
    form("COLLECT","Registrar retiro físico","Entregué la prenda al cliente y el pago está registrado.")+
    form("CANCEL","Cancelar retiro y liberar reserva","El cliente no retirará la prenda y no se recibió efectivo.",'<label>Motivo<input name="reason" maxlength="240" required></label>')+'</section>'};
}

async function phoneReceipt(id:number,session:Session){
  const r=await api("/v1/internal/orders/phone/"+id,{cookieHeader:session.cookieHeader});
  const o=r.response?.ok&&r.body.order;
  if(!o||o.channel!=="PHONE")return html(shell(phoneHeading+'<p>Pedido no disponible.</p>',session),404);
  const lines=(o.items||[]).map((i:any)=>'<p>'+esc(i.productName)+' · '+esc(i.sku)+' · '+esc(i.quantity)+' × '+esc(hnlMinor(i.unitPriceMinor,i.currency))+'</p>').join("");
  const expiry=(o.reservations||[]).filter((v:any)=>v.status==="ACTIVE").map((v:any)=>v.expiresAt).filter(Boolean).sort()[0];
  const deadline=expiry?'<p>Vencimiento de reserva registrada: '+esc(new Date(expiry).toLocaleString("es-HN",{timeZone:"America/Tegucigalpa",dateStyle:"medium",timeStyle:"short"}))+' (Honduras).</p>':"";
  const hidden='<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">';
  const action="/orders/phone/receipt/"+id+"/status";
  const isExpired=Boolean(expiry&&new Date(expiry).getTime()<=Date.now());
  const confirm=r.body.canConfirm&&!isExpired?'<section class="panel"><h2>Confirmar acuerdo con el cliente</h2><p>La reserva dejará de vencer automáticamente. No registra pago ni entrega.</p><form method="post" action="'+action+'" class="toolbar phone-form">'+hidden+'<input type="hidden" name="status" value="CONFIRMED"><label><input type="checkbox" name="confirmed" value="yes" required> El cliente confirmó el pedido.</label><button>Confirmar pedido</button></form></section>':"";
  const cancel=r.body.canCancel?'<section class="panel"><h2>Cancelar reserva</h2><p>Devuelve las piezas al inventario disponible sin registrar devolución de dinero.</p><form method="post" action="'+action+'" class="toolbar phone-form">'+hidden+'<input type="hidden" name="status" value="CANCELLED"><label>Motivo<input name="reason" required maxlength="240"></label><label><input type="checkbox" name="confirmed" value="yes" required> Confirmo que el pedido no se concretará.</label><button>Cancelar y liberar reserva</button></form></section>':"";
  const state:Record<string,string>={PENDING_CONFIRMATION:"Pendiente de confirmación",CONFIRMED:"Cliente confirmó",CANCELLED:"Cancelado",PROCESSING:"En preparación",READY:"Listo",SHIPPED:"Enviado",DELIVERED:"Entregado",COMPLETED:"Completado"};
  const pickup=await phonePickupPanel(id,session);
  const help=pickup.managed?"<p>Preparación, efectivo y retiro se registran por separado.</p>":r.body.linkedWorkflow?'<p>Este pedido tiene gestión de pago o entrega asociada. Usa el flujo correspondiente; no se permiten acciones rápidas aquí.</p>':o.status==="CONFIRMED"?'<p>Reserva confirmada; no vence automáticamente. Pago y entrega no se registran aquí.</p>':isExpired?'<p>La reserva venció; no la confirmes. Actualiza para consultar el estado.</p>':o.cancellationReason==="reservation_expired"?'<p>La reserva venció y se liberó.</p>':"";
  return html(shell(phoneHeading+'<section class="panel"><h2>Pedido '+esc(o.orderNumber)+'</h2><p>Estado: '+esc(state[o.status]||o.status)+' <span class="meta">'+esc(o.status)+'</span></p><p>Cliente: '+esc(o.customer?.name||"Sin nombre")+' · '+esc(o.customer?.phone||"Sin teléfono")+'</p>'+lines+'<h3>'+esc(hnlMinor(o.grandTotalMinor,o.currency))+'</h3>'+deadline+help+'<p>El resumen del pedido por sí solo no acredita pago ni entrega.</p><a href="/orders/phone?locationId='+Number(o.locationId)+'">Volver a pedidos telefónicos</a></section>'+confirm+cancel+pickup.html,session));
}

async function confirmPhone(fd:FormData,session:Session){
  const d=phoneDraft(fd);
  if(!d)return html(shell(phoneHeading+'<p>Datos inválidos.</p>',session),400);
  const r=await api("/v1/internal/orders/phone",{method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,idempotencyKey:d.key,body:{locationId:d.locationId,expectedPriceMinor:d.expectedPriceMinor,items:[{variantId:d.variantId,quantity:d.quantity}],customer:{name:d.name,phone:d.phone}}});
  if(r.response?.ok&&Number.isSafeInteger(r.body?.order?.id))return redirect("/orders/phone/receipt/"+r.body.order.id);
  if(!r.response||r.response.status>=500||r.response.ok)return html(shell(phoneHeading+'<section class="panel"><h2>Resultado por confirmar</h2><p>No inicies otro pedido. Reintenta esta misma reserva con la misma referencia.</p><form method="post" action="/orders/phone/confirm">'+phoneFields(d,session)+'<button>Comprobar la misma reserva</button></form></section>',session),503);
  const message:Record<string,string>={insufficient_stock:"Ya no hay cantidad suficiente.",variant_not_available:"La variante ya no está disponible.",price_changed:"El precio cambió. Confirma el precio actualizado antes de reservar.",idempotency_conflict:"La referencia ya se utilizó con otros datos. Comprueba los pedidos registrados antes de intentar otro."};
  return html(shell(phoneHeading+'<p>'+esc(message[r.body?.error]||"No se pudo registrar la reserva.")+'</p><a href="/orders/phone?locationId='+d.locationId+'">Consultar pedidos y disponibilidad</a>',session),r.response.status);
}

async function ordersPage(url:URL,session:Session){
  const result=await api("/v1/internal/orders",{cookieHeader:session.cookieHeader});
  if(result.response?.status===403)return shell('<div class="panel empty"><h2>Listado general no disponible para esta sesión</h2>'+phoneLink(session)+webCashLink(session)+cancelReviewLink(session)+cashLogLink(session)+'</div>',session);
  if(!result.response?.ok)return shell('<div class="panel empty"><h2>Pedidos no disponibles</h2></div>',session);
  const rows:any[]=Array.isArray(result.body?.data)?result.body.data:[];
  const next:Record<string,string[]>={
    PENDING_CONFIRMATION:["CONFIRMED","CANCELLED"],
    CONFIRMED:["PROCESSING","CANCELLED"],
    PROCESSING:["READY","CANCELLED"],
    READY:["SHIPPED","COMPLETED","CANCELLED"],
    SHIPPED:["DELIVERED"],
    DELIVERED:["COMPLETED"],
    COMPLETED:[],
    CANCELLED:[]
  };
  const cards=rows.length?rows.map((r:any)=>{
    const targets=(next[String(r.status)]||[]).filter(x=>!r.cancellation_review_active&&!r.address_review_active&&(x!=="CANCELLED"||!r.cancellation_requires_review)
      &&(!r.has_fulfillment||x==="CONFIRMED"||x==="CANCELLED"||(r.status==="DELIVERED"&&x==="COMPLETED")));
    const form=r.managed_phone_pickup?'<p><a href="/orders/phone/receipt/'+Number(r.id)+'">Gestionar retiro telefónico</a></p>':targets.length
      ?'<form method="post" action="/orders/'+Number(r.id)+'/status" class="toolbar"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><label>Nuevo estado<select name="status">'+targets.map(x=>'<option value="'+esc(x)+'">'+esc(x)+'</option>').join("")+'</select></label><label>Motivo<input name="reason" maxlength="240" placeholder="Opcional"></label><button>Actualizar</button></form>'
      :"";
    const cancellationHelp=r.cancellation_requires_review&&!r.managed_phone_pickup&&["PENDING_CONFIRMATION","CONFIRMED","PROCESSING","READY"].includes(r.status)?'<p>Cancelación con gestión de pago: requiere revisión financiera. No implica un reembolso.</p>':"";
    const addressHold=r.address_review_active?'<p><strong>Corrección de dirección activa.</strong> Preparación y despacho en pausa.</p>':"";
    const hold=r.cancellation_review_active?'<p><strong>Revisión de cancelación activa.</strong> No prepares ni entregues este pedido.</p>'+cancelReviewLink(session):"";
    const deliveryHelp=r.has_fulfillment&&!r.managed_phone_pickup&&["CONFIRMED","PROCESSING","READY","SHIPPED"].includes(r.status)?'<p><a href="/fulfillment">Continuar en Entregas</a></p>':"";
    return '<article id="order-'+Number(r.id)+'" class="item"><div class="item-head"><div><div class="eyebrow">'+esc(r.channel||"WEB")+'</div><h3>'+esc(r.order_number||("#"+r.id))+'</h3><div class="meta">'+esc(r.customer_name||"Cliente sin nombre")+' · '+esc(r.customer_phone||"Sin teléfono")+'</div></div><div><span class="pill">'+esc(r.status)+'</span><div style="margin-top:8px">'+esc(hnlMinor(r.grand_total_minor,r.currency||"HNL"))+'</div></div></div>'+form+cancellationHelp+hold+deliveryHelp+'</article>';
  }).join(""):'<div class="panel empty">Todavía no hay pedidos.</div>';
  return shell('<div class="eyebrow">Pedidos</div><h1>Ventas y estados de pedido</h1>'+phoneLink(session)+webCashLink(session)+cancelReviewLink(session)+cashLogLink(session)+opsNotice(url)+'<section class="queue">'+cards+'</section>',session);
}

async function customersPage(url:URL,session:Session){
  const result=await api("/v1/internal/customers",{cookieHeader:session.cookieHeader});
  if(result.response?.status===403)return shell('<div class="panel empty"><h2>Acceso insuficiente</h2><p>Falta permiso customers.read.</p></div>',session);
  if(!result.response?.ok)return shell('<div class="panel empty"><h2>Clientes no disponibles</h2></div>',session);
  const rows:any[]=Array.isArray(result.body?.data)?result.body.data:[];
  const cards=rows.length?rows.map((r:any)=>{
    const contacts=Array.isArray(r.contacts)?r.contacts:[];
    return '<article class="item"><h3>'+esc(r.displayName)+'</h3><div class="meta">Cliente #'+esc(r.id)+' · '+esc(r.customerType||"PERSON")+' · '+esc(r.status)+'</div><div class="meta">'+(contacts.length?contacts.map((x:any)=>esc(x.type)+": "+esc(x.value)).join(" · "):"Sin contactos registrados")+'</div></article>';
  }).join(""):'<div class="panel empty">Todavía no hay clientes.</div>';
  return shell('<div class="eyebrow">Clientes</div><h1>Directorio de clientes</h1>'+opsNotice(url)+'<section class="panel" style="margin-bottom:14px"><h3>Nuevo cliente</h3><form method="post" action="/customers" class="toolbar"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><label>Nombre<input name="displayName" required maxlength="160"></label><label>Tipo<select name="customerType"><option value="PERSON">Persona</option><option value="BUSINESS">Empresa</option></select></label><button>Crear cliente</button></form></section><section class="queue">'+cards+'</section>',session);
}

async function qualityControlPage(url:URL,session:Session){
  const permissions=new Set(Array.isArray(session.user?.permissions)?session.user.permissions:[]);
  const canManage=permissions.has("quality.manage");
  const canFinalize=permissions.has("quality.finalize");
  const inspectionId=Number(url.searchParams.get("inspectionId")||0);

  const [listResult,catalogResultApi,specResult]=await Promise.all([
    api("/v1/internal/quality-inspections",{cookieHeader:session.cookieHeader}),
    api("/v1/internal/catalog",{cookieHeader:session.cookieHeader}),
    api("/v1/internal/product-specifications",{cookieHeader:session.cookieHeader})
  ]);

  if(listResult.response?.status===403){
    return shell('<div class="panel empty"><h2>Acceso insuficiente</h2><p>Falta permiso quality.read.</p></div>',session);
  }
  if(!listResult.response?.ok||!catalogResultApi.response?.ok||!specResult.response?.ok){
    return shell('<div class="panel empty"><h2>Control de calidad no disponible</h2></div>',session);
  }

  const inspections:any[]=Array.isArray(listResult.body?.data)?listResult.body.data:[];
  const products:any[]=Array.isArray(catalogResultApi.body?.data)?catalogResultApi.body.data:[];
  const performance:any=performanceResult.response?.ok?performanceResult.body:null;
  const specs:any[]=Array.isArray(specResult.body?.data)?specResult.body.data:[];

  const n=url.searchParams.get("n")||"";
  const messages:any={
    created:"Inspección creada.",
    updated:"Inspección actualizada.",
    defect_created:"Defecto registrado.",
    defect_updated:"Defecto actualizado.",
    finalized:"Inspección finalizada.",
    error:"No se pudo completar la acción."
  };
  const notice=messages[n]?'<div class="notice">'+esc(messages[n])+'</div>':"";

  const targetOptions=products.map((p:any)=>{
    const productOption='<option value="PRODUCT:'+Number(p.id)+'">Producto · '+esc(p.name)+'</option>';
    const variants=(Array.isArray(p.variants)?p.variants:[]).map((v:any)=>
      '<option value="VARIANT:'+Number(v.id)+'">Variante · '+esc(p.name)+' · '+esc(v.sku)+' · '+esc(v.size||"sin talla")+' · '+esc(v.color||"sin color")+'</option>'
    ).join("");
    return productOption+variants;
  }).join("");

  const approvedSpecOptions=specs.filter((s:any)=>s.approvedVersion).map((s:any)=>
    '<option value="'+Number(s.approvedVersion.id)+'">'+esc(s.code)+' · v'+Number(s.approvedVersion.versionNo)+' · '+esc(s.productName||"Producto")+(s.sku?' · '+esc(s.sku):'')+'</option>'
  ).join("");

  const createForm=canManage&&targetOptions
    ?'<section class="panel" style="margin-bottom:18px"><h3>Nueva inspección</h3>'+
      '<p class="meta">El resultado se decide al finalizar. Registrar defectos no calcula PASS/FAIL automáticamente.</p>'+
      '<form method="post" action="/quality-control" class="actions">'+
        '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
        '<label>Tipo<select name="inspectionType" required><option value="SAMPLE">Sample</option><option value="PRE_PRODUCTION">Pre-production</option><option value="IN_PROCESS">In-process</option><option value="FINAL">Final</option><option value="RECEIVING">Receiving</option></select></label>'+
        '<label>Producto / variante<select name="target" required><option value="" selected disabled>Seleccionar</option>'+targetOptions+'</select></label>'+
        '<label>Specification aprobada<select name="specificationVersionId"><option value="">Sin specification</option>'+approvedSpecOptions+'</select></label>'+
        '<label>Referencia de muestra<input name="sampleReference" maxlength="240"></label>'+
        '<label>Cantidad inspeccionada<input name="inspectedQuantity" type="number" min="1" step="1" value="1" required></label>'+
        '<label>Referencia AQL<input name="aqlReference" maxlength="240" placeholder="Ej. AQL 2.5 / plan interno"></label>'+
        '<label>Evidencia<input name="evidenceReference" maxlength="1000"></label>'+
        '<label>Notas iniciales<textarea name="rationale" maxlength="4000"></textarea></label>'+
        '<button>Crear inspección</button>'+
      '</form></section>'
    :'';

  const cards=inspections.length?inspections.map((q:any)=>{
    const target=q.targetType==="VARIANT"
      ?esc(q.productName||"Producto")+' · '+esc(q.sku||"Variante")
      :esc(q.productName||"Producto");
    const spec=q.specificationVersion
      ?' · '+esc(q.specificationVersion.code)+' v'+Number(q.specificationVersion.versionNo)
      :' · sin specification';
    return '<article class="item"><div class="item-head"><div><div class="eyebrow">'+esc(q.inspectionType)+' · '+esc(q.targetType)+'</div>'+
      '<h3>'+target+'</h3><div class="meta">Cantidad '+Number(q.inspectedQuantity)+' · resultado '+esc(q.result)+spec+'</div></div>'+
      '<span class="pill">'+esc(q.status)+'</span></div>'+
      '<div style="margin-top:10px"><a class="ghost" href="/quality-control?inspectionId='+Number(q.id)+'" style="display:inline-flex;text-decoration:none;border-radius:999px;padding:10px 14px;font-weight:900">Abrir inspección</a></div></article>';
  }).join(""):'<div class="panel empty">Todavía no hay inspecciones.</div>';

  let detail="";
  if(Number.isSafeInteger(inspectionId)&&inspectionId>0){
    const detailResult=await api("/v1/internal/quality-inspections/"+inspectionId,{cookieHeader:session.cookieHeader});
    if(detailResult.response?.ok){
      const q=detailResult.body?.inspection||{};
      const defects:any[]=Array.isArray(detailResult.body?.defects)?detailResult.body.defects:[];

      const edit=q.status==="DRAFT"&&canManage
        ?'<details style="margin-top:12px"><summary>Editar inspección</summary>'+
          '<form method="post" action="/quality-control/'+Number(q.id)+'/update" class="actions" style="margin-top:10px">'+
            '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
            '<label>Referencia muestra<input name="sampleReference" maxlength="240" value="'+esc(q.sampleReference||"")+'"></label>'+
            '<label>Cantidad<input name="inspectedQuantity" type="number" min="1" step="1" required value="'+Number(q.inspectedQuantity||1)+'"></label>'+
            '<label>Referencia AQL<input name="aqlReference" maxlength="240" value="'+esc(q.aqlReference||"")+'"></label>'+
            '<label>Evidencia<input name="evidenceReference" maxlength="1000" value="'+esc(q.evidenceReference||"")+'"></label>'+
            '<label>Notas<textarea name="rationale" maxlength="4000">'+esc(q.rationale||"")+'</textarea></label>'+
            '<label>Nota de cambio<input name="changeNote" maxlength="1000"></label>'+
            '<button>Guardar borrador</button>'+
          '</form></details>'
        :'';

      const addDefect=q.status==="DRAFT"&&canManage
        ?'<section class="panel" style="margin-top:18px"><h3>Registrar defecto</h3>'+
          '<form method="post" action="/quality-control/'+Number(q.id)+'/defects" class="actions">'+
            '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
            '<label>Severidad<select name="severity"><option value="MINOR">Minor</option><option value="MAJOR">Major</option><option value="CRITICAL">Critical</option></select></label>'+
            '<label>Código<input name="defectCode" required maxlength="80"></label>'+
            '<label>Descripción<input name="description" required maxlength="1000"></label>'+
            '<label>Cantidad<input name="quantity" type="number" min="1" step="1" value="1" required></label>'+
            '<label>Evidencia<input name="evidenceReference" maxlength="1000"></label>'+
            '<button>Agregar defecto</button>'+
          '</form></section>'
        :'';

      const defectCards=defects.length?defects.map((d:any)=>{
        const editDefect=q.status==="DRAFT"&&canManage
          ?'<details style="margin-top:10px"><summary>Editar defecto</summary>'+
            '<form method="post" action="/quality-defects/'+Number(d.id)+'/update" class="actions" style="margin-top:10px">'+
              '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
              '<input type="hidden" name="inspectionId" value="'+Number(q.id)+'">'+
              '<label>Severidad<select name="severity"><option value="MINOR" '+(d.severity==="MINOR"?'selected':'')+'>Minor</option><option value="MAJOR" '+(d.severity==="MAJOR"?'selected':'')+'>Major</option><option value="CRITICAL" '+(d.severity==="CRITICAL"?'selected':'')+'>Critical</option></select></label>'+
              '<label>Código<input name="defectCode" required maxlength="80" value="'+esc(d.defectCode||"")+'"></label>'+
              '<label>Descripción<input name="description" required maxlength="1000" value="'+esc(d.description||"")+'"></label>'+
              '<label>Cantidad<input name="quantity" type="number" min="1" step="1" required value="'+Number(d.quantity||1)+'"></label>'+
              '<label>Evidencia<input name="evidenceReference" maxlength="1000" value="'+esc(d.evidenceReference||"")+'"></label>'+
              '<label style="display:flex;align-items:center;gap:8px"><input name="active" type="checkbox" style="width:auto" '+(d.active?'checked':'')+'> Activo</label>'+
              '<label>Nota de cambio<input name="changeNote" maxlength="1000"></label>'+
              '<button>Guardar defecto</button>'+
            '</form></details>'
          :'';
        return '<article class="item"><div class="item-head"><div><div class="eyebrow">'+esc(d.severity)+' · '+esc(d.defectCode)+'</div>'+
          '<h3>'+esc(d.description)+'</h3><div class="meta">Cantidad '+Number(d.quantity)+' · '+(d.active?'activo':'inactivo')+'</div></div>'+
          '<span class="pill">'+esc(d.severity)+'</span></div>'+editDefect+'</article>';
      }).join(""):'<div class="panel empty">No hay defectos registrados.</div>';

      const finalize=q.status==="DRAFT"&&canFinalize
        ?'<section class="panel" style="margin-top:18px"><h3>Finalizar inspección</h3>'+
          '<p class="meta">La decisión es humana. Los defectos observados son evidencia, no una regla automática de PASS/FAIL.</p>'+
          '<form method="post" action="/quality-control/'+Number(q.id)+'/finalize" class="actions">'+
            '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
            '<label>Resultado<select name="result" required><option value="" selected disabled>Seleccionar</option><option value="PASS">PASS</option><option value="CONDITIONAL">CONDITIONAL</option><option value="FAIL">FAIL</option></select></label>'+
            '<label>Razonamiento<textarea name="rationale" required minlength="8" maxlength="4000"></textarea></label>'+
            '<label>Nota de cierre<input name="note" maxlength="1000"></label>'+
            '<button>Finalizar inspección</button>'+
          '</form></section>'
        :'';

      const specText=q.specificationVersion
        ?esc(q.specificationVersion.code)+' v'+Number(q.specificationVersion.versionNo)+' · '+esc(q.specificationVersion.status)
        :'Sin specification vinculada';

      detail='<section style="margin-top:28px"><div class="eyebrow">'+esc(q.inspectionType)+' · '+esc(q.targetType)+'</div>'+
        '<h2>'+esc(q.productName||"Producto")+(q.sku?' · '+esc(q.sku):'')+'</h2>'+
        '<p class="meta">Estado '+esc(q.status)+' · resultado '+esc(q.result)+' · '+specText+'</p>'+
        '<p class="meta">Cantidad '+Number(q.inspectedQuantity)+' · AQL/ref '+esc(q.aqlReference||"—")+' · evidencia '+esc(q.evidenceReference||"—")+'</p>'+
        (q.rationale?'<div class="message">'+esc(q.rationale)+'</div>':'')+
        edit+addDefect+'<div class="queue" style="margin-top:18px">'+defectCards+'</div>'+finalize+'</section>';
    }else{
      detail='<div class="panel empty" style="margin-top:18px">No se pudo cargar la inspección.</div>';
    }
  }

  return shell(
    '<div class="eyebrow">W8 · Quality Control</div><h1>Inspecciones de calidad</h1>'+
    '<p class="meta">Registro humano contra evidencia y, cuando aplica, una specification inmutable. No mueve inventario ni ejecuta producción.</p>'+
    notice+createForm+'<section class="queue">'+cards+'</section>'+detail,
    session
  );
}


async function productSpecificationsPage(url:URL,session:Session){
  const permissions=new Set(Array.isArray(session.user?.permissions)?session.user.permissions:[]);
  const canManage=permissions.has("product_specs.manage");
  const canApprove=permissions.has("product_specs.approve");
  const specId=Number(url.searchParams.get("specId")||0);

  const [listResult,catalogResultApi]=await Promise.all([
    api("/v1/internal/product-specifications",{cookieHeader:session.cookieHeader}),
    api("/v1/internal/catalog",{cookieHeader:session.cookieHeader})
  ]);

  if(listResult.response?.status===403){
    return shell('<div class="panel empty"><h2>Acceso insuficiente</h2><p>Falta permiso product_specs.read.</p></div>',session);
  }
  if(!listResult.response?.ok||!catalogResultApi.response?.ok){
    return shell('<div class="panel empty"><h2>Especificaciones no disponibles</h2></div>',session);
  }

  const specs:any[]=Array.isArray(listResult.body?.data)?listResult.body.data:[];
  const products:any[]=Array.isArray(catalogResultApi.body?.data)?catalogResultApi.body.data:[];
  const n=url.searchParams.get("n")||"";
  const messages:any={
    created:"Especificación creada.",
    updated:"Especificación actualizada.",
    version_created:"Nueva versión creada.",
    version_updated:"Borrador actualizado.",
    approved:"Versión aprobada.",
    withdrawn:"Versión retirada.",
    error:"No se pudo completar la acción."
  };
  const notice=messages[n]?'<div class="notice">'+esc(messages[n])+'</div>':"";

  const targetOptions=products.map((p:any)=>{
    const productOption='<option value="PRODUCT:'+Number(p.id)+'">Producto · '+esc(p.name)+' · '+esc(p.commercial_model||"sin clasificar")+'</option>';
    const variants=(Array.isArray(p.variants)?p.variants:[]).map((v:any)=>
      '<option value="VARIANT:'+Number(v.id)+'">Variante · '+esc(p.name)+' · '+esc(v.sku)+' · '+esc(v.size||"sin talla")+' · '+esc(v.color||"sin color")+'</option>'
    ).join("");
    return productOption+variants;
  }).join("");

  const createForm=canManage&&targetOptions
    ?'<section class="panel" style="margin-bottom:18px"><h3>Nueva specification</h3>'+
      '<p class="meta">La serie identifica el documento técnico; las versiones contienen los snapshots. Crear la serie no modifica catálogo ni producción.</p>'+
      '<form method="post" action="/product-specifications" class="actions">'+
        '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
        '<label>Código<input name="code" required maxlength="80" placeholder="TECH-DRESS-001"></label>'+
        '<label>Título<input name="title" required maxlength="240"></label>'+
        '<label>Producto / variante<select name="target" required><option value="" selected disabled>Seleccionar</option>'+targetOptions+'</select></label>'+
        '<button>Crear specification</button>'+
      '</form></section>'
    :'';

  const cards=specs.length?specs.map((s:any)=>{
    const target=s.targetType==="VARIANT"
      ?esc(s.productName||"Producto")+' · '+esc(s.sku||"Variante")
      :esc(s.productName||"Producto");
    const approved=s.approvedVersion
      ?' · aprobada v'+Number(s.approvedVersion.versionNo)
      :' · sin versión aprobada';
    return '<article class="item"><div class="item-head"><div><div class="eyebrow">'+esc(s.code)+' · '+esc(s.targetType)+'</div>'+
      '<h3>'+esc(s.title)+'</h3><div class="meta">'+target+' · '+esc(s.commercialModel||"sin clasificar")+approved+'</div></div>'+
      '<span class="pill">'+(s.active?'ACTIVA':'INACTIVA')+'</span></div>'+
      '<div style="margin-top:10px"><a class="ghost" href="/product-specifications?specId='+Number(s.id)+'" style="display:inline-flex;text-decoration:none;border-radius:999px;padding:10px 14px;font-weight:900">Abrir versiones</a></div></article>';
  }).join(""):'<div class="panel empty">Todavía no hay specifications.</div>';

  let detail="";
  if(Number.isSafeInteger(specId)&&specId>0){
    const detailResult=await api("/v1/internal/product-specifications/"+specId,{cookieHeader:session.cookieHeader});
    if(detailResult.response?.ok){
      const spec=detailResult.body?.specification||{};
      const versions:any[]=Array.isArray(detailResult.body?.versions)?detailResult.body.versions:[];
      const jsonText=(value:any)=>esc(JSON.stringify(value||{},null,2));

      const specEdit=canManage
        ?'<details style="margin-top:12px"><summary>Editar serie</summary>'+
          '<form method="post" action="/product-specifications/'+Number(spec.id)+'/update" class="actions" style="margin-top:10px">'+
            '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
            '<label>Título<input name="title" required maxlength="240" value="'+esc(spec.title||"")+'"></label>'+
            '<label style="display:flex;align-items:center;gap:8px"><input name="active" type="checkbox" style="width:auto" '+(spec.active?'checked':'')+'> Activa</label>'+
            '<label>Nota de cambio<input name="changeNote" maxlength="1000"></label>'+
            '<button>Guardar serie</button>'+
          '</form></details>'
        :'';

      const cloneOptions=versions.map((v:any)=>
        '<option value="'+Number(v.id)+'">v'+Number(v.versionNo)+' · '+esc(v.status)+' · '+esc(v.changeSummary||"")+'</option>'
      ).join("");

      const newVersion=canManage&&spec.active
        ?'<section class="panel" style="margin-top:18px"><h3>Nueva versión</h3>'+
          '<form method="post" action="/product-specifications/'+Number(spec.id)+'/versions" class="actions">'+
            '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
            '<label>Clonar versión<select name="cloneVersionId"><option value="">Empezar vacía</option>'+cloneOptions+'</select></label>'+
            '<label>Resumen del cambio<input name="changeSummary" required minlength="5" maxlength="1000"></label>'+
            '<label>Materiales JSON<textarea name="materials" placeholder="{&quot;fabric&quot;:&quot;cotton&quot;}"></textarea></label>'+
            '<label>Medidas JSON<textarea name="measurements" placeholder="{}"></textarea></label>'+
            '<label>Construcción JSON<textarea name="construction" placeholder="{}"></textarea></label>'+
            '<label>Empaque JSON<textarea name="packaging" placeholder="{}"></textarea></label>'+
            '<label>Etiquetado JSON<textarea name="labeling" placeholder="{}"></textarea></label>'+
            '<label>Requisitos de calidad JSON<textarea name="qualityRequirements" placeholder="{}"></textarea></label>'+
            '<label>Notas<textarea name="notes" maxlength="4000"></textarea></label>'+
            '<button>Crear borrador</button>'+
          '</form></section>'
        :'';

      const versionCards=versions.length?versions.map((v:any)=>{
        const edit=v.status==="DRAFT"&&canManage
          ?'<details style="margin-top:12px"><summary>Editar borrador</summary>'+
            '<form method="post" action="/product-specification-versions/'+Number(v.id)+'/update" class="actions" style="margin-top:10px">'+
              '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
              '<label>Resumen del cambio<input name="changeSummary" required minlength="5" maxlength="1000" value="'+esc(v.changeSummary||"")+'"></label>'+
              '<label>Materiales JSON<textarea name="materials">'+jsonText(v.sections?.materials)+'</textarea></label>'+
              '<label>Medidas JSON<textarea name="measurements">'+jsonText(v.sections?.measurements)+'</textarea></label>'+
              '<label>Construcción JSON<textarea name="construction">'+jsonText(v.sections?.construction)+'</textarea></label>'+
              '<label>Empaque JSON<textarea name="packaging">'+jsonText(v.sections?.packaging)+'</textarea></label>'+
              '<label>Etiquetado JSON<textarea name="labeling">'+jsonText(v.sections?.labeling)+'</textarea></label>'+
              '<label>Requisitos de calidad JSON<textarea name="qualityRequirements">'+jsonText(v.sections?.qualityRequirements)+'</textarea></label>'+
              '<label>Notas<textarea name="notes" maxlength="4000">'+esc(v.notes||"")+'</textarea></label>'+
              '<label>Nota de edición<input name="changeNote" maxlength="1000"></label>'+
              '<button>Guardar borrador</button>'+
            '</form></details>'
          :'';

        const approve=v.status==="DRAFT"&&canApprove
          ?'<form method="post" action="/product-specification-versions/'+Number(v.id)+'/approve" class="toolbar" style="margin-top:10px">'+
            '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><label>Nota de aprobación<input name="note" maxlength="1000"></label><button>Aprobar v'+Number(v.versionNo)+'</button></form>'
          :'';

        const withdraw=v.status==="APPROVED"&&canApprove
          ?'<form method="post" action="/product-specification-versions/'+Number(v.id)+'/withdraw" class="toolbar" style="margin-top:10px">'+
            '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><label>Motivo<input name="note" required minlength="5" maxlength="1000"></label><button class="ghost">Retirar versión</button></form>'
          :'';

        return '<article class="item"><div class="item-head"><div><div class="eyebrow">v'+Number(v.versionNo)+' · '+esc(v.status)+'</div>'+
          '<h3>'+esc(v.changeSummary||"Sin resumen")+'</h3>'+
          '<div class="meta">Aprobación: '+esc(v.approvedBy?.displayName||"—")+' · '+esc(v.approvedAt||"—")+'</div></div>'+
          '<span class="pill">'+(v.technicalContentMutable?'EDITABLE':'INMUTABLE')+'</span></div>'+
          '<details style="margin-top:10px"><summary>Ver snapshot técnico</summary>'+
            '<div class="message"><b>Materiales</b><pre>'+jsonText(v.sections?.materials)+'</pre><b>Medidas</b><pre>'+jsonText(v.sections?.measurements)+'</pre><b>Construcción</b><pre>'+jsonText(v.sections?.construction)+'</pre><b>Empaque</b><pre>'+jsonText(v.sections?.packaging)+'</pre><b>Etiquetado</b><pre>'+jsonText(v.sections?.labeling)+'</pre><b>Calidad</b><pre>'+jsonText(v.sections?.qualityRequirements)+'</pre></div></details>'+
          edit+approve+withdraw+'</article>';
      }).join(""):'<div class="panel empty">Esta specification todavía no tiene versiones.</div>';

      detail='<section style="margin-top:28px"><div class="eyebrow">'+esc(spec.code||"")+' · '+esc(spec.targetType||"")+'</div>'+
        '<h2>'+esc(spec.title||"")+'</h2><p class="meta">'+esc(spec.productName||"Producto")+(spec.sku?' · '+esc(spec.sku):'')+' · modelo '+esc(spec.commercialModel||"sin clasificar")+'</p>'+
        '<p class="meta">Las versiones aprobadas son inmutables y no se aplican automáticamente a producción.</p>'+
        specEdit+newVersion+'<div class="queue" style="margin-top:18px">'+versionCards+'</div></section>';
    }else{
      detail='<div class="panel empty" style="margin-top:18px">No se pudo cargar la specification solicitada.</div>';
    }
  }

  return shell(
    '<div class="eyebrow">W8 · Producto propio</div><h1>Especificaciones técnicas</h1>'+
    '<p class="meta">Series versionadas con aprobación humana. Aprobar una versión no modifica catálogo, inventario ni producción.</p>'+
    notice+createForm+'<section class="queue">'+cards+'</section>'+detail,
    session
  );
}


async function traceabilityPage(url:URL,session:Session){
  const q=String(url.searchParams.get("q")||"").trim();
  const variantId=Number(url.searchParams.get("variantId")||0);

  const listResult=await api(
    "/v1/internal/provenance/variants"+(q?"?q="+encodeURIComponent(q):""),
    {cookieHeader:session.cookieHeader}
  );

  if(listResult.response?.status===403){
    return shell(
      '<div class="panel empty"><h2>Acceso insuficiente</h2><p>Falta permiso provenance.read.</p></div>',
      session
    );
  }
  if(!listResult.response?.ok){
    return shell(
      '<div class="panel empty"><h2>Trazabilidad no disponible</h2><p>No se pudo cargar el índice de variantes.</p></div>',
      session
    );
  }

  const variants:any[]=Array.isArray(listResult.body?.data)?listResult.body.data:[];
  const search=
    '<section class="panel" style="margin-bottom:18px"><form method="get" action="/traceability" class="toolbar">'+
      '<label>SKU o producto<input name="q" value="'+esc(q)+'" maxlength="120" placeholder="Buscar SKU o nombre"></label>'+
      '<button>Buscar</button>'+
    '</form></section>';

  const cards=variants.length?variants.map((v:any)=>
    '<article class="item"><div class="item-head"><div><div class="eyebrow">'+esc(v.sku||"SKU")+'</div>'+
    '<h3>'+esc(v.productName||"Producto")+'</h3>'+
    '<div class="meta">'+esc(v.category||"Sin categoría")+' · '+esc(v.size||"sin talla")+' · '+esc(v.color||"sin color")+' · '+esc(v.commercialModel||"sin clasificar")+'</div></div>'+
    '<a class="ghost" href="/traceability?variantId='+Number(v.id)+(q?'&q='+encodeURIComponent(q):'')+'" style="display:inline-flex;text-decoration:none;border-radius:999px;padding:10px 13px;font-weight:900">Abrir</a></div></article>'
  ).join(""):'<div class="panel empty">No hay variantes visibles para este scope.</div>';

  let detail="";
  if(variantId){
    const r=await api("/v1/internal/provenance/variants/"+variantId,{cookieHeader:session.cookieHeader});
    if(r.response?.ok){
      const body:any=r.body||{};
      const v:any=body.variant||{};
      const procurement:any[]=Array.isArray(body.authoritativeLineage?.procurement)
        ?body.authoritativeLineage.procurement:[];
      const production:any[]=Array.isArray(body.authoritativeLineage?.production)
        ?body.authoritativeLineage.production:[];
      const sources:any[]=Array.isArray(body.currentContext?.inventorySources)
        ?body.currentContext.inventorySources:[];
      const levels:any[]=Array.isArray(body.currentContext?.inventoryLevels)
        ?body.currentContext.inventoryLevels:[];
      const capabilities:any[]=Array.isArray(body.currentContext?.manufacturerCapabilities)
        ?body.currentContext.manufacturerCapabilities:[];
      const quality:any[]=Array.isArray(body.currentContext?.qualityContext)
        ?body.currentContext.qualityContext:[];

      const money=(minor:any,currency:string)=>
        esc(currency||"")+' '+(Number(minor||0)/100).toFixed(2);

      const procurementCards=procurement.length?procurement.map((x:any)=>{
        const lc=x.landedCost;
        const movement=x.inventoryMovement;
        return '<article class="item"><div class="eyebrow">GoodsReceipt '+esc(x.goodsReceipt?.receiptNumber||"")+'</div>'+
          '<h3>'+esc(x.purchaseOrder?.poNumber||"PO")+' · '+esc(x.purchaseOrder?.supplierName||"Proveedor")+'</h3>'+
          '<div class="meta">Origen '+esc(x.purchaseOrder?.originCountryCode||"—")+' · ubicación '+esc(x.goodsReceipt?.locationName||"—")+
          ' · '+Number(x.receiptEconomics?.quantityReceived||0)+' unidades · base '+money(x.receiptEconomics?.baseCostMinor,x.receiptEconomics?.currency)+'</div>'+
          '<div class="meta">Movimiento: '+(movement?esc(movement.reference)+' · '+Number(movement.quantity)+' unidades':'sin movimiento exacto encontrado')+'</div>'+
          '<div class="meta">Landed cost: '+(lc?esc(lc.caseCode)+' · '+esc(lc.status)+' · '+money(lc.allocatedCostMinor,lc.currency):'sin asignación explícita')+'</div>'+
          '</article>';
      }).join(""):'<div class="empty">Sin evidencia de procurement visible.</div>';

      const productionCards=production.length?production.map((x:any)=>{
        const lc=x.landedCost;
        return '<article class="item"><div class="eyebrow">ProductionLot '+esc(x.productionLot?.lotCode||"")+'</div>'+
          '<h3>'+esc(x.productionRun?.runCode||"Run")+' · '+esc(x.manufacturer?.name||"Fabricante")+'</h3>'+
          '<div class="meta">Spec '+esc(x.specificationVersion?.specificationCode||"")+' v'+Number(x.specificationVersion?.versionNo||0)+
          ' · estado lote '+esc(x.productionLot?.status||"")+' · producidas '+Number(x.productionLot?.producedQuantity||0)+'</div>'+
          '<div class="meta">Landed cost: '+(lc?esc(lc.caseCode)+' · '+esc(lc.status)+' · '+money(lc.allocatedCostMinor,lc.currency):'sin asignación explícita')+'</div>'+
          '</article>';
      }).join(""):'<div class="empty">Sin evidencia de producción visible.</div>';

      const sourceCards=sources.length?sources.map((x:any)=>
        '<article class="item"><b>'+esc(x.locationName||"Ubicación")+' · '+esc(x.sourceType||"")+'</b>'+
        '<div class="meta">Owner '+esc(x.economicOwnerType||"")+' · modo '+esc(x.commercialMode||"")+
        ' · proveedor '+esc(x.supplierName||"—")+' · estado '+esc(x.status||"")+'</div>'+
        '<div class="meta">Sin vínculo explícito a GoodsReceipt en v1.</div></article>'
      ).join(""):'<div class="empty">Sin InventorySource visible.</div>';

      const qualityCards=quality.length?quality.map((x:any)=>
        '<article class="item"><b>'+esc(x.inspectionType||"QC")+' · '+esc(x.result||"")+'</b>'+
        '<div class="meta">Inspection #'+Number(x.inspectionId||0)+' · '+esc(x.specificationVersion?.specificationCode||"sin spec")+
        ' · '+esc(String(x.finalizedAt||""))+'</div>'+
        '<div class="meta">Contexto compatible; no existe vínculo explícito a ProductionLot en v1.</div></article>'
      ).join(""):'<div class="empty">Sin QC final compatible.</div>';

      const capabilityCards=capabilities.length?capabilities.map((x:any)=>
        '<article class="item"><b>'+esc(x.manufacturer?.name||"Fabricante")+'</b>'+
        '<div class="meta">'+esc(x.targetType||"")+' · '+esc(x.manufacturerReference||"sin referencia")+
        ' · vínculo '+(x.linkActive?'activo':'inactivo')+'</div>'+
        '<div class="meta">Capacidad/provenance contextual; no prueba una corrida de producción.</div></article>'
      ).join(""):'<div class="empty">Sin ManufacturerLink contextual.</div>';

      const levelCards=levels.length?levels.map((x:any)=>
        '<article class="item"><b>'+esc(x.locationName||"Ubicación")+'</b>'+
        '<div class="meta">On hand '+Number(x.quantity||0)+' · reservado '+Number(x.reserved||0)+' · disponible '+Number(x.available||0)+'</div></article>'
      ).join(""):'<div class="empty">Sin inventario visible.</div>';

      detail='<section class="panel" style="margin-top:24px"><div class="eyebrow">W8 · Provenance</div>'+
        '<h2>'+esc(v.product?.name||"Producto")+' · '+esc(v.sku||"SKU")+'</h2>'+
        '<p class="meta">Trazabilidad derivada únicamente de claves autoritativas. Read-only; no se crean vínculos por texto, fecha o proximidad.</p>'+
        (!body.visibility?.productionVisible?'<div class="notice">Tu scope es por ubicación: se muestra procurement local; producción global permanece oculta porque ProductionRun no tiene location autoritativa.</div>':'')+
        '<div class="grid" style="margin-bottom:18px">'+
          '<div class="metric"><span>Recepciones</span><b>'+procurement.length+'</b></div>'+
          '<div class="metric"><span>Lotes producción</span><b>'+production.length+'</b></div>'+
          '<div class="metric"><span>Landed cost explícito</span><b>'+Number(body.authoritativeLineage?.landedCostAllocationCount||0)+'</b></div>'+
          '<div class="metric"><span>QC contexto</span><b>'+quality.length+'</b></div>'+
        '</div>'+
        '<h3>Lineage · Procurement</h3><div class="queue">'+procurementCards+'</div>'+
        '<h3 style="margin-top:20px">Lineage · Producción</h3><div class="queue">'+productionCards+'</div>'+
        '<h3 style="margin-top:20px">Inventario actual</h3><div class="queue">'+levelCards+'</div>'+
        '<h3 style="margin-top:20px">InventorySource · contexto</h3><div class="queue">'+sourceCards+'</div>'+
        '<h3 style="margin-top:20px">ManufacturerLink · contexto</h3><div class="queue">'+capabilityCards+'</div>'+
        '<h3 style="margin-top:20px">Quality Control · contexto</h3><div class="queue">'+qualityCards+'</div>'+
        '<div class="notice" style="margin-top:18px">Límites explícitos: QC no está enlazado a ProductionLot; InventorySource no está enlazado autoritativamente a GoodsReceipt. Esta vista no infiere esos edges.</div>'+
        '</section>';
    }else if(r.response?.status===403){
      detail='<div class="panel empty" style="margin-top:18px">La variante existe, pero su trazabilidad está fuera de tu scope.</div>';
    }else{
      detail='<div class="panel empty" style="margin-top:18px">No se pudo cargar la trazabilidad solicitada.</div>';
    }
  }

  return shell(
    '<div class="eyebrow">W8 · Provenance</div><h1>Trazabilidad</h1>'+
    '<p class="meta">Vista derivada de procurement, fabricación, costeo e inventario. No es un ledger independiente.</p>'+
    search+'<section class="queue">'+cards+'</section>'+detail,
    session
  );
}


async function landedCostPage(url:URL,session:Session){
  const permissions=new Set(Array.isArray(session.user?.permissions)?session.user.permissions:[]);
  const canManage=permissions.has("landed_cost.manage");
  const canFinalize=permissions.has("landed_cost.finalize");

  const [casesResult,sourcesResult]=await Promise.all([
    api("/v1/internal/landed-cost/cases",{cookieHeader:session.cookieHeader}),
    api("/v1/internal/landed-cost/sources",{cookieHeader:session.cookieHeader})
  ]);

  if(casesResult.response?.status===403){
    return shell('<div class="panel empty"><h2>Acceso insuficiente</h2><p>Falta permiso landed_cost.read.</p></div>',session);
  }
  if(!casesResult.response?.ok||!sourcesResult.response?.ok){
    return shell('<div class="panel empty"><h2>Costeo no disponible</h2><p>No se pudieron cargar casos o fuentes de landed cost.</p></div>',session);
  }

  const cases:any[]=Array.isArray(casesResult.body?.data)?casesResult.body.data:[];
  const receipts:any[]=Array.isArray(sourcesResult.body?.goodsReceipts)?sourcesResult.body.goodsReceipts:[];
  const runs:any[]=Array.isArray(sourcesResult.body?.productionRuns)?sourcesResult.body.productionRuns:[];
  const caseId=Number(url.searchParams.get("caseId")||0);

  const n=url.searchParams.get("n")||"";
  const messages:any={
    created:"Caso de landed cost creado.",
    updated:"Caso actualizado.",
    component_created:"Componente agregado.",
    component_updated:"Componente actualizado.",
    allocation_created:"Asignación registrada.",
    allocation_updated:"Asignación actualizada.",
    finalized:"Costeo finalizado e inmutable.",
    error:"No se pudo completar la acción."
  };
  const notice=messages[n]?'<div class="notice">'+esc(messages[n])+'</div>':"";

  const money=(minor:any,currency:string)=>
    esc(currency||"")+' '+(Number(minor||0)/100).toFixed(2);

  const sourceOptions=[
    ...receipts.filter((x:any)=>!x.landedCostCaseId).map((x:any)=>
      '<option value="GOODS_RECEIPT:'+Number(x.sourceId)+'">Recepción '+esc(x.label)+' · '+esc(x.supplierName||"Proveedor")+' · '+money(x.baseCostMinor,x.currency)+'</option>'
    ),
    ...runs.filter((x:any)=>!x.landedCostCaseId).map((x:any)=>
      '<option value="PRODUCTION_RUN:'+Number(x.sourceId)+'">Producción '+esc(x.label)+' · '+esc(x.productName||"Producto")+' · '+Number(x.quantityTotal||0)+' unidades</option>'
    )
  ].join("");

  const createForm=canManage&&sourceOptions
    ?'<section class="panel" style="margin-bottom:18px"><h3>Nuevo caso de landed cost</h3>'+
      '<p class="meta">Recepciones usan su moneda real. Production runs requieren declarar moneda. No se aplica FX.</p>'+
      '<form method="post" action="/landed-cost" class="actions">'+
        '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
        '<label>Código<input name="caseCode" required maxlength="100" placeholder="LC-2026-001"></label>'+
        '<label>Fuente<select name="source" required><option value="" selected disabled>Seleccionar</option>'+sourceOptions+'</select></label>'+
        '<label>Moneda para producción<input name="currency" maxlength="3" placeholder="HNL"></label>'+
        '<label>Notas<textarea name="notes" maxlength="4000"></textarea></label>'+
        '<button>Crear caso</button>'+
      '</form></section>'
    :'';

  const caseCards=cases.length?cases.map((x:any)=>{
    const t=x.totals||{};
    const source=x.source||{};
    return '<article class="item"><div class="item-head"><div><div class="eyebrow">'+esc(x.sourceType)+' · '+esc(x.status)+'</div>'+
      '<h3>'+esc(x.caseCode)+'</h3>'+
      '<div class="meta">'+esc(source.sourceLabel||"Fuente")+' · '+esc(x.currency)+' · componentes '+money(t.landedComponentsMinor,x.currency)+' · asignado '+money(t.allocatedMinor,x.currency)+'</div></div>'+
      '<span class="pill">'+esc(x.status)+'</span></div>'+
      '<div class="meta">Delta pendiente: '+money(t.allocationDeltaMinor,x.currency)+(t.sourceBaseCostMinor==null?'':' · costo base '+money(t.sourceBaseCostMinor,x.currency))+'</div>'+
      '<div style="margin-top:10px"><a class="ghost" href="/landed-cost?caseId='+Number(x.id)+'" style="display:inline-flex;text-decoration:none;border-radius:999px;padding:10px 13px;font-weight:900">Abrir costeo</a></div></article>';
  }).join(""):'<div class="panel empty">Todavía no hay casos de landed cost.</div>';

  let detail="";
  if(caseId){
    const r=await api("/v1/internal/landed-cost/cases/"+caseId,{cookieHeader:session.cookieHeader});
    if(r.response?.ok){
      const x:any=r.body?.landedCostCase||{};
      const lines:any[]=Array.isArray(r.body?.sourceLines)?r.body.sourceLines:[];
      const components:any[]=Array.isArray(x.components)?x.components:[];
      const allocations:any[]=Array.isArray(x.allocations)?x.allocations:[];
      const allocationByTarget=new Map(allocations.map((a:any)=>[Number(a.targetId),a]));
      const draft=x.status==="DRAFT";
      const totals=x.totals||{};

      const componentTypes=[
        ["FREIGHT","Flete"],["DUTY","Arancel"],["BROKERAGE","Agencia/aduana"],
        ["INSURANCE","Seguro"],["LOCAL_TRANSPORT","Transporte local"],
        ["PACKAGING","Empaque"],["MANUFACTURING","Manufactura"],["OTHER","Otro"]
      ];
      const componentOptions=(selected:string)=>componentTypes.map(([value,label])=>
        '<option value="'+value+'" '+(selected===value?'selected':'')+'>'+label+'</option>'
      ).join("");

      const addComponent=canManage&&draft
        ?'<form method="post" action="/landed-cost/'+caseId+'/components" class="actions" style="margin-top:12px">'+
          '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
          '<label>Tipo<select name="componentType">'+componentOptions("FREIGHT")+'</select></label>'+
          '<label>Monto '+esc(x.currency)+'<input name="amount" type="number" min="0" step="0.01" required></label>'+
          '<label>Descripción<input name="description" maxlength="1000"></label>'+
          '<button>Agregar componente</button></form>'
        :'';

      const componentCards=components.length?components.map((comp:any)=>{
        const edit=canManage&&draft
          ?'<details style="margin-top:8px"><summary>Editar componente</summary><form method="post" action="/landed-cost-components/'+Number(comp.id)+'/update" class="actions" style="margin-top:8px">'+
            '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><input type="hidden" name="caseId" value="'+caseId+'">'+
            '<label>Tipo<select name="componentType">'+componentOptions(String(comp.componentType))+'</select></label>'+
            '<label>Monto<input name="amount" type="number" min="0" step="0.01" value="'+(Number(comp.amountMinor)/100).toFixed(2)+'"></label>'+
            '<label>Descripción<input name="description" maxlength="1000" value="'+esc(comp.description||"")+'"></label>'+
            '<label style="display:flex;align-items:center;gap:8px"><input name="active" type="checkbox" style="width:auto" '+(comp.active?'checked':'')+'> Activo</label>'+
            '<label>Nota<input name="changeNote" maxlength="1000"></label><button>Guardar</button></form></details>'
          :'';
        return '<article class="item"><div class="item-head"><div><b>'+esc(comp.componentType)+'</b><div class="meta">'+money(comp.amountMinor,x.currency)+' · '+esc(comp.description||"Sin descripción")+'</div></div><span class="pill">'+(comp.active?'ACTIVO':'INACTIVO')+'</span></div>'+edit+'</article>';
      }).join(""):'<div class="empty">Sin componentes.</div>';

      const allocationCards=lines.length?lines.map((line:any)=>{
        const existing:any=allocationByTarget.get(Number(line.targetId));
        const targetLabel=(line.lotCode?esc(line.lotCode)+' · ':'')+esc(line.productName||"Producto")+' · '+esc(line.sku||"");
        const base=line.baseCostMinor==null?'Sin costo base de origen':('Base '+money(line.baseCostMinor,x.currency));
        const form=canManage&&draft
          ?'<form method="post" action="'+(existing?'/landed-cost-allocations/'+Number(existing.id)+'/update':'/landed-cost/'+caseId+'/allocations')+'" class="actions" style="margin-top:8px">'+
            '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><input type="hidden" name="caseId" value="'+caseId+'">'+
            (!existing?'<input type="hidden" name="targetId" value="'+Number(line.targetId)+'">':'')+
            '<label>Asignación '+esc(x.currency)+'<input name="amount" type="number" min="0" step="0.01" required value="'+(existing?(Number(existing.allocatedCostMinor)/100).toFixed(2):"0.00")+'"></label>'+
            '<label>Notas<input name="notes" maxlength="1000" value="'+esc(existing?.notes||"")+'"></label>'+
            (existing?'<label>Nota de cambio<input name="changeNote" maxlength="1000"></label>':'')+
            '<button>'+(existing?'Actualizar':'Asignar')+'</button></form>'
          :'';
        return '<article class="item"><div class="item-head"><div><b>'+targetLabel+'</b><div class="meta">'+Number(line.quantity)+' unidades · '+base+'</div></div><span class="pill">'+(existing?money(existing.allocatedCostMinor,x.currency):money(0,x.currency))+'</span></div>'+
          (existing?'<div class="meta">Total línea con landed cost: '+money(existing.totalCostMinor,x.currency)+(existing.exactUnitTotalCostMinor==null?'':' · unitario exacto '+money(existing.exactUnitTotalCostMinor,x.currency))+'</div>':'')+form+'</article>';
      }).join(""):'<div class="empty">La fuente no tiene líneas elegibles.</div>';

      const editCase=canManage&&draft
        ?'<form method="post" action="/landed-cost/'+caseId+'/update" class="toolbar" style="margin-top:12px"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><label>Notas<input name="notes" maxlength="4000" value="'+esc(x.notes||"")+'"></label><label>Nota de cambio<input name="changeNote" maxlength="1000"></label><button>Guardar notas</button></form>'
        :'';

      const finalize=canFinalize&&draft
        ?'<form method="post" action="/landed-cost/'+caseId+'/finalize" class="toolbar" style="margin-top:12px"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><label>Nota de finalización<input name="note" maxlength="1000"></label><button>Finalizar costeo</button></form>'
        :'';

      detail='<section class="panel" style="margin-top:24px"><div class="eyebrow">'+esc(x.caseCode)+' · '+esc(x.status)+'</div><h2>'+esc(x.source?.sourceLabel||"Fuente")+'</h2>'+
        '<p class="meta">Moneda '+esc(x.currency)+' · método MANUAL · sin FX. Finalizar no cambia inventario ni reescribe el costo de la fuente.</p>'+
        '<div class="grid" style="margin-bottom:16px">'+
          '<div class="metric"><span>Costo base</span><b>'+(totals.sourceBaseCostMinor==null?'—':money(totals.sourceBaseCostMinor,x.currency))+'</b></div>'+
          '<div class="metric"><span>Componentes</span><b>'+money(totals.landedComponentsMinor,x.currency)+'</b></div>'+
          '<div class="metric"><span>Asignado</span><b>'+money(totals.allocatedMinor,x.currency)+'</b></div>'+
          '<div class="metric"><span>Delta</span><b>'+money(totals.allocationDeltaMinor,x.currency)+'</b></div>'+
        '</div>'+editCase+
        '<h3 style="margin-top:20px">Componentes</h3><div class="queue">'+componentCards+'</div>'+addComponent+
        '<h3 style="margin-top:20px">Asignaciones</h3><div class="queue">'+allocationCards+'</div>'+finalize+
        '</section>';
    }else{
      detail='<div class="panel empty" style="margin-top:18px">No se pudo cargar el caso solicitado.</div>';
    }
  }

  return shell(
    '<div class="eyebrow">W8 · Costeo</div><h1>Landed cost</h1>'+
    '<p class="meta">Costeo interno por recepción o production run. Asignación manual, moneda explícita y cero FX implícito.</p>'+
    notice+createForm+'<section class="queue">'+caseCards+'</section>'+detail,
    session
  );
}


async function productionRunsPage(url:URL,session:Session){
  const permissions=new Set(Array.isArray(session.user?.permissions)?session.user.permissions:[]);
  const canManage=permissions.has("production_runs.manage");
  const canRelease=permissions.has("production_runs.release");

  const [runsResult,specsResult,linksResult,catalogResultApi]=await Promise.all([
    api("/v1/internal/production-runs",{cookieHeader:session.cookieHeader}),
    api("/v1/internal/product-specifications?active=true",{cookieHeader:session.cookieHeader}),
    api("/v1/internal/manufacturer-links?active=true",{cookieHeader:session.cookieHeader}),
    api("/v1/internal/catalog",{cookieHeader:session.cookieHeader})
  ]);

  if(runsResult.response?.status===403){
    return shell('<div class="panel empty"><h2>Acceso insuficiente</h2><p>Falta permiso production_runs.read.</p></div>',session);
  }
  if(!runsResult.response?.ok||!specsResult.response?.ok||!linksResult.response?.ok||!catalogResultApi.response?.ok){
    return shell('<div class="panel empty"><h2>Producción no disponible</h2><p>No se pudo cargar runs, specifications, fabricantes o catálogo.</p></div>',session);
  }

  const runs:any[]=Array.isArray(runsResult.body?.data)?runsResult.body.data:[];
  const specs:any[]=Array.isArray(specsResult.body?.data)?specsResult.body.data:[];
  const links:any[]=Array.isArray(linksResult.body?.data)?linksResult.body.data:[];
  const products:any[]=Array.isArray(catalogResultApi.body?.data)?catalogResultApi.body.data:[];

  const n=url.searchParams.get("n")||"";
  const messages:any={
    created:"Production run creado.",
    updated:"Production run actualizado.",
    lot_created:"Lote creado.",
    lot_updated:"Lote actualizado.",
    released:"Run liberado a producción.",
    started:"Producción iniciada.",
    completed:"Run completado.",
    cancelled:"Run cancelado.",
    lot_started:"Lote iniciado.",
    lot_completed:"Lote completado.",
    lot_cancelled:"Lote cancelado.",
    error:"No se pudo completar la acción."
  };
  const notice=messages[n]?'<div class="notice">'+esc(messages[n])+'</div>':"";

  const approvedSpecOptions=specs
    .filter((s:any)=>s.approvedVersion)
    .map((s:any)=>
      '<option value="'+Number(s.approvedVersion.id)+'">'+esc(s.code)+' · v'+Number(s.approvedVersion.versionNo)+' · '+esc(s.productName||"Producto")+(s.sku?' · '+esc(s.sku):'')+'</option>'
    ).join("");

  const manufacturerLinkOptions=links.map((l:any)=>{
    const target=l.targetType==="VARIANT"
      ?esc(l.productName||"Producto")+' · '+esc(l.sku||"Variante")
      :esc(l.productName||"Producto");
    return '<option value="'+Number(l.id)+'">'+esc(l.manufacturer?.name||"Fabricante")+' · '+esc(l.targetType)+' · '+target+'</option>';
  }).join("");

  const createForm=canManage&&approvedSpecOptions&&manufacturerLinkOptions
    ?'<section class="panel" style="margin-bottom:18px"><h3>Nuevo production run</h3>'+
      '<p class="meta">Solo usa specification APPROVED y ManufacturerLink activo. Crear o completar un run no recibe inventario.</p>'+
      '<form method="post" action="/production" class="actions">'+
        '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
        '<label>Código run<input name="runCode" required maxlength="100" placeholder="RUN-2026-001"></label>'+
        '<label>Specification aprobada<select name="productSpecificationVersionId" required><option value="" selected disabled>Seleccionar</option>'+approvedSpecOptions+'</select></label>'+
        '<label>Fabricante / vínculo<select name="manufacturerLinkId" required><option value="" selected disabled>Seleccionar</option>'+manufacturerLinkOptions+'</select></label>'+
        '<label>Referencia externa<input name="externalReference" maxlength="240"></label>'+
        '<label>Inicio planificado<input name="plannedStartAt" type="datetime-local"></label>'+
        '<label>Fin planificado<input name="plannedEndAt" type="datetime-local"></label>'+
        '<label>Notas<textarea name="notes" maxlength="4000"></textarea></label>'+
        '<button>Crear run</button>'+
      '</form></section>'
    :'';

  const cards=runs.length?runs.map((r:any)=>{
    const lots:any[]=Array.isArray(r.lots)?r.lots:[];
    const productId=Number(r.specificationVersion?.productId||0);
    const product=products.find((p:any)=>Number(p.id)===productId);
    const variants:any[]=Array.isArray(product?.variants)?product.variants:[];

    const lotOptions=variants
      .filter((v:any)=>{
        const specVariant=Number(r.specificationVersion?.variantId||0);
        const mfgVariant=Number(r.manufacturerLink?.variantId||0);
        if(specVariant&&Number(v.id)!==specVariant)return false;
        if(r.manufacturerLink?.targetType==="VARIANT"&&mfgVariant&&Number(v.id)!==mfgVariant)return false;
        return true;
      })
      .map((v:any)=>'<option value="'+Number(v.id)+'">'+esc(v.sku)+' · '+esc(v.size||"sin talla")+' · '+esc(v.color||"sin color")+'</option>')
      .join("");

    const plannedEdit=canManage&&r.status==="PLANNED"
      ?'<details style="margin-top:12px"><summary>Editar planificación</summary>'+
        '<form method="post" action="/production/'+Number(r.id)+'/update" class="actions" style="margin-top:10px">'+
          '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
          '<label>Referencia externa<input name="externalReference" maxlength="240" value="'+esc(r.externalReference||"")+'"></label>'+
          '<label>Inicio planificado<input name="plannedStartAt" type="datetime-local" value="'+esc(String(r.plannedStartAt||"").slice(0,16))+'"></label>'+
          '<label>Fin planificado<input name="plannedEndAt" type="datetime-local" value="'+esc(String(r.plannedEndAt||"").slice(0,16))+'"></label>'+
          '<label>Notas<textarea name="notes" maxlength="4000">'+esc(r.notes||"")+'</textarea></label>'+
          '<label>Nota de cambio<input name="changeNote" maxlength="1000"></label>'+
          '<button>Guardar planificación</button>'+
        '</form></details>'
      :'';

    const addLot=canManage&&r.status==="PLANNED"&&lotOptions
      ?'<details style="margin-top:12px"><summary>Agregar lote</summary>'+
        '<form method="post" action="/production/'+Number(r.id)+'/lots" class="actions" style="margin-top:10px">'+
          '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
          '<label>Código lote<input name="lotCode" required maxlength="120" placeholder="LOT-2026-001-A"></label>'+
          '<label>Variante<select name="variantId" required>'+lotOptions+'</select></label>'+
          '<label>Cantidad planificada<input name="plannedQuantity" type="number" min="1" step="1" required></label>'+
          '<label>Notas<textarea name="notes" maxlength="2000"></textarea></label>'+
          '<button>Crear lote</button>'+
        '</form></details>'
      :'';

    const release=canRelease&&r.status==="PLANNED"
      ?'<form method="post" action="/production/'+Number(r.id)+'/release" class="toolbar" style="margin-top:12px">'+
        '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><label>Nota<input name="note" maxlength="1000"></label><button>Liberar a producción</button></form>'
      :'';

    const start=canManage&&r.status==="RELEASED"
      ?'<form method="post" action="/production/'+Number(r.id)+'/start" class="toolbar" style="margin-top:12px">'+
        '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><label>Nota<input name="note" maxlength="1000"></label><button>Iniciar producción</button></form>'
      :'';

    const cancel=canManage&&["PLANNED","RELEASED"].includes(String(r.status))
      ?'<form method="post" action="/production/'+Number(r.id)+'/cancel" class="toolbar" style="margin-top:12px">'+
        '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><label>Motivo<input name="note" required minlength="5" maxlength="1000"></label><button class="ghost">Cancelar run</button></form>'
      :'';

    const allClosed=lots.length>0&&lots.every((l:any)=>["COMPLETED","CANCELLED"].includes(String(l.status)));
    const hasCompleted=lots.some((l:any)=>l.status==="COMPLETED");
    const completeRun=canManage&&r.status==="IN_PRODUCTION"&&allClosed&&hasCompleted
      ?'<form method="post" action="/production/'+Number(r.id)+'/complete" class="toolbar" style="margin-top:12px">'+
        '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><label>Nota<input name="note" maxlength="1000"></label><button>Completar run</button></form>'
      :'';

    const lotCards=lots.length?lots.map((l:any)=>{
      const edit=canManage&&r.status==="PLANNED"&&l.status==="PLANNED"
        ?'<details style="margin-top:10px"><summary>Editar lote</summary><form method="post" action="/production-lots/'+Number(l.id)+'/update" class="actions" style="margin-top:8px">'+
          '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
          '<input type="hidden" name="runId" value="'+Number(r.id)+'">'+
          '<label>Cantidad planificada<input name="plannedQuantity" type="number" min="1" step="1" required value="'+Number(l.plannedQuantity)+'"></label>'+
          '<label>Notas<textarea name="notes" maxlength="2000">'+esc(l.notes||"")+'</textarea></label>'+
          '<label>Nota de cambio<input name="changeNote" maxlength="1000"></label><button>Guardar lote</button></form></details>'
        :'';

      const startLot=canManage&&r.status==="IN_PRODUCTION"&&l.status==="PLANNED"
        ?'<form method="post" action="/production-lots/'+Number(l.id)+'/start" class="toolbar" style="margin-top:8px"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><input type="hidden" name="runId" value="'+Number(r.id)+'"><label>Nota<input name="note" maxlength="1000"></label><button>Iniciar lote</button></form>'
        :'';

      const completeLot=canManage&&r.status==="IN_PRODUCTION"&&l.status==="IN_PRODUCTION"
        ?'<form method="post" action="/production-lots/'+Number(l.id)+'/complete" class="toolbar" style="margin-top:8px"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><input type="hidden" name="runId" value="'+Number(r.id)+'"><label>Producidas<input name="producedQuantity" type="number" min="0" step="1" required value="'+Number(l.plannedQuantity)+'"></label><label>Nota<input name="note" maxlength="1000"></label><button>Completar lote</button></form>'
        :'';

      const cancelLot=canManage&&["PLANNED","IN_PRODUCTION"].includes(String(l.status))&&["PLANNED","RELEASED","IN_PRODUCTION"].includes(String(r.status))
        ?'<form method="post" action="/production-lots/'+Number(l.id)+'/cancel" class="toolbar" style="margin-top:8px"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><input type="hidden" name="runId" value="'+Number(r.id)+'"><label>Motivo<input name="note" required minlength="5" maxlength="1000"></label><button class="ghost">Cancelar lote</button></form>'
        :'';

      return '<article class="item"><div class="item-head"><div><div class="eyebrow">'+esc(l.lotCode)+' · '+esc(l.status)+'</div>'+
        '<h3>'+esc(l.variant?.sku||"Variante")+'</h3><div class="meta">Plan '+Number(l.plannedQuantity)+' · producidas '+Number(l.producedQuantity||0)+' · '+esc(l.variant?.size||"sin talla")+' · '+esc(l.variant?.color||"sin color")+'</div></div>'+
        '<span class="pill">'+esc(l.status)+'</span></div>'+edit+startLot+completeLot+cancelLot+'</article>';
    }).join(""):'<div class="empty">Sin lotes.</div>';

    return '<section class="panel" style="margin-bottom:18px"><div class="item-head"><div><div class="eyebrow">'+esc(r.runCode)+' · '+esc(r.status)+'</div>'+
      '<h2>'+esc(r.specificationVersion?.productName||"Producto")+'</h2>'+
      '<div class="meta">Spec '+esc(r.specificationVersion?.specificationCode||"")+' v'+Number(r.specificationVersion?.versionNo||0)+' · fabricante '+esc(r.manufacturerLink?.manufacturer?.name||"—")+'</div></div>'+
      '<span class="pill">'+esc(r.status)+'</span></div>'+
      '<div class="meta">Referencia '+esc(r.externalReference||"—")+' · inicio '+esc(String(r.plannedStartAt||"—"))+' · fin '+esc(String(r.plannedEndAt||"—"))+'</div>'+
      '<div class="notice" style="margin-top:12px">Fabricación registrada ≠ inventario recibido. QC, landed cost y recepción siguen separados.</div>'+
      plannedEdit+addLot+release+start+cancel+completeRun+
      '<h3 style="margin-top:18px">Lotes</h3><div class="queue">'+lotCards+'</div></section>';
  }).join(""):'<div class="panel empty">Todavía no hay production runs.</div>';

  return shell(
    '<div class="eyebrow">W8 · Fabricación</div><h1>Production runs y lotes</h1>'+
    '<p class="meta">Planificación y trazabilidad de fabricación contra specification aprobada y fabricante validado. No recibe stock automáticamente.</p>'+
    notice+createForm+'<section>'+cards+'</section>',
    session
  );
}


async function manufacturersPage(url:URL,session:Session){
  const permissions=new Set(Array.isArray(session.user?.permissions)?session.user.permissions:[]);
  const canManage=permissions.has("manufacturers.manage");

  const [manufacturersResult,linksResult,catalogResultApi]=await Promise.all([
    api("/v1/internal/manufacturers",{cookieHeader:session.cookieHeader}),
    api("/v1/internal/manufacturer-links",{cookieHeader:session.cookieHeader}),
    api("/v1/internal/catalog",{cookieHeader:session.cookieHeader})
  ]);

  if(manufacturersResult.response?.status===403){
    return shell('<div class="panel empty"><h2>Acceso insuficiente</h2><p>Falta permiso manufacturers.read.</p></div>',session);
  }
  if(!manufacturersResult.response?.ok||!linksResult.response?.ok||!catalogResultApi.response?.ok){
    return shell('<div class="panel empty"><h2>Fabricantes no disponibles</h2><p>No se pudo cargar el registro o el catálogo.</p></div>',session);
  }

  const manufacturers:any[]=Array.isArray(manufacturersResult.body?.data)?manufacturersResult.body.data:[];
  const links:any[]=Array.isArray(linksResult.body?.data)?linksResult.body.data:[];
  const products:any[]=Array.isArray(catalogResultApi.body?.data)?catalogResultApi.body.data:[];

  const n=url.searchParams.get("n")||"";
  const messages:any={
    created:"Fabricante registrado.",
    updated:"Fabricante actualizado.",
    linked:"Vínculo de fabricante registrado.",
    link_updated:"Vínculo actualizado.",
    error:"No se pudo completar la acción."
  };
  const notice=messages[n]?'<div class="notice">'+esc(messages[n])+'</div>':"";

  const manufacturerOptions=manufacturers.filter((m:any)=>m.active).map((m:any)=>
    '<option value="'+Number(m.id)+'">'+esc(m.name)+' · '+esc(m.countryCode||"sin país")+'</option>'
  ).join("");

  const targetOptions=products.map((p:any)=>{
    const productOption='<option value="PRODUCT:'+Number(p.id)+'">Producto · '+esc(p.name)+' · '+esc(p.commercial_model||"sin clasificar")+'</option>';
    const variantOptions=(Array.isArray(p.variants)?p.variants:[]).map((v:any)=>
      '<option value="VARIANT:'+Number(v.id)+'">Variante · '+esc(p.name)+' · '+esc(v.sku)+' · '+esc(v.size||"sin talla")+' · '+esc(v.color||"sin color")+'</option>'
    ).join("");
    return productOption+variantOptions;
  }).join("");

  const createManufacturer=canManage
    ?'<section class="panel" style="margin-bottom:18px"><h3>Nuevo fabricante</h3>'+
      '<p class="meta">Fabricante es una entidad distinta de proveedor. Registrarlo no crea Supplier ni habilita compras.</p>'+
      '<form method="post" action="/manufacturers" class="actions">'+
        '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
        '<label>Nombre<input name="name" required maxlength="180"></label>'+
        '<label>Razón legal<input name="legalName" maxlength="240"></label>'+
        '<label>País<input name="countryCode" maxlength="2" value="HN"></label>'+
        '<label>Ciudad<input name="city" maxlength="160"></label>'+
        '<label>Contacto<input name="contactName" maxlength="160"></label>'+
        '<label>Correo<input name="email" type="email" maxlength="254"></label>'+
        '<label>Teléfono<input name="phone" maxlength="80"></label>'+
        '<label>Sitio web<input name="website" type="url" maxlength="1000"></label>'+
        '<label>Notas<textarea name="notes" maxlength="4000"></textarea></label>'+
        '<button>Registrar fabricante</button>'+
      '</form></section>'
    :'';

  const createLink=canManage&&manufacturerOptions&&targetOptions
    ?'<section class="panel" style="margin-bottom:18px"><h3>Vincular fabricante</h3>'+
      '<p class="meta">El vínculo documenta una relación posible o vigente. No selecciona fabricante automáticamente ni declara un lote producido.</p>'+
      '<form method="post" action="/manufacturer-links" class="actions">'+
        '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
        '<label>Fabricante<select name="manufacturerId" required>'+manufacturerOptions+'</select></label>'+
        '<label>Producto / variante<select name="target" required><option value="" selected disabled>Seleccionar</option>'+targetOptions+'</select></label>'+
        '<label>Referencia fabricante<input name="manufacturerReference" maxlength="240" placeholder="Código o referencia opcional"></label>'+
        '<label>Notas<textarea name="notes" maxlength="2000"></textarea></label>'+
        '<button>Crear vínculo</button>'+
      '</form></section>'
    :'';

  const manufacturerCards=manufacturers.length?manufacturers.map((m:any)=>{
    const edit=canManage
      ?'<details style="margin-top:12px"><summary>Editar fabricante</summary>'+
        '<form method="post" action="/manufacturers/'+Number(m.id)+'/update" class="actions" style="margin-top:10px">'+
          '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
          '<label>Nombre<input name="name" required maxlength="180" value="'+esc(m.name)+'"></label>'+
          '<label>Razón legal<input name="legalName" maxlength="240" value="'+esc(m.legalName||"")+'"></label>'+
          '<label>País<input name="countryCode" maxlength="2" value="'+esc(m.countryCode||"")+'"></label>'+
          '<label>Ciudad<input name="city" maxlength="160" value="'+esc(m.city||"")+'"></label>'+
          '<label>Contacto<input name="contactName" maxlength="160" value="'+esc(m.contactName||"")+'"></label>'+
          '<label>Correo<input name="email" type="email" maxlength="254" value="'+esc(m.email||"")+'"></label>'+
          '<label>Teléfono<input name="phone" maxlength="80" value="'+esc(m.phone||"")+'"></label>'+
          '<label>Sitio web<input name="website" type="url" maxlength="1000" value="'+esc(m.website||"")+'"></label>'+
          '<label>Notas<textarea name="notes" maxlength="4000">'+esc(m.notes||"")+'</textarea></label>'+
          '<label style="display:flex;align-items:center;gap:8px"><input name="active" type="checkbox" style="width:auto" '+(m.active?'checked':'')+'> Activo</label>'+
          '<label>Nota de cambio<input name="changeNote" maxlength="1000"></label>'+
          '<button>Guardar</button>'+
        '</form></details>'
      :'';

    return '<article class="item"><div class="item-head"><div><div class="eyebrow">'+esc(m.countryCode||"País no definido")+(m.city?' · '+esc(m.city):'')+'</div>'+
      '<h3>'+esc(m.name)+'</h3>'+
      '<div class="meta">'+esc(m.legalName||"Sin razón legal")+' · '+esc(m.contactName||"Sin contacto")+' · '+esc(m.email||m.phone||"Sin datos de contacto")+'</div></div>'+
      '<span class="pill">'+(m.active?'ACTIVO':'INACTIVO')+'</span></div>'+
      (m.website?'<div class="meta">'+esc(m.website)+'</div>':'')+
      (m.notes?'<div class="message">'+esc(m.notes)+'</div>':'')+
      edit+'</article>';
  }).join(""):'<div class="panel empty">Todavía no hay fabricantes registrados.</div>';

  const linkCards=links.length?links.map((l:any)=>{
    const target=l.targetType==="VARIANT"
      ?esc(l.productName||"Producto")+' · '+esc(l.sku||"Variante")
      :esc(l.productName||"Producto");
    const edit=canManage
      ?'<details style="margin-top:12px"><summary>Editar vínculo</summary>'+
        '<form method="post" action="/manufacturer-links/'+Number(l.id)+'/update" class="actions" style="margin-top:10px">'+
          '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
          '<label>Referencia<input name="manufacturerReference" maxlength="240" value="'+esc(l.manufacturerReference||"")+'"></label>'+
          '<label>Notas<textarea name="notes" maxlength="2000">'+esc(l.notes||"")+'</textarea></label>'+
          '<label style="display:flex;align-items:center;gap:8px"><input name="active" type="checkbox" style="width:auto" '+(l.active?'checked':'')+'> Activo</label>'+
          '<label>Nota de cambio<input name="changeNote" maxlength="1000"></label>'+
          '<button>Guardar vínculo</button>'+
        '</form></details>'
      :'';

    return '<article class="item"><div class="item-head"><div><div class="eyebrow">'+esc(l.targetType)+'</div>'+
      '<h3>'+esc(l.manufacturer?.name||"Fabricante")+' → '+target+'</h3>'+
      '<div class="meta">Referencia '+esc(l.manufacturerReference||"—")+' · categoría '+esc(l.category||"—")+'</div></div>'+
      '<span class="pill">'+(l.active?'ACTIVO':'INACTIVO')+'</span></div>'+
      (l.notes?'<div class="message">'+esc(l.notes)+'</div>':'')+edit+'</article>';
  }).join(""):'<div class="panel empty">Todavía no hay vínculos fabricante-producto.</div>';

  return shell(
    '<div class="eyebrow">W8 · Proveniencia</div><h1>Registro de fabricantes</h1>'+
    '<p class="meta">Manufacturer es independiente de Supplier, Seller e InventorySource. Un vínculo no equivale a una orden, un proveedor preferido ni un lote producido.</p>'+
    notice+createManufacturer+createLink+
    '<section style="margin-bottom:28px"><h2>Fabricantes</h2><div class="queue">'+manufacturerCards+'</div></section>'+
    '<section><h2>Vínculos a catálogo</h2><div class="queue">'+linkCards+'</div></section>',
    session
  );
}


async function suppliersPage(url:URL,session:Session){
  const result=await api("/v1/internal/suppliers",{cookieHeader:session.cookieHeader});
  if(result.response?.status===403)return shell('<div class="panel empty"><h2>Acceso insuficiente</h2><p>Falta permiso suppliers.read.</p></div>',session);
  if(!result.response?.ok)return shell('<div class="panel empty"><h2>Proveedores no disponibles</h2></div>',session);
  const rows:any[]=Array.isArray(result.body?.data)?result.body.data:[];
  const invite=url.searchParams.get("invite")||"";
  const cards=rows.length?rows.map((r:any)=>{
    return '<article class="item"><div class="item-head"><div><h3>'+esc(r.name)+'</h3><div class="meta">'+esc(r.contactName||"Sin contacto")+' · '+esc(r.phone||"Sin teléfono")+' · '+esc(r.email||"Sin correo")+'</div></div><span class="pill">'+(r.active?"Activo":"Inactivo")+'</span></div><form method="post" action="/suppliers/'+Number(r.id)+'/invite" class="toolbar"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><label>Correo de invitación<input name="email" type="email" maxlength="254" placeholder="Opcional"></label><button>Crear enlace de catálogo</button></form></article>';
  }).join(""):'<div class="panel empty">Todavía no hay proveedores.</div>';
  return shell('<div class="eyebrow">Proveedores</div><h1>Abastecimiento y catálogos externos</h1>'+opsNotice(url)+(invite?'<div class="notice"><b>Enlace de proveedor:</b><br><span style="word-break:break-all">'+esc(invite)+'</span></div>':"")+'<section class="panel" style="margin-bottom:14px"><h3>Nuevo proveedor</h3><form method="post" action="/suppliers" class="toolbar"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><label>Nombre<input name="name" required maxlength="180"></label><label>Contacto<input name="contactName" maxlength="160"></label><label>Teléfono<input name="phone" maxlength="80"></label><label>Correo<input name="email" type="email" maxlength="254"></label><label>País<input name="countryCode" value="HN" maxlength="2"></label><label>Moneda<input name="defaultCurrency" value="HNL" maxlength="3"></label><button>Crear proveedor</button></form></section><section class="queue">'+cards+'</section>',session);
}

async function vendorReviewPage(url:URL,session:Session){
  const result=await api("/v1/internal/vendor-products",{cookieHeader:session.cookieHeader});
  if(result.response?.status===403)return shell('<div class="panel empty"><h2>Acceso insuficiente</h2><p>Falta permiso catalog.read.</p></div>',session);
  if(!result.response?.ok)return shell('<div class="panel empty"><h2>Revisión de proveedores no disponible</h2></div>',session);
  const rows:any[]=Array.isArray(result.body?.data)?result.body.data:[];
  const cards=rows.length?rows.map((r:any)=>{
    const actions=r.reviewStatus==="SUBMITTED"
      ?'<div class="toolbar"><form method="post" action="/vendor-review/'+Number(r.id)+'/approve" class="toolbar"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
        '<label>Modelo comercial<select name="commercialModel" required><option value="" selected disabled>Seleccionar</option><option value="third_party">Third party</option><option value="curated">Curated</option><option value="private_label">Private label</option><option value="owned">Owned</option></select></label>'+
        '<label>Condición<select name="defaultCondition" required><option value="" selected disabled>Seleccionar</option><option value="new">Nuevo</option><option value="second_hand">Segunda mano</option><option value="refurbished">Reacondicionado</option></select></label>'+
        '<label>Nota<input name="note" maxlength="2000" placeholder="Nota opcional"></label><button>Aprobar y publicar</button></form>'+
        '<form method="post" action="/vendor-review/'+Number(r.id)+'/reject" class="toolbar"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><input name="note" maxlength="2000" placeholder="Motivo de rechazo" required><button class="ghost">Rechazar</button></form></div>'
      :"";
    return '<article class="item"><div class="item-head"><div><div class="eyebrow">'+esc(r.supplierName)+'</div><h3>'+esc(r.name)+'</h3><div class="meta">'+esc(r.category||"Sin categoría")+' · '+esc(r.brand||"Sin marca")+' · '+esc(r.variantCount)+' variantes · '+esc(r.imageCount)+' imágenes</div><div class="meta">Modelo '+esc(r.commercialModel||"Sin clasificar")+' · condición '+esc(r.defaultCondition||"Sin clasificar")+'</div></div><span class="pill">'+esc(r.reviewStatus)+'</span></div>'+actions+'</article>';
  }).join(""):'<div class="panel empty">No hay productos de proveedores para revisar.</div>';
  return shell('<div class="eyebrow">Revisión</div><h1>Catálogos de terceros</h1>'+opsNotice(url)+'<p class="meta">Los productos externos permanecen en borrador hasta que el equipo los apruebe.</p><section class="queue">'+cards+'</section>',session);
}

async function purchasesPage(url:URL,session:Session){
  const [ordersResult,suppliersResult,catalogResultApi,locationsResult]=await Promise.all([
    api("/v1/internal/procurement/purchase-orders",{cookieHeader:session.cookieHeader}),
    api("/v1/internal/suppliers?active=true",{cookieHeader:session.cookieHeader}),
    api("/v1/internal/catalog",{cookieHeader:session.cookieHeader}),
    api("/v1/internal/locations",{cookieHeader:session.cookieHeader})
  ]);

  if(ordersResult.response?.status===403)return shell('<div class="panel empty"><h2>Acceso insuficiente</h2><p>Falta permiso procurement.read.</p></div>',session);
  if(!ordersResult.response?.ok)return shell('<div class="panel empty"><h2>Compras no disponibles</h2></div>',session);

  const rows:any[]=Array.isArray(ordersResult.body?.data)?ordersResult.body.data:[];
  const suppliers:any[]=Array.isArray(suppliersResult.body?.data)?suppliersResult.body.data:[];
  const products:any[]=Array.isArray(catalogResultApi.body?.data)?catalogResultApi.body.data:[];
  const locations:any[]=Array.isArray(locationsResult.body?.data)?locationsResult.body.data:[];
  const variants:any[]=products.flatMap((p:any)=>
    (Array.isArray(p.variants)?p.variants:[]).map((v:any)=>({...v,productName:p.name}))
  );

  const receivable=rows.filter((r:any)=>["ORDERED","PARTIALLY_RECEIVED"].includes(r.status));
  const detailPairs=await Promise.all(receivable.map(async(r:any)=>{
    const x=await api("/v1/internal/procurement/purchase-orders/"+Number(r.id),{cookieHeader:session.cookieHeader});
    return [Number(r.id),x.response?.ok?x.body?.purchaseOrder:null] as const;
  }));
  const detailById=new Map<number,any>(detailPairs);

  const supplierOptions=suppliers.map((s:any)=>'<option value="'+Number(s.id)+'">'+esc(s.name)+'</option>').join("");
  const locationOptions=locations.map((l:any)=>'<option value="'+Number(l.id)+'">'+esc(l.name)+' · '+esc(l.type)+'</option>').join("");
  const variantOptions=variants.map((v:any)=>'<option value="'+Number(v.id)+'">'+esc(v.productName)+' · '+esc(v.sku)+' · '+esc(v.size||"Sin talla")+' · '+esc(v.color||"Sin color")+'</option>').join("");

  const createForm=suppliers.length&&locations.length&&variants.length
    ?'<section class="panel" style="margin-bottom:18px"><h3>Registrar compra de mercadería</h3><p class="meta">Crea la orden, apruébala y luego registra la recepción. Al recibir, el inventario aumenta automáticamente.</p><form method="post" action="/purchases" class="actions"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><label>Proveedor<select name="supplierId" required>'+supplierOptions+'</select></label><label>Destino<select name="destinationLocationId" required>'+locationOptions+'</select></label><label>Producto / variante<select name="variantId" required>'+variantOptions+'</select></label><label>Cantidad<input name="quantityOrdered" type="number" min="1" step="1" required></label><label>Costo unitario HNL<input name="unitCost" type="number" min="0" step="0.01" required></label><label>SKU proveedor<input name="supplierSku" maxlength="160"></label><label>País origen<input name="originCountryCode" maxlength="2" placeholder="HN"></label><label>Referencia proveedor<input name="supplierReference" maxlength="180"></label><label>Flete estimado HNL<input name="shippingEstimate" type="number" min="0" step="0.01" value="0"></label><label>Impuestos estimados HNL<input name="taxEstimate" type="number" min="0" step="0.01" value="0"></label><label>Otros costos HNL<input name="otherCosts" type="number" min="0" step="0.01" value="0"></label><button>Crear orden</button></form></section>'
    :'<div class="notice">Para registrar una compra necesitas un proveedor activo, una ubicación operativa y al menos una variante creada en Catálogo.</div>';

  const cards=rows.length?rows.map((r:any)=>{
    const actions:any[]=[];
    if(r.status==="DRAFT")actions.push(["approve","Aprobar"],["cancel","Cancelar"]);
    if(r.status==="APPROVED")actions.push(["order","Marcar ordenada"],["cancel","Cancelar"]);
    if(r.status==="ORDERED")actions.push(["cancel","Cancelar"]);

    const detail=detailById.get(Number(r.id));
    let receipt="";
    if(detail&&["ORDERED","PARTIALLY_RECEIVED"].includes(r.status)){
      const remaining=(Array.isArray(detail.items)?detail.items:[]).filter((i:any)=>Number(i.quantityRemaining)>0);
      if(remaining.length){
        receipt='<details style="margin-top:12px"><summary>Recibir mercadería</summary><form method="post" action="/purchases/'+Number(r.id)+'/receive" class="toolbar"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><label>Referencia entrega<input name="supplierDeliveryReference" maxlength="200"></label>'+remaining.map((i:any)=>'<label>'+esc(i.productName)+' · '+esc(i.sku)+'<input name="qty_'+Number(i.id)+'" type="number" min="0" max="'+Number(i.quantityRemaining)+'" step="1" value="'+Number(i.quantityRemaining)+'"></label>').join("")+'<button>Registrar recepción</button></form></details>';
      }
    }

    return '<article id="purchase-'+Number(r.id)+'" class="item"><div class="item-head"><div><h3>'+esc(r.poNumber)+'</h3><div class="meta">'+esc(r.supplierName)+' · Destino #'+esc(r.destinationLocationId)+'</div></div><div><span class="pill">'+esc(r.status)+'</span><div>'+esc(hnlMinor(r.grandTotalMinor,r.currency))+'</div></div></div><div class="toolbar">'+actions.map((a:any)=>'<form method="post" action="/purchases/'+Number(r.id)+'/'+esc(a[0])+'"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><button class="'+(a[0]==="cancel"?"ghost":"")+'">'+esc(a[1])+'</button></form>').join("")+'</div>'+receipt+'</article>';
  }).join(""):'<div class="panel empty">Todavía no hay órdenes de compra.</div>';

  return shell('<div class="eyebrow">Compras</div><h1>Órdenes y recepción de mercadería</h1>'+opsNotice(url)+createForm+'<section class="queue">'+cards+'</section>',session);
}

async function cancellationReviewPage(url:URL,session:Session){
 const heading='<div class="eyebrow">Posventa</div><h1>Revisión de cancelaciones</h1><p>La solicitud pausa la preparación y entrega. Iniciar revisión no cambia el pedido, el pago ni la reserva; no autoriza un reintegro.</p>';
 const q=url.searchParams.get("locationId"),r=await api("/v1/internal/cancellation-reviews"+(q!==null?"?locationId="+encodeURIComponent(q):""),{cookieHeader:session.cookieHeader});
 if(!r.response?.ok)return html(shell(heading+'<p>Consulta no disponible para tu sesión o ubicación.</p>',session),r.response?.status||503);
 const locs=Array.isArray(r.body.locations)?r.body.locations:[],rows=Array.isArray(r.body.data)?r.body.data:[];
 const options=locs.map((l:any)=>'<option value="'+Number(l.id)+'" '+(Number(l.id)===Number(r.body.locationId)?"selected":"")+'>'+esc(l.name)+'</option>').join("");
 const labels:Record<string,string>={CHANGED_MIND:"Cambió de decisión",CANNOT_PICK_UP:"No puede retirar",DELIVERY_CHANGE:"Cambio de entrega",ORDER_ERROR:"Error en pedido",OTHER:"Otro motivo"};
 const status:Record<string,string>={REQUESTED:"Pendiente de revisión",REVIEWING:"En revisión",WITHDRAWN:"Retirada por cliente",RESOLVED_UNPAID:"Cerrada sin cobro",RESOLVED_CASH:"Cerrada con devolución registrada"};
 const unpaidForm=(d:any)=>'<form method="post" action="/cancellation-reviews/'+Number(d.id)+'/resolve-unpaid" class="toolbar phone-form"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><input type="hidden" name="locationId" value="'+Number(r.body.locationId)+'"><input type="hidden" name="amountMinor" value="'+Number(d.amountMinor)+'"><label>Referencia de verificación<input name="reference" minlength="3" maxlength="120" required></label><label><input type="checkbox" name="confirmed" value="yes" required> Comprobé que no se recibió dinero, no se entregó la mercancía y revisé el importe '+esc(hnlMinor(d.amountMinor,d.currency))+'. Se liberará la reserva; no se registrará un reembolso.</label><button>Cerrar sin cobro</button></form>';
 const cashForm=(d:any,record:boolean)=>{
  const action=record?"record-cash":"authorize-cash",a=d.cashAuthorization;
  const hidden=Object.entries({csrf:session.csrf,locationId:r.body.locationId,amountMinor:d.amountMinor,...(record?{authorizationId:a.id}:{})}).map(([k,v])=>'<input type="hidden" name="'+esc(k)+'" value="'+esc(v)+'">').join("");
  return '<form method="post" action="/cancellation-reviews/'+Number(d.id)+'/'+action+'" class="toolbar phone-form">'+hidden+'<label>'+ (record?'Referencia de constancia de efectivo devuelto':'Referencia de autorización')+'<input name="reference" minlength="3" maxlength="80" pattern="[A-Za-z0-9][A-Za-z0-9._-]{2,79}" required></label>'+
  (record?'<label>Fecha de devolución (Honduras)<input type="date" name="disbursedOn" required></label><label><input type="checkbox" name="disbursed" value="yes" required> Ya devolví personalmente el importe exacto de '+esc(hnlMinor(d.amountMinor,d.currency))+' en efectivo. No estoy solicitando un pago.</label>':'')+
  '<label><input type="checkbox" name="confirmed" value="yes" required> '+(record?'Confirmo que la devolución ya ocurrió, el pedido sigue sin entregarse y corresponde a esta autorización. Se registrará la constancia y se liberará la reserva.':'Verifiqué el cobro, la reserva y que no se entregó la mercancía; autorizo la devolución del importe exacto '+esc(hnlMinor(d.amountMinor,d.currency))+' conforme a la decisión humana. El pedido seguirá en pausa; esta autorización no devuelve dinero.')+'</label><button>'+ (record?'Registrar efectivo ya devuelto':'Autorizar devolución manual')+'</button></form>';
 };
 const cashDetails=(d:any)=>d.cashReceipt?
  '<p>Constancia #'+Number(d.cashReceipt.id)+' · Referencia: '+esc(d.cashReceipt.reference)+' · Fecha: '+esc(d.cashReceipt.disbursedOn)+'</p>':
  d.cashAuthorization?'<p>Autorización #'+Number(d.cashAuthorization.id)+' · '+esc(d.cashAuthorization.reference)+'. La reserva sigue activa y no se ha registrado dinero devuelto. Si ya entregaste efectivo, no lo vuelvas a entregar: registra o consulta la misma constancia y contacta al responsable si no aparece.</p>'+(d.canRecordCash?cashForm(d,true):'<p>Falta otro operador autorizado para registrar el efectivo realmente devuelto.</p>'):
  d.canAuthorizeCash?cashForm(d,false):"";
 const cards=rows.map((d:any)=>'<article id="cancel-review-'+Number(d.id)+'" class="item"><h2>'+esc(d.orderNumber)+'</h2><p>'+esc(status[d.status]||d.status)+' · '+esc(labels[d.reasonCode]||"Otro motivo")+'</p><p>Importe del pedido: '+esc(hnlMinor(d.amountMinor,d.currency))+' · Pago: '+esc(d.paymentStatus||"Sin registro")+' · Entrega: '+esc(d.fulfillmentStatus||"Sin registro")+'</p>'+
 (d.status==="REQUESTED"?'<form method="post" action="/cancellation-reviews/'+Number(d.id)+'/acknowledge" class="toolbar phone-form"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><input type="hidden" name="locationId" value="'+Number(r.body.locationId)+'"><label><input type="checkbox" name="confirmed" value="yes" required> Revisaré el pago y el pedido; la pausa seguirá activa.</label><button>Iniciar revisión</button></form>':d.status==="REVIEWING"?'<p>Revisión registrada. Falta resolución autorizada; no cancelar, entregar ni reembolsar automáticamente.</p>'+(d.canResolveUnpaid?unpaidForm(d):"")+cashDetails(d):d.status==="RESOLVED_CASH"?'<p>Cancelación completada después de registrar la devolución manual de efectivo. No hubo entrega física.</p>'+cashDetails(d):d.status==="RESOLVED_UNPAID"?'<p>Pedido cancelado tras verificar ausencia de cobro. Reserva liberada; sin reembolso.</p>'+ (d.resolution?'<p>Constancia #'+Number(d.resolution.id)+' · Referencia: '+esc(d.resolution.reference)+'</p>':'<p>Constancia no disponible; consultar auditoría.</p>'):'<p>El cliente retiró la solicitud. Se reanudan los estados normales del pedido.</p>')+'</article>').join("");
 return html(shell(heading+opsNotice(url)+(url.searchParams.get('n')==='cash-unknown'?'<p role="alert">No se confirmó el registro de devolución. No devuelvas efectivo nuevamente. Verifica esta autorización y la constancia; si no coinciden, solicita conciliación manual.</p>':'')+'<form method="get" action="/cancellation-reviews" class="toolbar phone-form"><label>Ubicación<select name="locationId" required><option value="">Elige una ubicación</option>'+options+'</select></label><button>Consultar solicitudes</button></form><section class="queue">'+(cards||'<p>'+(q?"No hay solicitudes registradas.":"Selecciona una ubicación.")+'</p>')+'</section>',session));
}

async function pickupHoldsPage(url:URL,session:Session){
 const location=url.searchParams.get("locationId"),query=location!==null?"?locationId="+encodeURIComponent(location):"";
 const r=await api("/v1/internal/pickup-holds"+query,{cookieHeader:session.cookieHeader});
 const heading='<div class="eyebrow">Caja</div><h1>Plazos de retiro web</h1><p>Plazos sellados al estar listo para retiro, no citas ni prueba de cobro. No modifica pedidos.</p>';
 if(!r.response?.ok)return html(shell(heading+'<p>No disponible para esta sesión o ubicación.</p><a href="/payments/web-pickup">Volver a caja</a>',session),r.response?.status||503);
 const locs=Array.isArray(r.body.locations)?r.body.locations:[],rows=Array.isArray(r.body.data)?r.body.data:[];
 const options=locs.map((l:any)=>'<option value="'+Number(l.id)+'" '+(Number(l.id)===Number(location)?"selected":"")+'>'+esc(l.name)+'</option>').join("");
 const labels:Record<string,string>={HOLD:"Vigente, sin pago registrado",DUE:"Vencido por conciliar",REVIEW:"En revisión",PAUSED:"Política pausada",EXPIRED:"Cancelado por vencimiento sin cobro registrado",PAID:"Pago registrado",INACTIVE:"Pedido ya no está listo para retiro"};
 const cards=rows.map((d:any)=>{const h=d.pickupHold;return '<article class="item"><h2>'+esc(d.orderNumber)+'</h2><p>'+esc(labels[h?.state]||"Por verificar")+'</p><p>Fecha límite sellada: '+esc(h?.deadlineAt?new Date(h.deadlineAt).toLocaleString("es-HN",{timeZone:"America/Tegucigalpa",dateStyle:"medium",timeStyle:"short"}):"No disponible")+' (Honduras)</p><p>Estado pedido: '+esc(d.orderStatus)+' · Pago: '+esc(d.paymentStatus)+'</p><a href="/payments/web-pickup/'+Number(d.orderId)+'">Consultar pedido en caja</a></article>'}).join("");
 return html(shell(heading+'<p><a href="/payments/web-pickup'+query+'">Volver a cobros</a></p><form method="get" action="/payments/web-pickup/holds" class="toolbar phone-form"><label>Ubicación<select name="locationId" required><option value="">Elige una ubicación</option>'+options+'</select></label><button>Consultar</button></form>'+(location?'<p>Política para nuevos plazos: '+esc(r.body.configuredMinutes===null?"No habilitada":r.body.configuredMinutes+" minutos")+'. Registros disponibles: '+esc(r.body.total||0)+'; máximo 100 en esta vista.</p>':"")+'<section class="queue">'+(cards||'<p>No hay plazos sellados para mostrar.</p>')+'</section>',session));
}

async function webCashPage(url:URL,session:Session,id?:number){
 const heading='<div class="eyebrow">Caja</div><h1>Cobros de retiro web</h1><p>Registra únicamente efectivo que ya recibiste. La constancia no cobra dinero, no emite factura ni entrega la prenda.</p>';
 const apiPath="/v1/internal/web-pickup-cash"+(id===undefined?(url.searchParams.has("locationId")?"?locationId="+encodeURIComponent(url.searchParams.get("locationId")!):""):"/"+id);
 const r=await api(apiPath,{cookieHeader:session.cookieHeader});
 if(!r.response?.ok)return html(shell(heading+'<p>Esta consulta no está disponible para tu cuenta o ubicación.</p><a href="/payments/web-pickup">Volver a caja</a>',session),r.response?.status||503);
 const card=(d:any)=>{
  const base='<article id="web-cash-'+Number(d.id)+'" class="item"><h2>'+esc(d.orderNumber)+'</h2><p>Retiro: '+esc(d.pickupStatus==="READY"?"Listo para retirar":d.pickupStatus==="DELIVERED"?"Retiro registrado":d.pickupStatus)+' · Importe del pedido: <strong>'+esc(hnlMinor(d.expectedAmountMinor,d.currency))+'</strong></p>';
  const receipt=d.receipt?'<p><strong>Efectivo registrado: '+esc(hnlMinor(d.receipt.amountMinor,d.receipt.currency))+'</strong></p><p>Constancia: '+esc(d.receipt.reference)+'</p><p>El retiro se registra por separado.</p>':"";
 const form=d.canRecord?'<form method="post" action="/payments/web-pickup/'+Number(d.id)+'" class="toolbar phone-form"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><label>Importe recibido (L)<input name="amount" inputmode="decimal" pattern="[0-9]+([.,][0-9]{1,2})?" required placeholder="'+esc((Number(d.expectedAmountMinor)/100).toFixed(2))+'"></label><label>Referencia de constancia de efectivo<input name="reference" required maxlength="80" pattern="[A-Za-z0-9][A-Za-z0-9._\\-]{2,79}" placeholder="Código único de recibo web"></label><label><input type="checkbox" name="confirmed" value="yes" required> Confirmo que recibí físicamente este importe exacto en efectivo.</label><button>Registrar efectivo recibido</button></form>':"";
  const h=d.pickupHold,date=h?.deadlineAt?new Date(h.deadlineAt).toLocaleString("es-HN",{timeZone:"America/Tegucigalpa",dateStyle:"medium",timeStyle:"short"}):"";
  const holdNotice=!h?"":h.state==="HOLD"?'<p>Reserva de retiro sin pago: hasta '+esc(date)+' (hora de Honduras). Antes de recibir efectivo, actualiza la consulta y verifica que sigue vigente.</p>':h.state==="DUE"?'<p role="alert">Plazo de retiro vencido; no recibas efectivo ni entregues la prenda. Consulta el estado y concilia cualquier evidencia pendiente antes de ofrecer una nueva compra.</p>':h.state==="EXPIRED"?'<p>Reserva de retiro vencida y cancelada sin pago registrado. No recibas dinero por este pedido; una nueva compra requiere disponibilidad.</p>':h.state==="PAUSED"?'<p>La política de vencimiento está pausada. Confirma el estado antes de recibir efectivo; no infieras cancelación.</p>':h.state==="REVIEW"?'<p>Retiro en revisión; no recibas efectivo ni entregues la prenda.</p>':"";
  const notice=d.cancellationReviewActive?'<p>Revisión de cancelación activa. No registres efectivo ni entregues la prenda.</p>':d.needsReview?'<p>Requiere revisión de caja o inventario. No vuelvas a registrar el cobro.</p>':!receipt&&!form?'<p>Pago pendiente; esta sesión no puede registrarlo.</p>':"";
  return base+receipt+holdNotice+notice+form+'<p><a href="/payments/web-pickup/'+Number(d.id)+'">Consultar constancia del pedido</a></p></article>';
 };
 if(id!==undefined)return html(shell(heading+'<p><a href="/payments/web-pickup?locationId='+Number(r.body.locationId)+'">Volver a cobros de la ubicación</a></p>'+card(r.body),session));
 const locs=Array.isArray(r.body.locations)?r.body.locations:[],rows=Array.isArray(r.body.data)?r.body.data:[];
 const options=locs.map((l:any)=>'<option value="'+Number(l.id)+'" '+(Number(l.id)===Number(r.body.locationId)?"selected":"")+'>'+esc(l.name)+'</option>').join("");
 return html(shell(heading+'<p><a href="/payments/web-pickup/holds'+(r.body.locationId?'?locationId='+Number(r.body.locationId):'')+'">Consultar plazos de retiro</a></p><form method="get" action="/payments/web-pickup" class="toolbar phone-form"><label>Ubicación<select name="locationId" required><option value="">Elige una ubicación</option>'+options+'</select></label><button>Consultar cobros</button></form><section class="queue">'+(rows.length?rows.map(card).join(""):'<p>'+ (r.body.locationId?"Sin retiros web en efectivo en esta ubicación.":"Selecciona la ubicación de caja.")+'</p>')+'</section>',session));
}

async function addressReviewsPage(url:URL,session:Session){
 const loc=url.searchParams.get("locationId"),detail=url.searchParams.get("reviewId"),base="/v1/internal/address-reviews";
 const r=await api(base+(loc?"?locationId="+encodeURIComponent(loc):""),{cookieHeader:session.cookieHeader});
 const heading='<div class="eyebrow">Entregas</div><h1>Correcciones de dirección</h1><p>Las solicitudes activas detienen preparación y despacho. No cambian el destino ni el pago.</p><p><a href="/fulfillment">Volver a entregas</a></p>';
 if(!r.response?.ok)return html(shell(heading+'<p>Acceso insuficiente o solicitudes no disponibles.</p>',session));
 const options=(r.body.locations||[]).map((l:any)=>'<option value="'+Number(l.id)+'"'+(String(l.id)===loc?' selected':'')+'>'+esc(l.name)+'</option>').join("");
 let cards=(r.body.data||[]).map((d:any)=>'<article class="item"><h3>'+esc(d.orderNumber)+'</h3><p>'+esc(d.status)+'</p><a href="/address-reviews?locationId='+Number(loc)+'&amp;reviewId='+Number(d.id)+'">Revisar solicitud</a></article>').join("");
 if(detail&&/^\d+$/.test(detail)&&(r.body.data||[]).some((d:any)=>String(d.id)===detail)){
  const out=await api(base+"/"+detail,{cookieHeader:session.cookieHeader}),d=out.body?.review;
  if(out.response?.ok&&d&&Number(d.locationId)===Number(loc)){
   const dest=(o:any)=>'<p>'+esc(o?.department||"")+' · '+esc(o?.municipality||"")+'</p><p>'+esc(o?.addressLine||"")+'</p><p>Referencia: '+esc(o?.addressReference||"—")+'</p>';
   const form=(action:string,description:string,label:string)=>'<form method="post" class="toolbar phone-form" action="/address-reviews/'+Number(d.id)+'/'+action+'"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><input type="hidden" name="locationId" value="'+Number(loc)+'"><label><input type="checkbox" name="confirmed" value="yes" required> '+description+'</label><button>'+label+'</button></form>';
   cards='<article class="item"><h2>Solicitud #'+Number(d.id)+'</h2><p>'+esc(d.status)+'</p><h3>Dirección original</h3>'+dest(d.originalDestination)+'<h3>Dirección solicitada (no aplicada)</h3>'+dest(d.proposedDestination)+(d.status==="REQUESTED"?form("review","Comprobar la cotización vigente. Se mantiene la pausa.","Iniciar revisión"):d.status==="REVIEWING"||d.status==="NEEDS_CUSTOMER_RECONFIRMATION"?form("reject","Verifiqué con el titular que puede recibir en la dirección original. Entiendo que rechazar permite reanudar al destino original.","Rechazar y mantener dirección original")+'<p>No se puede aplicar un nuevo destino. Si no se comprobó la dirección original, conserva la pausa.</p>':'')+'</article>'+cards;
  }
 }
 return html(shell(heading+opsNotice(url)+'<form method="get" action="/address-reviews" class="toolbar"><label>Ubicación<select name="locationId" required><option value="">Selecciona ubicación</option>'+options+'</select></label><button>Consultar solicitudes</button></form><section class="queue">'+(cards||'<p>No hay solicitudes activas en la ubicación seleccionada.</p>')+'</section>',session));
}
async function fulfillmentPage(url:URL,session:Session){
  const result=await api("/v1/internal/fulfillments",{cookieHeader:session.cookieHeader});
  if(result.response?.status===403)return shell('<div class="panel empty"><h2>Acceso insuficiente</h2><p>Falta permiso fulfillment.read.</p></div>',session);
  if(!result.response?.ok)return shell('<div class="panel empty"><h2>Entregas no disponibles</h2></div>',session);
  const rows:any[]=Array.isArray(result.body?.data)?result.body.data:[];
  const next:Record<string,string[]>={
    PENDING:["PREPARING","CANCELLED"],
    PREPARING:["READY","CANCELLED"],
    READY:["DISPATCHED","DELIVERED","CANCELLED"],
    DISPATCHED:["OUT_FOR_DELIVERY","FAILED"],
    OUT_FOR_DELIVERY:["DELIVERED","FAILED"],
    FAILED:["OUT_FOR_DELIVERY","RETURNING"],
    RETURNING:["RETURNED"]
  };
  const cards=rows.length?rows.map((r:any)=>{
    const targets=(next[String(r.status)]||[]).filter(x=>!r.cancellation_review_active&&!r.address_review_active&&(x!=="CANCELLED"||!r.cancellation_requires_review)
      &&(r.type!=="STORE_PICKUP"||(x!=="DISPATCHED"&&(x!=="DELIVERED"||r.pickup_payment_confirmed===true))));
    const form=r.managed_phone_pickup?'<p><a href="/orders/phone/receipt/'+Number(r.order_id)+'">Gestionar retiro telefónico</a></p>':targets.length?'<form method="post" action="/fulfillment/'+Number(r.id)+'/status" class="toolbar"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><label>Nuevo estado<select name="status">'+targets.map(x=>'<option>'+esc(x)+'</option>').join("")+'</select></label><label>Motivo<input name="reason" maxlength="300"></label><button>Actualizar</button></form>':"";
    const cancellationHelp=r.cancellation_requires_review&&!r.managed_phone_pickup&&["PENDING","PREPARING","READY"].includes(r.status)?'<p>Cancelación con gestión de pago: requiere revisión financiera. No implica un reembolso.</p>':"";
    const addressHold=r.address_review_active?'<p><strong>Corrección de dirección activa.</strong> Preparación y despacho en pausa.</p>':"";
    const hold=r.cancellation_review_active?'<p><strong>Revisión de cancelación activa.</strong> Preparación y entrega en pausa.</p>'+cancelReviewLink(session):"";
    const paymentHelp=!r.cancellation_review_active&&r.type==="STORE_PICKUP"&&r.status==="READY"&&!r.managed_phone_pickup&&r.pickup_payment_confirmed!==true?'<p>Retiro pendiente de pago confirmado. Solicita la verificación al responsable de caja; no entregues todavía.</p>'+webCashLink(session):"";
    return '<article id="fulfillment-'+Number(r.id)+'" class="item"><div class="item-head"><div><h3>'+esc(r.order_number)+'</h3><div class="meta">'+esc(r.type)+' · '+esc(r.department||"")+' · '+esc(r.municipality||"")+' · '+esc(r.provider||"Sin proveedor")+'</div></div><span class="pill">'+esc(r.status)+'</span></div>'+form+cancellationHelp+hold+addressHold+paymentHelp+'</article>';
  }).join(""):'<div class="panel empty">Todavía no hay entregas.</div>';
  return shell('<div class="eyebrow">Entregas</div><h1>Preparación y despacho</h1><p><a href="/address-reviews">Revisar correcciones de dirección</a></p>'+opsNotice(url)+'<section class="queue">'+cards+'</section>',session);
}

async function returnsPage(url:URL,session:Session){
  const result=await api("/v1/internal/returns",{cookieHeader:session.cookieHeader});
  if(result.response?.status===403)return shell('<div class="panel empty"><h2>Acceso insuficiente</h2><p>Falta permiso returns.read.</p></div>',session);
  if(!result.response?.ok)return shell('<div class="panel empty"><h2>Devoluciones no disponibles</h2></div>',session);
  const rows:any[]=Array.isArray(result.body?.data)?result.body.data:[];
  const cards=rows.length?rows.map((r:any)=>'<article id="return-'+Number(r.id)+'" class="item"><div class="item-head"><div><h3>'+esc(r.returnNumber)+'</h3><div class="meta">Pedido '+esc(r.orderNumber)+'</div></div><span class="pill">'+esc(returnStateLabel(r.status))+'</span></div><p>'+esc(r.requestedResolution==='EXCHANGE'?exchangeStatus(r):returnResolutionLabel(r.requestedResolution))+' · '+esc(returnReasonLabel(r.reasonCode))+'</p><a class="wq-open" href="/returns/'+Number(r.id)+'">Revisar detalle</a></article>').join(""):'<div class="panel empty">Todavía no hay devoluciones.</div>';
  return shell('<div class="eyebrow">Devoluciones</div><h1>Cambios y devoluciones</h1><p>Revisa cada artículo y motivo antes de decidir.</p>'+opsNotice(url)+'<section class="queue">'+cards+'</section>',session);
}
const RETURN_STATE_ES:Record<string,string>={REQUESTED:"En revisión",APPROVED:"Aprobada",REJECTED:"No aprobada",RECEIVED:"Recibida físicamente",INSPECTED:"Inspeccionada",COMPLETED:"Gestión física finalizada",CANCELLED:"Cancelada"};
const RETURN_RESOLUTION_ES:Record<string,string>={REFUND:"Reembolso solicitado",EXCHANGE:"Cambio solicitado",STORE_CREDIT:"Crédito solicitado",NONE:"Sin resolución económica"};
const RETURN_REASON_ES:Record<string,string>={FIT:"Talla o ajuste",WRONG_ITEM:"Artículo incorrecto",DAMAGED:"Daño o defecto",NOT_AS_DESCRIBED:"No coincide con la descripción",OTHER:"Otro motivo"};
const RETURN_DESTINATIONS:Record<string,string>={RESTOCK:"Apto para venta",DAMAGED:"Dañado",QUARANTINE:"Cuarentena / revisión",RETURN_TO_SUPPLIER:"Devolver a proveedor"};
function returnStateLabel(x:any){return Object.hasOwn(RETURN_STATE_ES,x)?RETURN_STATE_ES[x]:String(x||"Por consultar")}
function returnResolutionLabel(x:any){return Object.hasOwn(RETURN_RESOLUTION_ES,x)?RETURN_RESOLUTION_ES[x]:String(x||"Por consultar")}
function returnReasonLabel(x:any){return Object.hasOwn(RETURN_REASON_ES,x)?RETURN_REASON_ES[x]:String(x||"Por consultar")}
function exchangeStatus(r:any){
 if(["REJECTED","CANCELLED"].includes(r.status))return "Solicitud cerrada sin sustitución registrada.";
 if(r.resolutionStatus==="PENDING_HANDOFF")return "Cambio solicitado · disponibilidad por confirmar. Verifica SKU, talla y condición de una alternativa, y aceptación del cliente antes de otra operación. No hay sustitución, reserva ni cobro automático.";
 return "Estado del cambio por verificar. Esta gestión no acredita una sustitución.";
}

const CASH_RECEIPT_REASONS:Record<string,string>={
 cash_payment_missing:"No hay un pago vinculado.",return_not_ready:"La gestión física debe finalizar antes de la conciliación.",unsupported_payment:"La operación requiere otro flujo financiero.",payment_not_paid:"El cobro original aún no está confirmado.",payment_evidence_missing:"Falta constancia histórica del cobro confirmado.",allocation_review_required:"Los importes, impuestos, descuentos o envío necesitan revisión manual.",payment_reconciliation_required:"El historial de reintegros necesita conciliación.",refund_balance_exceeded:"El importe excede el saldo cobrado.",refund_quantity_exceeded:"La cantidad ya tiene un reintegro asociado."
};
async function returnCashPanel(session:Session,id:number,csrfHtml:string){
 const result=await api("/v1/internal/returns/"+id+"/cash-receipt",{cookieHeader:session.cookieHeader});
 if(!result.response?.ok)return '<div class="panel"><h2>Conciliación financiera</h2><p>No se pudo verificar la información financiera autorizada.</p></div>';
 const r=result.body?.receipt,q=result.body?.quote;
 if(r){
  const summary=result.body?.paymentSummary;
  return '<div class="panel"><h2>Constancia de reembolso en efectivo</h2><p><b>'+esc(hnlMinor(r.amountMinor,r.currency))+'</b> · Efectivo · Fecha de entrega informada: '+esc(r.disbursedOn)+'</p><p>Referencia del recibo: '+esc(r.receiptReference)+'</p>'+
  (summary?'<p>Cobro original: '+esc(hnlMinor(summary.collectedMinor,summary.currency))+' · Total reintegrado: '+esc(hnlMinor(summary.refundedMinor,summary.currency))+' · Efectivo neto retenido: '+esc(hnlMinor(summary.retainedMinor,summary.currency))+'</p>':'<p>Saldo acumulado por verificar.</p>')+
  '<p>El efectivo neto no es utilidad. Margen por calcular con costo histórico y gastos.</p><p>Constancia registrada. No se altera el inventario en esta operación.</p></div>';
 }
 if(!result.body?.eligible||!q)return '<div class="panel"><h2>Conciliación financiera pendiente</h2><p>'+esc(CASH_RECEIPT_REASONS[result.body?.reason]||"Se requiere revisión antes de registrar el reembolso.")+'</p></div>';
 return '<div class="panel"><h2>Constancia de reembolso en efectivo</h2><p>Cobro original: '+esc(hnlMinor(q.collectedMinor,q.currency))+' · Reembolsos registrados: '+esc(hnlMinor(q.recordedMinor,q.currency))+'</p><p>Importe histórico a conciliar: <b>'+esc(hnlMinor(q.amountMinor,q.currency))+'</b></p><p>Esta acción no envía dinero ni aprueba una solicitud automáticamente. Registra solo el efectivo ya entregado al cliente por el operador autorizado.</p><form method="post" action="/returns/'+id+'/cash-receipt">'+csrfHtml+'<input type="hidden" name="amountMinor" value="'+Number(q.amountMinor)+'"><label>Referencia única del recibo (no datos bancarios)<input name="receiptReference" maxlength="80" pattern="[A-Za-z0-9][A-Za-z0-9._-]{2,79}" required></label><label>Fecha efectiva de entrega del dinero (Honduras)<input name="disbursedOn" type="date" required></label><label><input type="checkbox" name="confirmed" value="yes" required> Confirmo que verifiqué el desembolso completo de '+esc(hnlMinor(q.amountMinor,q.currency))+' en efectivo y tengo el comprobante</label><button>Registrar constancia de reembolso</button></form></div>';
}
async function returnDetailPage(url:URL,session:Session,id:number){
 const response=await api("/v1/internal/returns/"+id,{cookieHeader:session.cookieHeader});
 const r=response.body?.returnCase;
 if(!response.response?.ok||!r)return shell('<div class="panel"><h2>No se pudo consultar esta devolución</h2><a href="/returns">Volver a devoluciones</a></div>',session);
 const permissions=new Set(Array.isArray(session.user?.permissions)?session.user.permissions:[]);
 const hidden='<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">';
 const action=(kind:string)=>'/returns/'+id+'/'+kind;
 const items=Array.isArray(r.items)?r.items:[];
 const listing=items.map((i:any)=>'<article class="item"><h3>'+esc(i.productName)+'</h3><p>SKU '+esc(i.sku)+' · Solicitadas: '+esc(i.quantityRequested)+' · Recibidas: '+esc(i.quantityReceived)+'</p>'+((i.dispositions||[]).map((d:any)=>'<p>'+esc(RETURN_DESTINATIONS[d.disposition]||d.disposition)+' · '+esc(d.quantity)+'</p>').join(""))+'</article>').join("");
 let controls="";
 if(r.status==="REQUESTED"&&permissions.has("returns.approve")){
  controls='<div class="panel"><h2>Decisión sobre la solicitud</h2><p>Aprobar permite coordinar la devolución. No registra reembolso ni reintegra inventario.</p><form method="post" action="'+action("approve")+'">'+hidden+'<label><input type="checkbox" name="confirmed" value="yes" required> He revisado el artículo y el motivo</label><button>Aprobar solicitud</button></form><form method="post" action="'+action("reject")+'" class="toolbar">'+hidden+'<label>Motivo de rechazo<input name="reason" maxlength="500" required></label><button class="ghost">Rechazar solicitud</button></form></div>';
 }
 if(r.status==="APPROVED"&&permissions.has("returns.receive")){
  controls='<div class="panel"><h2>Recepción física</h2><p>Registrar únicamente cuando todas las unidades solicitadas se hayan recibido en la ubicación original del pedido (referencia '+esc(r.orderLocationId)+'). Si falta alguna, no confirmar todavía.</p><form method="post" action="'+action("receive")+'">'+hidden+'<label><input type="checkbox" name="confirmed" value="yes" required> Verifiqué personalmente todas las unidades y su ubicación</label><button>Registrar recepción completa</button></form></div>';
 }
 if(r.status==="RECEIVED"&&permissions.has("returns.inspect")){
  const inputs=items.map((i:any)=>'<fieldset class="panel"><legend>'+esc(i.productName)+' · '+esc(i.sku)+' · '+esc(i.quantityReceived)+' recibidas</legend>'+Object.entries(RETURN_DESTINATIONS).map(([d,label])=>'<label>'+esc(label)+'<input type="number" min="0" max="'+Number(i.quantityReceived)+'" step="1" name="disp_'+Number(i.id)+'_'+d+'" value="0" required></label>').join("")+'<label>Nota de inspección (opcional)<input name="note_'+Number(i.id)+'" maxlength="500"></label></fieldset>').join("");
  controls='<div class="panel"><h2>Inspección de mercancía</h2><p>Distribuye todas las unidades recibidas entre las cuatro condiciones. Solo las unidades aptas para venta regresarán al inventario disponible; no se debe seleccionar esa opción sin verificar su estado.</p><form method="post" action="'+action("inspect")+'">'+hidden+inputs+'<label><input type="checkbox" name="confirmed" value="yes" required> Inspeccioné físicamente las prendas y confirmé las cantidades</label><button>Registrar inspección</button></form></div>';
 }
 if(r.status==="INSPECTED"&&permissions.has("returns.approve"))controls='<div class="panel"><h2>Cierre físico</h2><p>Completar la gestión física no confirma un cambio ni registra un reembolso.</p><form method="post" action="'+action("complete")+'">'+hidden+'<label><input type="checkbox" name="confirmed" value="yes" required> Confirmo que finalizó la gestión física</label><button>Completar gestión física</button></form></div>';
 const finance=r.status==="COMPLETED"&&r.requestedResolution==="REFUND"&&permissions.has("payments.refund")?await returnCashPanel(session,id,hidden):"";
 return shell('<a href="/returns">Volver a devoluciones</a><div class="eyebrow">Posventa</div><h1>'+esc(r.returnNumber)+'</h1>'+opsNotice(url)+'<div class="panel"><p><b>Pedido:</b> '+esc(r.orderNumber)+'</p><p><b>Estado:</b> '+esc(returnStateLabel(r.status))+'</p><p><b>Preferencia del cliente:</b> '+esc(returnResolutionLabel(r.requestedResolution))+'</p><p><b>Motivo:</b> '+esc(returnReasonLabel(r.reasonCode))+'</p><p><b>Nota:</b> '+esc(r.reasonNote||"Sin nota")+'</p><p><b>'+(r.requestedResolution==="EXCHANGE"?"Estado del cambio":"Resolución económica")+':</b> '+esc(r.requestedResolution==="EXCHANGE"?exchangeStatus(r):r.resolutionStatus==="PENDING_HANDOFF"?"Pendiente; no confirma reembolso":r.resolutionStatus==="RESOLVED"?"Registrada; verificar pago por separado":"No requerida")+'</p></div><h2>Artículos de la solicitud</h2>'+listing+controls+finance,session);
}


async function inventoryAdjustmentsPage(url:URL,session:Session){
  const requestedLocation=url.searchParams.get("locationId");
  const options=await api("/v1/internal/inventory-adjustments/options"+(requestedLocation!==null?"?locationId="+encodeURIComponent(requestedLocation):""),{cookieHeader:session.cookieHeader});
  if(options.response?.status===403)return shell('<div class="panel empty"><h2>Ubicación no autorizada o sin permisos</h2><a href="/inventory-adjustments">Elegir otra ubicación</a></div>',session);
  if(!options.response?.ok)return shell('<div class="panel empty"><h2>Ajustes no disponibles</h2><p>No se pudieron consultar ubicaciones y variantes autorizadas.</p></div>',session);
  const locations:any[]=options.body.locations||[];
  const selectedLocationId=Number(options.body.locationId);
  const variants:{id:number,label:string}[]=options.body.variants||[];
  const adjustmentsResult=await api(
    "/v1/internal/inventory-adjustments?locationId="+selectedLocationId,
    {cookieHeader:session.cookieHeader}
  );
  if(adjustmentsResult.response?.status===403){
    return shell('<div class="panel empty"><h2>Acceso insuficiente</h2><p>Falta permiso inventory_adjustments.read para esta ubicación.</p></div>',session);
  }

  if(!adjustmentsResult.response?.ok)return shell('<div class="panel empty"><h2>Ajustes no disponibles</h2><p>No se pudo consultar esta ubicación.</p></div>',session);
  const adjustments:any[]=Array.isArray(adjustmentsResult.body?.data)?adjustmentsResult.body.data:[];
  const selectedVariantId=Number(url.searchParams.get("variantId")||0);
  const requestedDays=Number(url.searchParams.get("days")||90);
  const performanceDays=Number.isSafeInteger(requestedDays)&&requestedDays>=30&&requestedDays<=365?requestedDays:90;
  const n=url.searchParams.get("n")||"";
  const messages:any={
    created:"Solicitud de ajuste creada. Todavía no cambia el inventario.",
    count_stale:"El stock físico registrado cambió. Vuelve a consultar y realizar el conteo antes de crear o aplicar otro ajuste.",
    count_matches:"El conteo coincide con la cantidad registrada. No se creó un ajuste.",
    reserved_exceeds_quantity:"El conteo sería inferior a las reservas vigentes. Revisa los pedidos antes de aplicar un ajuste.",
    submitted:"Solicitud enviada a aprobación.",
    approved:"Ajuste aprobado.",
    rejected:"Ajuste rechazado.",
    posted:"Ajuste aplicado al Kardex.",
    evidence:"Evidencia registrada.",
    cancelled:"Solicitud cancelada.",
    error:"No se pudo completar la acción."
  };
  const notice=messages[n]?'<div class="notice">'+esc(messages[n])+'</div>':"";

  const locationOptions=locations.map((l:any)=>
    '<option value="'+Number(l.id)+'" '+(Number(l.id)===selectedLocationId?'selected':'')+'>'+esc(l.name)+' · '+esc(l.type||"")+'</option>'
  ).join("");

  const variantOptions=variants.map((v:any)=>
    '<option value="'+v.id+'" '+(v.id===selectedVariantId?'selected':'')+'>'+esc(v.label)+'</option>'
  ).join("");

  const canCreate=options.body.canCreate===true;
  const canSubmit=options.body.canSubmit===true;
  const countResult=selectedVariantId&&variants.some(v=>v.id===selectedVariantId)
    ?await api("/v1/internal/inventory-adjustments/count?locationId="+selectedLocationId+"&variantId="+selectedVariantId,{cookieHeader:session.cookieHeader})
    :null;
  const count=countResult?.response?.ok?countResult.body:null;
  const countPanel='<section class="panel"><h2>Conteo físico por ubicación</h2><p>Cuenta todas las piezas físicas, incluidas las reservadas. La disponibilidad para venta no es el conteo físico.</p><form class="toolbar" method="get" action="/inventory-adjustments"><input type="hidden" name="locationId" value="'+selectedLocationId+'"><label>Variante exacta<select name="variantId" required><option value="">Seleccionar</option>'+variantOptions+'</select></label><button>Consultar existencias de esta ubicación</button></form>'+
    (count?'<p><strong>'+esc(count.name)+' · '+esc(count.sku)+'</strong></p><p>Físico registrado: <strong>'+esc(count.expectedQuantity)+'</strong> · Reservado: '+esc(count.reservedQuantity)+' · Disponible: '+esc(count.availableQuantity)+'</p>'+
      (canCreate?'<form class="toolbar" method="post" action="/inventory-adjustments/count"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><input type="hidden" name="locationId" value="'+selectedLocationId+'"><input type="hidden" name="variantId" value="'+selectedVariantId+'"><input type="hidden" name="expectedQuantity" value="'+esc(count.expectedQuantity)+'"><input type="hidden" name="key" value="'+crypto.randomUUID()+'"><label>Piezas físicas contadas<input type="number" inputmode="numeric" min="0" max="1000000" step="1" name="countedQuantity" required></label><label>Nota del conteo (sin datos personales)<input name="note" required maxlength="500"></label><label><input type="checkbox" name="confirmed" value="yes" required> Confirmo el conteo para esta ubicación y variante.</label><button>Crear borrador de diferencia</button></form>':'<p>Tu sesión solo permite consultar.</p>'):
      countResult?'<p>No hay cantidad física registrada para esta variante y ubicación, o no se pudo consultar.</p>':'')+'</section>';
  const canApprove=options.body.canApprove===true;
  const canPost=options.body.canPost===true;

  const cards=adjustments.length?adjustments.map((a:any)=>{
    let actions="";
    if(a.status==="DRAFT"&&canSubmit){
      actions='<form method="post" action="/inventory-adjustments/'+Number(a.id)+'/submit"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><input type="hidden" name="locationId" value="'+selectedLocationId+'"><button>Enviar a aprobación</button></form>';
    }else if(a.status==="SUBMITTED"&&canApprove){
      actions='<div class="toolbar"><form method="post" action="/inventory-adjustments/'+Number(a.id)+'/approve"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><input type="hidden" name="locationId" value="'+selectedLocationId+'"><button>Aprobar</button></form><form method="post" action="/inventory-adjustments/'+Number(a.id)+'/reject" class="toolbar"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><input type="hidden" name="locationId" value="'+selectedLocationId+'"><input name="reason" maxlength="500" placeholder="Motivo de rechazo" required><button class="ghost">Rechazar</button></form></div>';
    }else if(a.status==="APPROVED"&&canPost){
      actions='<form method="post" action="/inventory-adjustments/'+Number(a.id)+'/post"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><input type="hidden" name="locationId" value="'+selectedLocationId+'"><button>Aplicar al Kardex</button></form>';
    }

    if(a.status==="APPROVED"&&a.physicalCount&&canApprove){
      actions+='<form method="post" action="/inventory-adjustments/'+Number(a.id)+'/reject" class="toolbar"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><input type="hidden" name="locationId" value="'+selectedLocationId+'"><label>Motivo para repetir conteo<input name="reason" required maxlength="500"></label><button class="ghost">Rechazar conteo aprobado</button></form>';
    }
    const lineDetails=(Array.isArray(a.lines)?a.lines:[]).map((line:any)=>'<p>'+esc(line.sku||("Variante "+line.variantId))+' · '+(line.expectedQuantity!=null?'Físico esperado '+esc(line.expectedQuantity)+' · Físico contado '+esc(line.countedQuantity)+' · ':'')+'Diferencia '+esc(line.quantityDelta)+'</p>').join("");
    const evidenceForm=canCreate&&(a.status==="DRAFT"||a.status==="SUBMITTED")
      ?'<details style="margin-top:12px"><summary>Agregar evidencia</summary><form method="post" action="/inventory-adjustments/'+Number(a.id)+'/evidence" class="toolbar"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><input type="hidden" name="locationId" value="'+selectedLocationId+'"><label>Tipo<select name="evidenceType"><option>DOCUMENT</option><option>PHOTO</option><option>COUNT_SHEET</option><option>COURIER_REPORT</option><option>POLICE_REPORT_REFERENCE</option><option>OTHER</option></select></label><label>Referencia privada<input name="objectReference" maxlength="1000" required placeholder="private://..."></label><label>Descripción<input name="description" maxlength="500"></label><button>Registrar evidencia</button></form></details>'
      :"";

    return '<article class="item"><div class="item-head"><div><h3>'+esc(a.requestNumber)+'</h3><div class="meta">'+esc(a.reasonCode)+' · riesgo '+esc(a.riskLevel)+' · ubicación '+Number(a.locationId)+'</div></div><span class="pill '+(a.riskLevel==="HIGH"||a.riskLevel==="CRITICAL"?'high':'')+'">'+esc(a.status)+'</span></div>'+lineDetails+actions+evidenceForm+'</article>';
  }).join(""):'<div class="panel empty">Todavía no hay solicitudes de ajuste en esta ubicación.</div>';

  return shell(
    '<div class="eyebrow">Inventario</div><h1>Ajustes y merma</h1><p class="meta">Los cambios excepcionales pasan por solicitud, aprobación y posting auditable antes de modificar el Kardex.</p>'+
    notice+
    '<section class="panel" style="margin-bottom:18px"><form method="get" action="/inventory-adjustments" class="toolbar"><label>Ubicación<select name="locationId">'+locationOptions+'</select></label><button>Ver ubicación</button></form></section>'+
    countPanel+
    (canCreate?'<section class="panel" style="margin-bottom:18px"><h3>Nueva solicitud manual</h3><form method="post" action="/inventory-adjustments" class="actions"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><label>Ubicación<select name="locationId">'+locationOptions+'</select></label><label>Variante<select name="variantId" required>'+variantOptions+'</select></label><label>Delta<input name="quantityDelta" type="number" step="1" required placeholder="-1 o 1"></label><label>Motivo<select name="reasonCode"><option>DAMAGE</option><option>THEFT_SUSPECTED</option><option>THEFT_CONFIRMED</option><option>LOSS_IN_TRANSIT</option><option>LOST_IN_STORE</option><option>EXPIRED</option><option>CONTAMINATED</option><option>DESTRUCTION</option><option>ADMIN_CORRECTION</option><option>RECOVERY_FOUND</option><option>OTHER</option></select></label><label>Detalle<input name="reasonText" maxlength="500"></label><button>Crear solicitud</button></form></section>':'')+
    '<section class="queue">'+cards+'</section>',
    session
  );
}


async function healthDeskPage(url:URL,session:Session){
  const result=await api("/v1/internal/health-desk",{cookieHeader:session.cookieHeader});
  if(result.response?.status===403){
    return shell('<div class="panel empty"><h2>Acceso insuficiente</h2><p>Falta permiso health.read.</p></div>',session);
  }
  if(!result.response?.ok){
    return shell('<div class="panel empty"><h2>Health Desk no disponible</h2><p>No se pudo consultar el Commerce Core.</p></div>',session);
  }

  const summary=result.body?.summary||{};
  const signals:any[]=Array.isArray(result.body?.signals)?result.body.signals:[];
  const incidents:any[]=Array.isArray(result.body?.incidents)?result.body.incidents:[];
  const permissions=new Set(Array.isArray(session.user?.permissions)?session.user.permissions:[]);
  const canManage=permissions.has("health.incidents.manage");
  const canResolve=permissions.has("health.incidents.resolve");
  const n=url.searchParams.get("n")||"";
  const messages:any={
    refreshed:"Señales actualizadas.",
    acknowledged:"Incidente reconocido.",
    investigating:"Incidente en investigación.",
    resolved:"Incidente resuelto.",
    error:"No se pudo completar la acción."
  };
  const notice=messages[n]?'<div class="notice">'+esc(messages[n])+'</div>':"";

  const metrics='<section class="grid" style="margin-bottom:18px">'+
    '<div class="metric"><span>Estado</span><b>'+esc(result.body?.overall||"UNKNOWN")+'</b></div>'+
    '<div class="metric"><span>Señales activas</span><b>'+Number(summary.activeSignals||0)+'</b></div>'+
    '<div class="metric"><span>Críticas</span><b>'+Number(summary.criticalSignals||0)+'</b></div>'+
    '<div class="metric"><span>Incidentes abiertos</span><b>'+Number(summary.openIncidents||0)+'</b></div>'+
  '</section>';

  const signalCards=signals.length?signals.map((s:any)=>
    '<article class="item"><div class="item-head"><div><h3>'+esc(s.signalType)+'</h3>'+
    '<div class="meta">'+esc(s.sourceType)+' · '+esc(s.message)+'</div></div>'+
    '<span class="pill '+(s.severity==="CRITICAL"?'high':'')+'">'+esc(s.status)+' · '+esc(s.severity)+'</span></div>'+
    '<div class="meta">Valor: '+(s.observedValue==null?'—':Number(s.observedValue))+
    (s.unit?' '+esc(s.unit):'')+' · Última lectura: '+esc(String(s.lastSeenAt||"—"))+'</div></article>'
  ).join(""):'<div class="panel empty">Todavía no hay señales. Usa Actualizar señales.</div>';

  const incidentCards=incidents.length?incidents.map((i:any)=>{
    let actions="";
    if(["OPEN","ACKNOWLEDGED","INVESTIGATING"].includes(i.status)){
      const parts:string[]=[];
      if(canManage&&i.status==="OPEN"){
        parts.push('<form method="post" action="/health-desk/incidents/'+Number(i.id)+'/acknowledge"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><button>Reconocer</button></form>');
      }
      if(canManage&&i.status!=="INVESTIGATING"){
        parts.push('<form method="post" action="/health-desk/incidents/'+Number(i.id)+'/investigate"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><button class="ghost">Investigar</button></form>');
      }
      if(canResolve){
        parts.push('<form method="post" action="/health-desk/incidents/'+Number(i.id)+'/resolve" class="toolbar"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><input name="note" maxlength="500" placeholder="Resolución / nota"><button>Resolver</button></form>');
      }
      actions='<div class="toolbar">'+parts.join("")+'</div>';
    }
    return '<article id="incident-'+Number(i.id)+'" class="item"><div class="item-head"><div><h3>'+esc(i.incidentNumber)+'</h3>'+
      '<div class="meta">'+esc(i.incidentType)+' · '+esc(i.summary)+'</div></div>'+
      '<span class="pill '+(i.severity==="CRITICAL"?'high':'')+'">'+esc(i.status)+' · '+esc(i.severity)+'</span></div>'+
      actions+'</article>';
  }).join(""):'<div class="panel empty">No hay incidentes persistidos.</div>';

  const refresh=canManage
    ?'<form method="post" action="/health-desk/refresh" style="margin:14px 0"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'"><button>Actualizar señales</button></form>'
    :'';

  return shell(
    '<div class="eyebrow">Operación</div><h1>Health Desk</h1>'+
    '<p class="meta">Observabilidad operativa. Esta pantalla no modifica inventario, pagos, pedidos ni fulfillment.</p>'+
    notice+refresh+metrics+
    '<section style="margin-bottom:24px"><h2>Señales</h2><div class="queue">'+signalCards+'</div></section>'+
    '<section><h2>Incidentes</h2><div class="queue">'+incidentCards+'</div></section>',
    session
  );
}

async function economicReadinessPage(session:Session){
  const result=await api("/v1/internal/economic-readiness",{cookieHeader:session.cookieHeader});
  if(result.response?.status===403){
    return shell('<div class="panel empty"><h2>Acceso insuficiente</h2><p>Falta permiso economics.policy.read.</p></div>',session);
  }
  if(!result.response?.ok){
    return shell('<div class="panel empty"><h2>Readiness no disponible</h2><p>No se pudo consultar el Commerce Core.</p></div>',session);
  }

  const settlement:any=result.body?.settlement||{};
  const commissions:any=result.body?.commissions||{};
  const sellerItems:any[]=Array.isArray(settlement.items)?settlement.items:[];
  const commissionItems:any[]=Array.isArray(commissions.items)?commissions.items:[];

  const blockerList=(values:unknown)=>{
    const rows=Array.isArray(values)?values:[];
    return rows.length
      ?'<ul class="meta" style="margin:8px 0 0;padding-left:20px">'+rows.map((x:any)=>'<li>'+esc(x)+'</li>').join("")+'</ul>'
      :'<div class="meta" style="margin-top:8px">Sin blockers.</div>';
  };

  const sellerCards=sellerItems.length?sellerItems.map((x:any)=>{
    const activation=Array.isArray(x.blockers?.activation)?x.blockers.activation:[];
    const fiscal=Array.isArray(x.blockers?.fiscal)?x.blockers.fiscal:[];
    return '<article class="item"><div class="item-head"><div><h3>'+esc(x.sellerDisplayName||("Seller "+x.sellerId))+'</h3>'+
      '<div class="meta">Agreement #'+Number(x.agreementId)+' · '+esc(x.status)+'</div></div>'+
      '<span class="pill '+(!x.settlementReady?'high':'')+'">'+(x.settlementReady?'READY':'BLOCKED')+'</span></div>'+
      '<div class="meta" style="margin-top:10px"><b>Activación</b></div>'+blockerList(activation)+
      '<div class="meta" style="margin-top:10px"><b>Fiscal</b></div>'+blockerList(fiscal)+
      '</article>';
  }).join(""):'<div class="panel empty">No hay acuerdos aprobados o activos para evaluar.</div>';

  const commissionCards=commissionItems.length?commissionItems.map((x:any)=>{
    const activation=Array.isArray(x.blockers?.activation)?x.blockers.activation:[];
    return '<article class="item"><div class="item-head"><div><h3>'+esc(x.name||("Rule "+x.ruleId))+'</h3>'+
      '<div class="meta">Versión '+Number(x.version||0)+' · '+esc(x.status)+'</div></div>'+
      '<span class="pill '+(!x.commissionReady?'high':'')+'">'+(x.commissionReady?'READY':'BLOCKED')+'</span></div>'+
      blockerList(activation)+'</article>';
  }).join(""):'<div class="panel empty">No hay CommissionRule aprobadas o activas para evaluar.</div>';

  const moneyEnabled=Boolean(result.body?.moneyCreationEnabled);
  const guard='<div class="notice"><b>Creación de dinero: '+(moneyEnabled?'HABILITADA':'DESACTIVADA')+'.</b> Esta pantalla es solo de diagnóstico y no calcula liquidaciones, comisiones ni pagos.</div>';

  return shell(
    '<div class="eyebrow">Gobernanza económica</div><h1>Policy Readiness</h1>'+
    '<p class="meta">Muestra qué políticas están completas y cuáles siguen bloqueadas. No modifica acuerdos ni reglas.</p>'+
    guard+
    '<section class="grid" style="margin-bottom:20px">'+
      '<div class="metric"><span>Seller agreements</span><b>'+Number(settlement.configured||0)+'</b></div>'+
      '<div class="metric"><span>Seller ready</span><b>'+Number(settlement.ready||0)+'</b></div>'+
      '<div class="metric"><span>Commission rules</span><b>'+Number(commissions.configured||0)+'</b></div>'+
      '<div class="metric"><span>Commission ready</span><b>'+Number(commissions.ready||0)+'</b></div>'+
    '</section>'+
    '<section style="margin-bottom:28px"><h2>Seller settlement readiness</h2><div class="queue">'+sellerCards+'</div></section>'+
    '<section><h2>Staff commission readiness</h2><div class="queue">'+commissionCards+'</div></section>',
    session
  );
}


async function productIntelligencePage(url:URL,session:Session){
  const requestedDays=Number(url.searchParams.get("days")||90);
  const days=Number.isSafeInteger(requestedDays)&&requestedDays>=7&&requestedDays<=365?requestedDays:90;
  const result=await api("/v1/internal/product-intelligence?days="+days,{cookieHeader:session.cookieHeader});
  if(result.response?.status===403){
    return shell('<div class="panel empty"><h2>Acceso insuficiente</h2><p>Falta permiso reports.read.</p></div>',session);
  }
  if(!result.response?.ok){
    return shell('<div class="panel empty"><h2>Inteligencia no disponible</h2><p>No se pudo consultar el Commerce Core.</p></div>',session);
  }

  const summary:any=result.body?.summary||{};
  const products:any[]=Array.isArray(result.body?.products)?result.body.products:[];
  const categories:any[]=Array.isArray(result.body?.categories)?result.body.categories:[];
  const missing:any[]=Array.isArray(result.body?.missingDemand)?result.body.missingDemand:[];

  const money=(value:any)=>{
    const entries=Object.entries(value&&typeof value==="object"?value:{});
    if(!entries.length)return "—";
    return entries.map(([currency,minor])=>esc(currency)+" "+(Number(minor||0)/100).toFixed(2)).join(" · ");
  };

  const productCards=products.length?products.slice(0,30).map((p:any,index:number)=>{
    const mix=p.ownershipMix||{};
    return '<article class="item"><div class="item-head"><div><div class="eyebrow">#'+(index+1)+' · '+esc(p.category||"Sin categoría")+'</div><h3>'+esc(p.name)+'</h3>'+
      '<div class="meta">'+esc(p.brand||"Sin marca")+' · venta completada '+money(p.completedGrossByCurrency)+'</div></div>'+
      '<span class="pill">'+Number(p.completedUnits||0)+' unidades</span></div>'+
      '<div class="grid" style="margin-top:12px">'+
        '<div class="metric"><span>Completadas</span><b>'+Number(p.completedUnits||0)+'</b></div>'+
        '<div class="metric"><span>Devueltas</span><b>'+Number(p.returnedUnits||0)+'</b></div>'+
        '<div class="metric"><span>Stock disponible</span><b>'+Number(p.currentAvailableUnits||0)+'</b></div>'+
        '<div class="metric"><span>Señales demanda</span><b>'+Number(p.demandSignals||0)+'</b></div>'+
      '</div>'+
      '<div class="meta" style="margin-top:12px">Ownership histórico: MR '+Number(mix.mrOwnedUnits||0)+' · terceros '+Number(mix.thirdPartyUnits||0)+' · sin clasificar '+Number(mix.unclassifiedUnits||0)+'</div>'+
      '<div class="meta">Interés reposición '+Number(p.restockInterest||0)+' · solicitudes vinculadas '+Number(p.productRequests||0)+' · cobertura de costo '+Number(p.costCoveragePct||0).toFixed(1)+'%</div>'+
      '<div class="meta">Margen bruto proxy conocido: '+money(p.knownGrossMarginProxyByCurrency)+'</div>'+
      (p.productId?'<div style="margin-top:12px"><a class="ghost" href="/assortment-decisions?productId='+Number(p.productId)+'" style="display:inline-flex;text-decoration:none;border-radius:999px;padding:10px 13px;font-weight:900">Registrar decisión</a></div>':'')+
      '</article>';
  }).join(""):'<div class="panel empty">Aún no hay actividad suficiente en esta ventana.</div>';

  const categoryCards=categories.length?categories.slice(0,20).map((x:any,index:number)=>
    '<article class="item"><div class="item-head"><div><div class="eyebrow">#'+(index+1)+'</div><h3>'+esc(x.category)+'</h3>'+
    '<div class="meta">'+Number(x.productsWithActivity||0)+' productos con señal · venta completada '+money(x.completedGrossByCurrency)+'</div></div>'+
    '<span class="pill">'+Number(x.completedUnits||0)+' unidades</span></div>'+
    '<div class="meta">Devueltas '+Number(x.returnedUnits||0)+' · stock '+Number(x.currentAvailableUnits||0)+' · demanda '+Number(x.demandSignals||0)+' · cobertura de costo '+Number(x.costCoveragePct||0).toFixed(1)+'%</div>'+
    '<div style="margin-top:12px"><a class="ghost" href="/assortment-decisions?category='+encodeURIComponent(String(x.category||""))+'" style="display:inline-flex;text-decoration:none;border-radius:999px;padding:10px 13px;font-weight:900">Registrar decisión</a></div></article>'
  ).join(""):'<div class="panel empty">Sin categorías con actividad.</div>';

  const missingDemand=missing.length
    ?'<ol>'+missing.map((x:any)=>'<li>'+esc(x.item)+' <span class="score">'+Number(x.count||0)+'</span></li>').join("")+'</ol>'
    :'<p class="meta">No hay solicitudes no vinculadas en esta ventana.</p>';

  const filters='<form method="get" action="/product-intelligence" class="toolbar"><label>Ventana<select name="days">'+
    [30,60,90,180,365].map(v=>'<option value="'+v+'" '+(v===days?'selected':'')+'>'+v+' días</option>').join("")+
    '</select></label><button>Actualizar</button></form>';

  return shell(
    '<div class="eyebrow">Decisiones de surtido</div><h1>Inteligencia de producto</h1>'+
    '<p class="meta">Señales observables para decidir qué seguir probando, comprar directamente o estudiar para marca propia. No existe score automático ni recomendación de inversión.</p>'+
    filters+
    '<div class="notice">El “margen bruto proxy” usa precio de línea menos cost basis histórico conocido. No incluye todas las asignaciones, impuestos, fees o costos operativos y no es utilidad contable.</div>'+
    '<section class="grid" style="margin-bottom:22px">'+
      '<div class="metric"><span>Órdenes completadas</span><b>'+Number(summary.completedOrders||0)+'</b></div>'+
      '<div class="metric"><span>Unidades completadas</span><b>'+Number(summary.completedUnits||0)+'</b></div>'+
      '<div class="metric"><span>Unidades devueltas</span><b>'+Number(summary.returnedUnits||0)+'</b></div>'+
      '<div class="metric"><span>Cobertura de costo</span><b>'+Number(summary.costCoveragePct||0).toFixed(1)+'%</b></div>'+
    '</section>'+
    '<section style="margin-bottom:28px"><h2>Productos</h2><div class="queue">'+productCards+'</div></section>'+
    '<section style="margin-bottom:28px"><h2>Categorías</h2><div class="queue">'+categoryCards+'</div></section>'+
    '<section class="intel-card"><div class="eyebrow" style="color:#d8b96d">Demanda no cubierta</div><h3>Solicitudes sin producto vinculado</h3>'+missingDemand+'</section>',
    session
  );
}


async function assortmentDecisionsPage(url:URL,session:Session){
  const permissions=new Set(Array.isArray(session.user?.permissions)?session.user.permissions:[]);
  const canManage=permissions.has("assortment.decisions.manage");

  const status=String(url.searchParams.get("status")||"").toUpperCase();
  const query=status?"?status="+encodeURIComponent(status):"";
  const [decisionsResult,catalogResultApi]=await Promise.all([
    api("/v1/internal/assortment-decisions"+query,{cookieHeader:session.cookieHeader}),
    api("/v1/internal/catalog",{cookieHeader:session.cookieHeader})
  ]);

  if(decisionsResult.response?.status===403){
    return shell('<div class="panel empty"><h2>Acceso insuficiente</h2><p>Falta permiso assortment.decisions.read.</p></div>',session);
  }
  if(!decisionsResult.response?.ok){
    return shell('<div class="panel empty"><h2>Decisiones no disponibles</h2><p>No se pudo consultar el registro de surtido.</p></div>',session);
  }

  const rows:any[]=Array.isArray(decisionsResult.body?.data)?decisionsResult.body.data:[];
  const products:any[]=catalogResultApi.response?.ok&&Array.isArray(catalogResultApi.body?.data)?catalogResultApi.body.data:[];
  const prefillProductId=Number(url.searchParams.get("productId")||0);
  const prefillCategory=String(url.searchParams.get("category")||"").slice(0,120);
  const n=url.searchParams.get("n")||"";
  const messages:any={
    created:"Decisión registrada.",
    updated:"Decisión actualizada.",
    error:"No se pudo completar la acción."
  };
  const notice=messages[n]?'<div class="notice">'+esc(messages[n])+'</div>':"";

  const productOptions=products.map((p:any)=>
    '<option value="'+Number(p.id)+'" '+(Number(p.id)===prefillProductId?'selected':'')+'>'+esc(p.name)+' · '+esc(p.category||"Sin categoría")+'</option>'
  ).join("");

  const directionOptions=(selected:string)=>[
    ["WATCH","Observar"],
    ["SOURCE_SUPPLIER","Buscar proveedor"],
    ["EVALUATE_DIRECT_BUY","Evaluar compra directa"],
    ["PRIVATE_LABEL_CANDIDATE","Candidato a marca propia"],
    ["HOLD","En espera"],
    ["DECLINED","Descartado"]
  ].map(([value,label])=>'<option value="'+value+'" '+(selected===value?'selected':'')+'>'+label+'</option>').join("");

  const statusOptions=(selected:string)=>[
    ["OPEN","Abierta"],
    ["VALIDATED","Validada"],
    ["DISMISSED","Desestimada"],
    ["ARCHIVED","Archivada"]
  ].map(([value,label])=>'<option value="'+value+'" '+(selected===value?'selected':'')+'>'+label+'</option>').join("");

  const createForm=canManage
    ?'<section class="panel" style="margin-bottom:18px"><h3>Nueva decisión</h3>'+
      '<p class="meta">Registrar una dirección no ejecuta compras ni cambia el catálogo. La evidencia y el razonamiento quedan auditados.</p>'+
      '<form method="post" action="/assortment-decisions" class="actions">'+
        '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
        '<label>Target<select name="targetType"><option value="PRODUCT" '+(prefillCategory?'':'selected')+'>Producto</option><option value="CATEGORY" '+(prefillCategory?'selected':'')+'>Categoría</option></select></label>'+
        '<label>Producto<select name="productId"><option value="">—</option>'+productOptions+'</select></label>'+
        '<label>Categoría<input name="category" maxlength="120" value="'+esc(prefillCategory)+'" placeholder="Ej. Calzado"></label>'+
        '<label>Dirección<select name="direction">'+directionOptions("WATCH")+'</select></label>'+
        '<label>Prioridad<select name="priority"><option value="0">0</option><option value="1" selected>1</option><option value="2">2</option><option value="3">3</option></select></label>'+
        '<label>Razonamiento<textarea name="rationale" required minlength="8" maxlength="4000" placeholder="Qué observamos y por qué vale la pena seguir esta dirección"></textarea></label>'+
        '<label>Evidencia / referencia<input name="evidenceReference" maxlength="1000" placeholder="Reporte, conversación, proveedor, métrica..."></label>'+
        '<button>Registrar</button>'+
      '</form></section>'
    :'';

  const cards=rows.length?rows.map((d:any)=>{
    const owner=d.owner?.displayName||"Sin responsable";
    const actor=d.updatedBy?.displayName||d.createdBy?.displayName||"—";
    const target=d.targetType==="PRODUCT"?"Producto":"Categoría";
    const edit=canManage&&d.status!=="ARCHIVED"
      ?'<details style="margin-top:12px"><summary>Actualizar decisión</summary>'+
        '<form method="post" action="/assortment-decisions/'+Number(d.id)+'/update" class="actions" style="margin-top:10px">'+
          '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
          '<label>Dirección<select name="direction">'+directionOptions(String(d.direction))+'</select></label>'+
          '<label>Estado<select name="status">'+statusOptions(String(d.status))+'</select></label>'+
          '<label>Prioridad<select name="priority">'+[0,1,2,3].map(v=>'<option value="'+v+'" '+(Number(d.priority)===v?'selected':'')+'>'+v+'</option>').join("")+'</select></label>'+
          '<label>Razonamiento<textarea name="rationale" required minlength="8" maxlength="4000">'+esc(d.rationale||"")+'</textarea></label>'+
          '<label>Evidencia<input name="evidenceReference" maxlength="1000" value="'+esc(d.evidenceReference||"")+'"></label>'+
          '<label>Nota de cambio<input name="note" maxlength="1000" placeholder="Por qué cambia la decisión"></label>'+
          '<button>Guardar cambio</button>'+
        '</form></details>'
      :'';

    return '<article class="item"><div class="item-head"><div><div class="eyebrow">'+esc(target)+' · prioridad '+Number(d.priority||0)+'</div><h3>'+esc(d.targetLabel)+'</h3>'+
      '<div class="meta">'+esc(d.direction)+' · responsable '+esc(owner)+' · actualizado por '+esc(actor)+'</div></div>'+
      '<span class="pill '+(d.status==="DISMISSED"?'high':'')+'">'+esc(d.status)+'</span></div>'+
      '<div class="message">'+esc(d.rationale)+'</div>'+
      (d.evidenceReference?'<div class="meta">Evidencia: '+esc(d.evidenceReference)+'</div>':'')+
      '<div class="meta">Actualizado: '+esc(String(d.updatedAt||"—"))+'</div>'+
      edit+'</article>';
  }).join(""):'<div class="panel empty">Todavía no hay decisiones registradas.</div>';

  const filters='<form method="get" action="/assortment-decisions" class="toolbar"><label>Estado<select name="status"><option value="">Todos</option>'+
    ["OPEN","VALIDATED","DISMISSED","ARCHIVED"].map(v=>'<option value="'+v+'" '+(status===v?'selected':'')+'>'+v+'</option>').join("")+
    '</select></label><button>Filtrar</button></form>';

  return shell(
    '<div class="eyebrow">Gobernanza de surtido</div><h1>Registro de decisiones</h1>'+
    '<p class="meta">Convierte señales en decisiones humanas trazables. No crea compras, no publica productos y no activa marca propia.</p>'+
    notice+filters+createForm+
    '<section class="queue">'+cards+'</section>',
    session
  );
}


async function sourcingPage(url:URL,session:Session){
  const permissions=new Set(Array.isArray(session.user?.permissions)?session.user.permissions:[]);
  const canWrite=permissions.has("suppliers.write");
  const selectedVariantId=Number(url.searchParams.get("variantId")||0);

  const [offersResult,suppliersResult,catalogResultApi,performanceResult]=await Promise.all([
    api("/v1/internal/sourcing/offers"+(selectedVariantId?"?variantId="+selectedVariantId:""),{cookieHeader:session.cookieHeader}),
    api("/v1/internal/suppliers?active=true",{cookieHeader:session.cookieHeader}),
    api("/v1/internal/catalog",{cookieHeader:session.cookieHeader}),
    api("/v1/internal/supplier-performance?days="+performanceDays,{cookieHeader:session.cookieHeader})
  ]);

  if(offersResult.response?.status===403||suppliersResult.response?.status===403){
    return shell('<div class="panel empty"><h2>Acceso insuficiente</h2><p>Falta permiso suppliers.read.</p></div>',session);
  }
  if(!offersResult.response?.ok||!suppliersResult.response?.ok||!catalogResultApi.response?.ok){
    return shell('<div class="panel empty"><h2>Sourcing no disponible</h2><p>No se pudieron cargar proveedores, catálogo u ofertas.</p></div>',session);
  }

  const offers:any[]=Array.isArray(offersResult.body?.data)?offersResult.body.data:[];
  const suppliers:any[]=Array.isArray(suppliersResult.body?.data)?suppliersResult.body.data:[];
  const products:any[]=Array.isArray(catalogResultApi.body?.data)?catalogResultApi.body.data:[];
  const variants:any[]=products.flatMap((p:any)=>
    (Array.isArray(p.variants)?p.variants:[]).map((v:any)=>({
      ...v,
      productId:Number(p.id),
      productName:p.name,
      category:p.category||"Sin categoría"
    }))
  );

  let comparison:any=null;
  if(selectedVariantId){
    const r=await api("/v1/internal/sourcing/comparison?variantId="+selectedVariantId,{cookieHeader:session.cookieHeader});
    if(r.response?.ok)comparison=r.body;
  }

  const n=url.searchParams.get("n")||"";
  const messages:any={
    created:"Oferta de sourcing registrada.",
    updated:"Oferta de sourcing actualizada.",
    error:"No se pudo completar la acción."
  };
  const notice=messages[n]?'<div class="notice">'+esc(messages[n])+'</div>':"";

  const supplierOptions=suppliers.map((s:any)=>
    '<option value="'+Number(s.id)+'">'+esc(s.name)+' · '+esc(s.defaultCurrency||"sin moneda")+'</option>'
  ).join("");

  const variantOptions=variants.map((v:any)=>
    '<option value="'+Number(v.id)+'" '+(Number(v.id)===selectedVariantId?'selected':'')+'>'+
    esc(v.productName)+' · '+esc(v.sku)+' · '+esc(v.size||"Sin talla")+' · '+esc(v.color||"Sin color")+'</option>'
  ).join("");

  const filter='<section class="panel" style="margin-bottom:18px"><form method="get" action="/sourcing" class="toolbar">'+
    '<label>Comparar variante<select name="variantId"><option value="">Todas</option>'+variantOptions+'</select></label>'+
    '<label>Desempeño<select name="days">'+[30,90,180,365].map(v=>'<option value="'+v+'" '+(v===performanceDays?'selected':'')+'>'+v+' días</option>').join("")+'</select></label>'+
    '<button>Actualizar</button></form></section>';

  const createForm=canWrite&&suppliers.length&&variants.length
    ?'<section class="panel" style="margin-bottom:18px"><h3>Nueva relación proveedor-variante</h3>'+
      '<p class="meta">Registrar una oferta no crea una orden de compra. Los valores son términos de sourcing vigentes/verificados.</p>'+
      '<form method="post" action="/sourcing/offers" class="actions">'+
        '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
        '<input type="hidden" name="returnVariantId" value="'+(selectedVariantId||"")+'">'+
        '<label>Proveedor<select name="supplierId" required>'+supplierOptions+'</select></label>'+
        '<label>Variante<select name="variantId" required>'+variantOptions+'</select></label>'+
        '<label>SKU proveedor<input name="supplierSku" maxlength="160"></label>'+
        '<label>Costo cotizado<input name="quotedCost" type="number" min="0" step="0.01" placeholder="Opcional"></label>'+
        '<label>Moneda<input name="currency" maxlength="3" value="HNL" required></label>'+
        '<label>MOQ<input name="moq" type="number" min="1" step="1" placeholder="Opcional"></label>'+
        '<label>Lead time (días)<input name="leadTimeDays" type="number" min="0" step="1" placeholder="Opcional"></label>'+
        '<label>País origen<input name="originCountryCode" maxlength="2" placeholder="HN"></label>'+
        '<label style="display:flex;align-items:center;gap:8px"><input name="preferred" type="checkbox" style="width:auto"> Preferido</label>'+
        '<label>Nota<input name="note" maxlength="1000"></label>'+
        '<button>Registrar oferta</button>'+
      '</form></section>'
    :'';

  const performanceHtml=performance
    ?(()=>{
      const summary=performance.summary||{};
      const perfRows:any[]=Array.isArray(performance.suppliers)?performance.suppliers:[];
      const money=(value:any)=>{
        const entries=Object.entries(value&&typeof value==="object"?value:{});
        return entries.length?entries.map(([currency,minor])=>esc(currency)+" "+(Number(minor||0)/100).toFixed(2)).join(" · "):"—";
      };
      const cards=perfRows
        .filter((x:any)=>Number(x.purchaseOrders?.total||0)>0||Number(x.sourcing?.activeOffers||0)>0)
        .slice(0,20)
        .map((x:any)=>{
          const first=x.timing?.avgDaysToFirstReceipt;
          const complete=x.timing?.avgDaysToCompleteReceipt;
          const onTime=x.timing?.onTimeCompletionPct;
          return '<article class="item"><div class="item-head"><div><h3>'+esc(x.supplier?.name||"Proveedor")+'</h3>'+
            '<div class="meta">'+esc(x.supplier?.countryCode||"—")+' · '+Number(x.purchaseOrders?.total||0)+' POs · '+Number(x.sourcing?.activeOffers||0)+' ofertas activas</div></div>'+
            '<span class="pill">'+(x.units?.receiptProgressPct==null?'SIN BASE':Number(x.units.receiptProgressPct).toFixed(1)+'% recibido')+'</span></div>'+
            '<div class="meta">Unidades '+Number(x.units?.received||0)+' / '+Number(x.units?.ordered||0)+
            ' · primera recepción '+(first==null?'—':Number(first).toFixed(1)+' días')+
            ' · recepción completa '+(complete==null?'—':Number(complete).toFixed(1)+' días')+'</div>'+
            '<div class="meta">On-time '+(onTime==null?'sin muestra':Number(onTime).toFixed(1)+'% ('+Number(x.timing?.onTimeEligibleOrders||0)+' elegibles)')+
            ' · costo recibido '+money(x.receivedCostByCurrency)+'</div></article>';
        }).join("");
      return '<section style="margin-bottom:24px"><div class="eyebrow">Histórico operativo</div><h2>Señales de desempeño de proveedores</h2>'+
        '<p class="meta">Datos de compras y recepciones de '+performanceDays+' días. No existe score compuesto ni selección automática.</p>'+
        '<div class="grid" style="margin-bottom:14px">'+
          '<div class="metric"><span>POs</span><b>'+Number(summary.purchaseOrders||0)+'</b></div>'+
          '<div class="metric"><span>Recibidas</span><b>'+Number(summary.received||0)+'</b></div>'+
          '<div class="metric"><span>Parciales</span><b>'+Number(summary.partiallyReceived||0)+'</b></div>'+
          '<div class="metric"><span>Progreso unidades</span><b>'+(summary.receiptProgressPct==null?'—':Number(summary.receiptProgressPct).toFixed(1)+'%')+'</b></div>'+
        '</div><div class="queue">'+(cards||'<div class="panel empty">Todavía no hay historial de procurement en esta ventana.</div>')+'</div></section>';
    })()
    :'<div class="notice">Las señales históricas requieren también permiso procurement.read.</div>';

  const comparisonHtml=comparison
    ?'<section class="panel" style="margin-bottom:18px"><div class="eyebrow">Comparación por variante</div><h2>'+esc(comparison.variant?.productName||"")+' · '+esc(comparison.variant?.sku||"")+'</h2>'+
      '<p class="meta">Precio retail: '+esc(comparison.variant?.retailCurrency||"")+' '+(Number(comparison.variant?.retailPriceMinor||0)/100).toFixed(2)+
      '. No se aplica conversión FX y el spread mostrado no es margen landed ni utilidad contable.</p>'+
      ((Array.isArray(comparison.currencyGroups)?comparison.currencyGroups:[]).map((g:any)=>
        '<div style="margin-top:16px"><h3>'+esc(g.currency)+' '+(g.comparableToRetail?'· comparable con retail':'· moneda distinta')+'</h3>'+
        '<div class="queue">'+(Array.isArray(g.offers)?g.offers:[]).map((o:any)=>
          '<article class="item"><div class="item-head"><div><b>'+esc(o.supplier?.name||"Proveedor")+'</b>'+
          '<div class="meta">Costo '+(o.quotedCostMinor==null?'sin cotizar':esc(o.currency)+' '+(Number(o.quotedCostMinor)/100).toFixed(2))+
          ' · MOQ '+(o.moq==null?'—':Number(o.moq))+' · lead '+(o.leadTimeDays==null?'—':Number(o.leadTimeDays)+' días')+'</div></div>'+
          '<span class="pill">'+(o.preferred?'PREFERIDO':'OFERTA')+'</span></div>'+
          '<div class="meta">Spread retail: '+(o.retailSpreadMinor==null?'no comparable':esc(o.currency)+' '+(Number(o.retailSpreadMinor)/100).toFixed(2))+
          ' · verificado '+esc(String(o.lastVerifiedAt||"—"))+'</div></article>'
        ).join("")+'</div></div>'
      ).join("")||'<div class="empty">No hay ofertas activas para esta variante.</div>')+
      '</section>'
    :'';

  const cards=offers.length?offers.map((o:any)=>{
    const edit=canWrite
      ?'<details style="margin-top:12px"><summary>Actualizar oferta</summary><form method="post" action="/sourcing/offers/'+Number(o.id)+'/update" class="actions" style="margin-top:10px">'+
        '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
        '<input type="hidden" name="returnVariantId" value="'+(selectedVariantId||"")+'">'+
        '<label>SKU proveedor<input name="supplierSku" maxlength="160" value="'+esc(o.supplierSku||"")+'"></label>'+
        '<label>Costo cotizado<input name="quotedCost" type="number" min="0" step="0.01" value="'+(o.quotedCostMinor==null?'':(Number(o.quotedCostMinor)/100).toFixed(2))+'"></label>'+
        '<label>Moneda<input name="currency" maxlength="3" value="'+esc(o.currency)+'" required></label>'+
        '<label>MOQ<input name="moq" type="number" min="1" step="1" value="'+(o.moq==null?'':Number(o.moq))+'"></label>'+
        '<label>Lead time<input name="leadTimeDays" type="number" min="0" step="1" value="'+(o.leadTimeDays==null?'':Number(o.leadTimeDays))+'"></label>'+
        '<label>Origen<input name="originCountryCode" maxlength="2" value="'+esc(o.originCountryCode||"")+'"></label>'+
        '<label style="display:flex;align-items:center;gap:8px"><input name="preferred" type="checkbox" style="width:auto" '+(o.preferred?'checked':'')+'> Preferido</label>'+
        '<label style="display:flex;align-items:center;gap:8px"><input name="active" type="checkbox" style="width:auto" '+(o.active?'checked':'')+'> Activa</label>'+
        '<label>Nota<input name="note" maxlength="1000"></label>'+
        '<button>Guardar</button></form></details>'
      :'';

    return '<article class="item"><div class="item-head"><div><div class="eyebrow">'+esc(o.variant?.category||"Sin categoría")+'</div>'+
      '<h3>'+esc(o.variant?.productName||"Producto")+' · '+esc(o.variant?.sku||"")+'</h3>'+
      '<div class="meta">'+esc(o.supplier?.name||"Proveedor")+' · costo '+(o.quotedCostMinor==null?'sin cotizar':esc(o.currency)+' '+(Number(o.quotedCostMinor)/100).toFixed(2))+
      ' · MOQ '+(o.moq==null?'—':Number(o.moq))+' · lead '+(o.leadTimeDays==null?'—':Number(o.leadTimeDays)+' días')+'</div></div>'+
      '<span class="pill">'+(o.active?(o.preferred?'PREFERIDO':'ACTIVA'):'INACTIVA')+'</span></div>'+
      '<div class="meta">SKU proveedor '+esc(o.supplierSku||"—")+' · origen '+esc(o.originCountryCode||"—")+
      ' · verificado '+esc(String(o.lastVerifiedAt||"—"))+'</div>'+edit+'</article>';
  }).join(""):'<div class="panel empty">Todavía no hay relaciones proveedor-variante registradas.</div>';

  return shell(
    '<div class="eyebrow">Abastecimiento</div><h1>Ofertas de sourcing</h1>'+
    '<p class="meta">Compara proveedores por variante antes de crear compras. Las monedas distintas permanecen separadas y no se convierten automáticamente.</p>'+
    notice+filter+performanceHtml+comparisonHtml+createForm+
    '<section><h2>Relaciones proveedor-variante</h2><div class="queue">'+cards+'</div></section>',
    session
  );
}


async function supplierEvaluationsPage(url:URL,session:Session){
  const permissions=new Set(Array.isArray(session.user?.permissions)?session.user.permissions:[]);
  const canWrite=permissions.has("suppliers.write");

  const status=String(url.searchParams.get("status")||"").toUpperCase();
  const [evalResult,suppliersResult,offersResult]=await Promise.all([
    api("/v1/internal/sourcing/evaluations"+(status?"?status="+encodeURIComponent(status):""),{cookieHeader:session.cookieHeader}),
    api("/v1/internal/suppliers",{cookieHeader:session.cookieHeader}),
    api("/v1/internal/sourcing/offers?active=true",{cookieHeader:session.cookieHeader})
  ]);

  if(evalResult.response?.status===403||suppliersResult.response?.status===403){
    return shell('<div class="panel empty"><h2>Acceso insuficiente</h2><p>Falta permiso suppliers.read.</p></div>',session);
  }
  if(!evalResult.response?.ok||!suppliersResult.response?.ok||!offersResult.response?.ok){
    return shell('<div class="panel empty"><h2>Evaluaciones no disponibles</h2><p>No se pudo consultar proveedores, ofertas o evaluaciones.</p></div>',session);
  }

  const rows:any[]=Array.isArray(evalResult.body?.data)?evalResult.body.data:[];
  const suppliers:any[]=Array.isArray(suppliersResult.body?.data)?suppliersResult.body.data:[];
  const offers:any[]=Array.isArray(offersResult.body?.data)?offersResult.body.data:[];

  const n=url.searchParams.get("n")||"";
  const messages:any={
    created:"Evaluación registrada.",
    updated:"Evaluación actualizada.",
    error:"No se pudo completar la acción."
  };
  const notice=messages[n]?'<div class="notice">'+esc(messages[n])+'</div>':"";

  const supplierOptions=suppliers.map((s:any)=>
    '<option value="'+Number(s.id)+'">'+esc(s.name)+' · '+(s.active?"activo":"inactivo")+'</option>'
  ).join("");

  const offerOptions=offers.map((o:any)=>
    '<option value="'+Number(o.id)+'">'+esc(o.supplier?.name||"Proveedor")+' · '+esc(o.variant?.productName||"Producto")+' · '+esc(o.variant?.sku||"")+'</option>'
  ).join("");

  const criterionOptions=(selected:string)=>[
    ["NOT_REVIEWED","No evaluado"],
    ["ACCEPTABLE","Aceptable"],
    ["CONCERN","Con observaciones"],
    ["UNACCEPTABLE","No aceptable"]
  ].map(([value,label])=>'<option value="'+value+'" '+(selected===value?'selected':'')+'>'+label+'</option>').join("");

  const decisionOptions=(selected:string)=>[
    ["CONTINUE","Continuar evaluación"],
    ["SHORTLIST","Preseleccionar"],
    ["REQUEST_REVISION","Solicitar revisión/muestra"],
    ["HOLD","En espera"],
    ["DECLINE","Descartar"]
  ].map(([value,label])=>'<option value="'+value+'" '+(selected===value?'selected':'')+'>'+label+'</option>').join("");

  const statusOptions=(selected:string)=>[
    ["OPEN","Abierta"],
    ["FINAL","Final"],
    ["ARCHIVED","Archivada"]
  ].map(([value,label])=>'<option value="'+value+'" '+(selected===value?'selected':'')+'>'+label+'</option>').join("");

  const filter='<form method="get" action="/supplier-evaluations" class="toolbar"><label>Estado<select name="status"><option value="">Todos</option>'+
    ["OPEN","FINAL","ARCHIVED"].map(v=>'<option value="'+v+'" '+(status===v?'selected':'')+'>'+v+'</option>').join("")+
    '</select></label><button>Filtrar</button></form>';

  const createForm=canWrite&&suppliers.length
    ?'<section class="panel" style="margin-bottom:18px"><h3>Nueva evaluación</h3>'+
      '<p class="meta">Los criterios son observaciones humanas. No existe score compuesto ni selección automática de proveedor.</p>'+
      '<form method="post" action="/supplier-evaluations" class="actions">'+
        '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
        '<label>Tipo<select name="type"><option value="SUPPLIER">Proveedor</option><option value="SAMPLE">Muestra</option></select></label>'+
        '<label>Proveedor<select name="supplierId" required>'+supplierOptions+'</select></label>'+
        '<label>Oferta / variante<select name="supplierVariantId"><option value="">Sin vínculo</option>'+offerOptions+'</select></label>'+
        '<label>Referencia de muestra<input name="sampleReference" maxlength="240" placeholder="Requerida si es muestra sin oferta"></label>'+
        '<label>Decisión<select name="decision">'+decisionOptions("CONTINUE")+'</select></label>'+
        '<label>Calidad<select name="quality">'+criterionOptions("NOT_REVIEWED")+'</select></label>'+
        '<label>Consistencia<select name="consistency">'+criterionOptions("NOT_REVIEWED")+'</select></label>'+
        '<label>Comunicación<select name="communication">'+criterionOptions("NOT_REVIEWED")+'</select></label>'+
        '<label>Confianza lead time<select name="leadTimeConfidence">'+criterionOptions("NOT_REVIEWED")+'</select></label>'+
        '<label>Empaque<select name="packaging">'+criterionOptions("NOT_REVIEWED")+'</select></label>'+
        '<label>Razonamiento<textarea name="rationale" required minlength="8" maxlength="4000" placeholder="Qué se observó y por qué se toma esta decisión"></textarea></label>'+
        '<label>Evidencia / referencia<input name="evidenceReference" maxlength="1000" placeholder="Fotos, conversación, muestra, documento..."></label>'+
        '<button>Registrar evaluación</button>'+
      '</form></section>'
    :'';

  const cards=rows.length?rows.map((e:any)=>{
    const criteria=e.criteria||{};
    const offer=e.sourcingOffer;
    const context=offer
      ?esc(offer.productName||"Producto")+' · '+esc(offer.sku||"")
      :(e.sampleReference?'Muestra '+esc(e.sampleReference):'Proveedor general');

    const edit=canWrite&&e.status!=="ARCHIVED"
      ?'<details style="margin-top:12px"><summary>Actualizar evaluación</summary>'+
        '<form method="post" action="/supplier-evaluations/'+Number(e.id)+'/update" class="actions" style="margin-top:10px">'+
          '<input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+
          '<label>Estado<select name="status">'+statusOptions(String(e.status))+'</select></label>'+
          '<label>Decisión<select name="decision">'+decisionOptions(String(e.decision))+'</select></label>'+
          '<label>Calidad<select name="quality">'+criterionOptions(String(criteria.quality||"NOT_REVIEWED"))+'</select></label>'+
          '<label>Consistencia<select name="consistency">'+criterionOptions(String(criteria.consistency||"NOT_REVIEWED"))+'</select></label>'+
          '<label>Comunicación<select name="communication">'+criterionOptions(String(criteria.communication||"NOT_REVIEWED"))+'</select></label>'+
          '<label>Confianza lead time<select name="leadTimeConfidence">'+criterionOptions(String(criteria.leadTimeConfidence||"NOT_REVIEWED"))+'</select></label>'+
          '<label>Empaque<select name="packaging">'+criterionOptions(String(criteria.packaging||"NOT_REVIEWED"))+'</select></label>'+
          '<label>Referencia muestra<input name="sampleReference" maxlength="240" value="'+esc(e.sampleReference||"")+'"></label>'+
          '<label>Razonamiento<textarea name="rationale" required minlength="8" maxlength="4000">'+esc(e.rationale||"")+'</textarea></label>'+
          '<label>Evidencia<input name="evidenceReference" maxlength="1000" value="'+esc(e.evidenceReference||"")+'"></label>'+
          '<label>Nota de cambio<input name="note" maxlength="1000" placeholder="Qué cambió"></label>'+
          '<button>Guardar</button>'+
        '</form></details>'
      :'';

    return '<article class="item"><div class="item-head"><div><div class="eyebrow">'+esc(e.type)+' · '+esc(context)+'</div>'+
      '<h3>'+esc(e.supplier?.name||"Proveedor")+'</h3>'+
      '<div class="meta">Decisión '+esc(e.decision)+' · score compuesto: ninguno</div></div>'+
      '<span class="pill">'+esc(e.status)+'</span></div>'+
      '<div class="meta" style="margin-top:10px">Calidad '+esc(criteria.quality||"NOT_REVIEWED")+
      ' · Consistencia '+esc(criteria.consistency||"NOT_REVIEWED")+
      ' · Comunicación '+esc(criteria.communication||"NOT_REVIEWED")+
      ' · Lead time '+esc(criteria.leadTimeConfidence||"NOT_REVIEWED")+
      ' · Empaque '+esc(criteria.packaging||"NOT_REVIEWED")+'</div>'+
      '<div class="message">'+esc(e.rationale||"")+'</div>'+
      (e.evidenceReference?'<div class="meta">Evidencia: '+esc(e.evidenceReference)+'</div>':'')+
      edit+'</article>';
  }).join(""):'<div class="panel empty">Todavía no hay evaluaciones registradas.</div>';

  return shell(
    '<div class="eyebrow">W8 · Abastecimiento</div><h1>Evaluación de proveedores y muestras</h1>'+
    '<p class="meta">Revisión humana estructurada antes de comprar. No cambia preferencia, no crea PO y no toca inventario.</p>'+
    notice+filter+createForm+'<section class="queue">'+cards+'</section>',
    session
  );
}


async function catalogPage(url:URL,session:Session){
  const result=await api("/v1/internal/catalog",{cookieHeader:session.cookieHeader});
  if(result.response?.status===403)return shell('<div class="panel empty"><h2>Acceso insuficiente</h2><p>Falta permiso catalog.read.</p></div>',session);
  if(!result.response?.ok)return shell('<div class="panel empty"><h2>Catálogo no disponible</h2><p>No se pudo consultar el Commerce Core.</p></div>',session);

  const rows:any[]=Array.isArray(result.body?.data)?result.body.data:[];
  const n=url.searchParams.get("n")||"";
  const messages:any={created:"Producto creado.",updated:"Estado actualizado.",variant:"Variante agregada.",stock:"Stock actualizado.",image:"Imagen agregada.",photo:"No se pudo guardar la foto. Usa JPG, PNG o WebP de hasta 4 MB.",description:"Descripción pública guardada.",descriptionConflict:"La ficha cambió. Revisa el texto actual antes de volver a guardar.",error:"No se pudo completar la acción."};
  const notice=messages[n]?'<div class="notice">'+esc(messages[n])+'</div>':"";

  const catalogPermissions=Array.isArray(session.user?.permissions)?session.user.permissions:[];
  const cards=rows.length?rows.map((p:any)=>{
    const editPublicDescription=catalogPermissions.includes("catalog.write")&&(p.status!=="active"||catalogPermissions.includes("catalog.publish"));
    const variants=Array.isArray(p.variants)?p.variants:[];
    const images=Array.isArray(p.images)?p.images:[];
    const storedImage=images[0]?.url||"";
    const primaryImage=storedImage.startsWith("/api/v1/catalog-photos/")
      ? storedImage.replace("/api/v1/catalog-photos/","/catalog/photo/") : storedImage;
    const vars=variants.length?variants.map((v:any)=>`
      <div class="item" style="margin-top:10px">
        <div class="item-head"><div><b>${esc(v.sku)}</b><div class="meta">${esc(v.size||"Sin talla")} · ${esc(v.color||"Sin color")} · L ${Number(v.price||0).toFixed(2)} · Stock ${Number(v.available||0)}</div></div>
        <a class="ghost" href="/inventory-adjustments?variantId=${Number(v.id)}" style="display:inline-flex;align-items:center;text-decoration:none;border-radius:999px;padding:11px 14px;font-weight:900">Solicitar ajuste</a></div>
      </div>`).join(""):'<p class="meta">Sin variantes.</p>';

    return `<section class="panel" style="margin-bottom:14px">
      <div class="item-head">
        <div style="display:flex;gap:12px;align-items:center">
          ${primaryImage?'<img src="'+esc(primaryImage)+'" alt="'+esc(p.name)+'" style="width:88px;height:88px;object-fit:cover;border-radius:14px;border:1px solid #ded5c8">':""}
          <div><div class="eyebrow">${esc(p.category||"Sin categoría")}</div><h3>${esc(p.name)}</h3><p class="meta">${esc(p.brand||"Sin marca")} · ${p.status==="active"?"Publicado":"Borrador"} · ${images.length} imagen(es)</p><p class="meta">Modelo: ${esc(p.commercial_model||"Sin clasificar")} · Condición: ${esc(p.default_condition||"Sin clasificar")}</p></div>
        </div>
        <form method="post" action="/catalog/products/${Number(p.id)}/status">
          <input type="hidden" name="csrf" value="${esc(session.csrf)}">
          <input type="hidden" name="status" value="${p.status==="active"?"draft":"active"}">
          <button class="ghost">${p.status==="active"?"Pasar a borrador":"Publicar"}</button>
        </form>
      </div>
      ${vars}
      <details style="margin-top:12px"><summary>Descripción pública de ficha</summary>
        ${editPublicDescription?`<form method="post" action="/catalog/products/${Number(p.id)}/public-description" class="toolbar" style="margin-top:10px">
          <input type="hidden" name="csrf" value="${esc(session.csrf)}">
          <input type="hidden" name="expectedPublicDescriptionEncoded" value="${esc(encodeURIComponent(p.public_description||""))}">
          <label>Texto visible para clientes<textarea name="publicDescription" maxlength="1200" rows="4">${esc(p.public_description||"")}</textarea></label>
          <p class="meta">Describe sólo datos reales: condición, medidas o detalles que hayas comprobado. Vacío elimina la descripción pública; no cambia precio, fotos ni inventario.</p>
          <label><input type="checkbox" name="confirmed" value="yes" required> Confirmo la descripción para mostrarse públicamente si el producto está publicado.</label>
          <button>Guardar descripción pública</button>
        </form>`:`<p>${esc(p.public_description||"Sin descripción pública")}</p><p class="meta">Tu rol no permite editar esta ficha publicada.</p>`}
      </details>
      <details style="margin-top:12px"><summary>Clasificación comercial</summary>
        <form method="post" action="/catalog/products/${Number(p.id)}/classification" class="toolbar" style="margin-top:10px">
          <input type="hidden" name="csrf" value="${esc(session.csrf)}">
          <label>Modelo comercial<select name="commercialModel" required>
            <option value="third_party" ${p.commercial_model==="third_party"?"selected":""}>Third party</option>
            <option value="curated" ${p.commercial_model==="curated"?"selected":""}>Curated</option>
            <option value="private_label" ${p.commercial_model==="private_label"?"selected":""}>Private label</option>
            <option value="owned" ${p.commercial_model==="owned"?"selected":""}>Owned</option>
          </select></label>
          <label>Condición<select name="defaultCondition" required>
            <option value="new" ${p.default_condition==="new"?"selected":""}>Nuevo</option>
            <option value="second_hand" ${p.default_condition==="second_hand"?"selected":""}>Segunda mano</option>
            <option value="refurbished" ${p.default_condition==="refurbished"?"selected":""}>Reacondicionado</option>
          </select></label>
          <button>Guardar clasificación</button>
        </form>
      </details>
      <details style="margin-top:12px"><summary>Agregar imagen</summary>
        <form method="post" action="/catalog/products/${Number(p.id)}/images" enctype="multipart/form-data" class="toolbar" style="margin-top:10px">
          <input type="hidden" name="csrf" value="${esc(session.csrf)}">
          ${photoPicker}
          <label>URL HTTPS de imagen (opcional)<input name="url" type="url" maxlength="1000" placeholder="https://..."></label>
          <label>Texto alternativo<input name="altText" maxlength="240" value="${esc(p.name)}"></label>
          <button>Agregar imagen</button>
        </form>
      </details>
      <details style="margin-top:12px"><summary>Agregar variante</summary>
        <form method="post" action="/catalog/products/${Number(p.id)}/variants" class="actions" style="margin-top:10px">
          <input type="hidden" name="csrf" value="${esc(session.csrf)}">
          <label>SKU<input name="sku" required></label>
          <label>Precio HNL<input name="price" type="number" min="0" step="0.01" required></label>
          <label>Talla<input name="size"></label>
          <label>Color<input name="color"></label>
          <label>Costo HNL<input name="cost" type="number" min="0" step="0.01"></label>
          <label>Stock<input name="stock" type="number" min="0" step="1" value="0" required></label>
          <button>Agregar</button>
        </form>
      </details>
    </section>`;
  }).join(""):'<div class="panel empty"><h3>Aún no hay productos</h3></div>';

  return shell(`
    <div class="head"><div><div class="eyebrow">Catálogo</div><h2>Productos e inventario</h2><p>Crea en borrador y publica cuando esté listo.</p></div></div>
    ${notice}
    <section class="panel" style="margin-bottom:18px">
      <h3>Nuevo producto</h3>
      <form method="post" action="/catalog/products" enctype="multipart/form-data" class="actions">
        <input type="hidden" name="csrf" value="${esc(session.csrf)}">
        <label>Nombre<input name="name" required maxlength="180"></label>
        <label>Categoría<input name="category" maxlength="120"></label>
        <label>Marca<input name="brand" maxlength="120" value="MR עדולם"></label>
        <label>Descripción pública (opcional)<textarea name="publicDescription" maxlength="1200" rows="3"></textarea></label>
        <label><input type="checkbox" name="publicDescriptionConfirmed" value="yes"> Confirmo que el texto podrá mostrarse a clientes.</label>
        <label>Modelo comercial<select name="commercialModel" required><option value="" selected disabled>Seleccionar</option><option value="third_party">Third party</option><option value="curated">Curated</option><option value="private_label">Private label</option><option value="owned">Owned</option></select></label>
        <label>Condición<select name="defaultCondition" required><option value="" selected disabled>Seleccionar</option><option value="new">Nuevo</option><option value="second_hand">Segunda mano</option><option value="refurbished">Reacondicionado</option></select></label>
        <label>Estado<select name="status"><option value="draft">Borrador</option><option value="active">Publicar ahora</option></select></label>
        <label>SKU<input name="sku" required maxlength="100"></label>
        <label>Precio HNL<input name="price" type="number" min="0" step="0.01" required></label>
        <label>Talla<input name="size"></label>
        <label>Color<input name="color"></label>
        <label>Costo HNL<input name="cost" type="number" min="0" step="0.01"></label>
        <label>Stock inicial<input name="stock" type="number" min="0" step="1" value="0" required></label>
        ${photoPicker}
        <label>Imagen principal (URL HTTPS opcional)<input name="imageUrl" type="url" maxlength="1000" placeholder="https://..."></label>
        <button>Crear producto</button>
      </form>
    </section>
    ${cards}
    <script defer src="/catalog/photo-picker.js"></script>
  `,session);
}

function catalogResult(result:any,ok:string){
  return result.response?.ok?ok:"error";
}

function formJsonObject(fd:FormData,name:string){
  const raw=String(fd.get(name)||"").trim();
  if(!raw)return {ok:true as const,value:undefined};
  try{
    const value=JSON.parse(raw);
    if(value&&typeof value==="object"&&!Array.isArray(value)){
      return {ok:true as const,value};
    }
  }catch{}
  return {ok:false as const,value:null};
}

Bun.serve({
  port:Number(Bun.env.PORT||3000),
  async fetch(req){
    const url=new URL(req.url);
    const configured=Boolean(API_BASE);

    if(url.pathname==="/health"){
      return json({ok:true,service:"MR עדולם Control Center",configured,identity:"StaffUser"});
    }

    if(url.pathname==="/ready"){
      if(!configured)return json({ok:false,reason:"setup_required"},503);
      const result=await api("/health");
      return result.response?.ok
        ?json({ok:true,commerceCore:"connected"})
        :json({ok:false,commerceCore:"unavailable"},503);
    }

    if(!configured)return html(setupPage(),503);

    const setupSegment=String(Bun.env.CONTROL_CENTER_SETUP_PATH||"").split("/").filter(Boolean).join("");
    const setupPath=setupSegment?"/"+setupSegment:"";
    if(setupPath!=="/"&&url.pathname===setupPath&&req.method==="GET"){
      const existing=await readSession(req);
      return existing?redirect("/"):html(bootstrapPage());
    }

    if(setupPath!=="/"&&url.pathname===setupPath&&req.method==="POST"){
      const fd=await req.formData();
      const email=String(fd.get("email")||"").trim().slice(0,254);
      const displayName=String(fd.get("displayName")||"").trim().slice(0,120);
      const password=String(fd.get("password")||"").slice(0,256);
      const confirmPassword=String(fd.get("confirmPassword")||"").slice(0,256);
      const bootstrapToken=String(Bun.env.BOOTSTRAP_API_TOKEN||"");

      if(!bootstrapToken)return html(bootstrapPage("La configuración inicial no está habilitada."),503);
      if(!displayName)return html(bootstrapPage("Escribe tu nombre."),400);
      if(password!==confirmPassword)return html(bootstrapPage("Las contraseñas no coinciden."),400);
      if(password.length<12)return html(bootstrapPage("La contraseña debe tener al menos 12 caracteres."),400);

      let response:Response;
      let body:any={};
      try{
        response=await fetch(API_BASE+"/v1/security/bootstrap",{
          method:"POST",
          headers:{
            "accept":"application/json",
            "content-type":"application/json",
            "x-internal-key":bootstrapToken
          },
          body:JSON.stringify({email,displayName,password}),
          redirect:"manual"
        });
        body=await response.json().catch(()=>({}));
      }catch{
        return html(bootstrapPage("No se pudo conectar con el Commerce Core."),502);
      }

      if(response.status===201)return redirect("/login?created=1");
      if(response.status===409)return html(loginPage("El administrador inicial ya fue creado. Inicia sesión."),200);

      const messages:Record<string,string>={
        invalid_email:"El correo no es válido.",
        display_name_required:"Escribe tu nombre.",
        invalid_password_length:"La contraseña debe tener entre 12 y 256 caracteres.",
        bootstrap_failed:"No se pudo crear el administrador."
      };
      const key=String(body&&body.error||"");
      return html(bootstrapPage(messages[key]||"No se pudo completar la configuración inicial."),response.status||400);
    }

    if(url.pathname==="/vendor/accept"&&req.method==="GET"){
      const token=String(url.searchParams.get("token")||"").slice(0,256);
      if(!token)return html(vendorLoginPage("Invitación inválida."),400);
      const result=await api("/v1/vendor/invitation?token="+encodeURIComponent(token));
      if(!result.response?.ok)return html(vendorLoginPage("La invitación no existe, venció o ya fue utilizada."),result.response?.status||400);
      return html(vendorAcceptPage(token,result.body?.invitation||{}));
    }

    if(url.pathname==="/vendor/accept"&&req.method==="POST"){
      const fd=await req.formData();
      const token=String(fd.get("token")||"").slice(0,256);
      const email=String(fd.get("email")||"").trim().slice(0,254);
      const displayName=String(fd.get("displayName")||"").trim().slice(0,120);
      const password=String(fd.get("password")||"").slice(0,256);
      const confirm=String(fd.get("confirmPassword")||"").slice(0,256);
      if(password!==confirm){
        const inv=await api("/v1/vendor/invitation?token="+encodeURIComponent(token));
        return html(vendorAcceptPage(token,inv.body?.invitation||{},"Las contraseñas no coinciden."),400);
      }
      const result=await api("/v1/vendor/invitation/accept",{method:"POST",body:{token,email,displayName,password}});
      if(!result.response?.ok){
        const inv=await api("/v1/vendor/invitation?token="+encodeURIComponent(token));
        return html(vendorAcceptPage(token,inv.body?.invitation||{},"No se pudo crear el acceso."),result.response?.status||400);
      }
      return redirect("/vendor/login?created=1");
    }

    if(url.pathname==="/vendor/login"&&req.method==="GET"){
      const existing=await readVendorSession(req);
      if(existing)return redirect("/vendor/catalog");
      return html(vendorLoginPage(url.searchParams.get("created")==="1"?"Acceso creado. Ya puedes iniciar sesión.":""));
    }

    if(url.pathname==="/vendor/login"&&req.method==="POST"){
      const fd=await req.formData();
      const result=await api("/v1/vendor/auth/login",{
        method:"POST",
        body:{email:String(fd.get("email")||"").trim(),password:String(fd.get("password")||"")}
      });
      if(!result.response?.ok)return html(vendorLoginPage("Credenciales incorrectas o acceso no disponible."),401);
      const upstream=result.response.headers.get("set-cookie")||"";
      const csrf=String(result.body?.csrfToken||"");
      if(!upstream.startsWith(VENDOR_COOKIE+"=")||!csrf)return html(vendorLoginPage("No se pudo establecer la sesión."),502);
      return redirect("/vendor/catalog",[upstream,vendorCsrfCookie(csrf)]);
    }

    if(url.pathname==="/vendor/catalog"&&req.method==="GET"){
      const vendor=await readVendorSession(req);
      if(!vendor)return redirect("/vendor/login");
      return html(await vendorCatalogPage(url,vendor));
    }

    if(url.pathname==="/vendor/logout"&&req.method==="POST"){
      const vendor=await readVendorSession(req);
      if(!vendor)return redirect("/vendor/login");
      const fd=await req.formData();
      if(!requireVendorCsrf(fd,vendor))return html("Solicitud inválida",403);
      await api("/v1/vendor/auth/logout",{method:"POST",cookieHeader:vendor.cookieHeader,csrf:vendor.csrf,body:{}});
      return redirect("/vendor/login",[clearCookie(VENDOR_COOKIE),clearCookie(VENDOR_CSRF_COOKIE)]);
    }

    if(url.pathname==="/vendor/products"&&req.method==="POST"){
      const vendor=await readVendorSession(req);
      if(!vendor)return redirect("/vendor/login");
      const fd=await req.formData();
      if(!requireVendorCsrf(fd,vendor))return html("Solicitud inválida",403);
      const cost=String(fd.get("cost")||"").trim();
      const result=await api("/v1/vendor/catalog/products",{
        method:"POST",cookieHeader:vendor.cookieHeader,csrf:vendor.csrf,
        body:{
          name:String(fd.get("name")||"").trim(),
          category:String(fd.get("category")||"").trim()||null,
          brand:String(fd.get("brand")||"").trim()||null,
          sku:String(fd.get("sku")||"").trim(),
          price:Number(fd.get("price")||0),
          cost:cost?Number(cost):null,
          size:String(fd.get("size")||"").trim()||null,
          color:String(fd.get("color")||"").trim()||null,
          stock:Number(fd.get("stock")||0),
          imageUrl:String(fd.get("imageUrl")||"").trim()
        }
      });
      return redirect("/vendor/catalog?n="+(result.response?.ok?"created":"error"));
    }

    const vendorSubmit=url.pathname.match(/^\/vendor\/products\/(\d+)\/submit$/);
    if(vendorSubmit&&req.method==="POST"){
      const vendor=await readVendorSession(req);
      if(!vendor)return redirect("/vendor/login");
      const fd=await req.formData();
      if(!requireVendorCsrf(fd,vendor))return html("Solicitud inválida",403);
      const result=await api("/v1/vendor/catalog/products/"+Number(vendorSubmit[1])+"/submit",{
        method:"POST",cookieHeader:vendor.cookieHeader,csrf:vendor.csrf,body:{}
      });
      return redirect("/vendor/catalog?n="+(result.response?.ok?"submitted":"error"));
    }

    if(url.pathname==="/recover-password"||url.pathname==="/recover-password.js"){
      const origin = recoveryOrigin();
      if(!origin) return json({error:"not_found"},404);
      if(req.method==="GET"){
        if(url.pathname==="/recover-password") {
          // The API can be on an older version, disabled, or unavailable.
          // No form or positive marker until both sides are prepared.
          const readiness = await api("/v1/auth/recovery-ready",{signal:AbortSignal.timeout(3000)});
          if(readiness.response?.status!==200 || readiness.body?.recoveryReady!==true) {
            return html(recoveryUnavailablePage(css),503);
          }
          return html(recoveryPage(css),200,{"x-mr-staff-recovery-origin":origin});
        }
        return new Response(recoveryScript,{headers:securityHeaders({
          "content-type":"text/javascript; charset=utf-8","cache-control":"no-store"
        })});
      }
      if(url.pathname!=="/recover-password"||req.method!=="POST") return json({error:"method_not_allowed"},405);
      if(req.headers.get("origin")!==origin) return json({error:"origin_required"},403);
      const length = Number(req.headers.get("content-length"));
      if(!Number.isInteger(length)||length<1||length>8192||
        req.headers.get("content-type")?.split(";")[0]!=="application/json"){
        return json({error:"invalid_request"},400);
      }
      let body:any;
      try{body=await req.json();}catch{return json({error:"invalid_request"},400);}
      const result=await api("/v1/auth/recover-password",{method:"POST",body:{
        token:body?.token,password:body?.password
      }});
      if(result.response?.status===200 && result.body?.ok===true)return json({ok:true});
      const status=result.response?.status===400?400:result.response?.status===429?429:503;
      return json({error:"recovery_unavailable"},status);
    }

    if(url.pathname==="/login"&&req.method==="GET"){
      const existing=await readSession(req);
      if(existing)return redirect("/");
      const created=url.searchParams.get("created")==="1";
      return html(loginPage(created?"Administrador creado. Inicia sesión con tu correo y contraseña.":
        url.searchParams.get("recovered")==="1"?"Si acabas de cambiar tu contraseña, ya puedes iniciar sesión con la nueva.":""));
    }

    if(url.pathname==="/login"&&req.method==="POST"){
      const fd=await req.formData();
      const email=String(fd.get("email")||"").trim().slice(0,254);
      const password=String(fd.get("password")||"").slice(0,256);

      const result=await api("/v1/auth/login",{
        method:"POST",
        body:{email,password}
      });

      if(!result.response?.ok){
        const message=result.response?.status===429
          ?"Demasiados intentos. Intenta más tarde."
          :"Credenciales incorrectas o acceso no disponible.";
        return html(loginPage(message),result.response?.status===429?429:401);
      }

      const upstreamCookie=result.response.headers.get("set-cookie")||"";
      const csrf=String(result.body?.csrfToken||"");
      if(!upstreamCookie.startsWith(`${SESSION_COOKIE}=`)||!csrf){
        return html(loginPage("No se pudo establecer la sesión."),502);
      }

      return redirect("/",[
        upstreamCookie,
        csrfCookie(csrf)
      ]);
    }

    const session=await readSession(req);
    if(!session){
      return html(loginPage("Inicia sesión con tu usuario del equipo para continuar."),401,{
        "set-cookie":clearCookie(SESSION_COOKIE)
      });
    }


    if(url.pathname==="/assets/workspace.js"&&req.method==="GET"){
      return new Response(workspaceScript,{headers:securityHeaders({"content-type":"application/javascript; charset=utf-8","cache-control":"no-store"})});
    }

    if(url.pathname==="/credit"&&req.method==="GET"){
      return html(shell(`<div class="eyebrow">M15 · Crédito externo</div>
<h1>Comparador y simulador de financiamiento</h1>
<p class="meta">Simulación informativa en lempiras. Las tasas son supuestos; no son ofertas verificadas de CrediLee o Crédito Mendels.</p>
<div class="notice">Originación, aprobaciones, cobros y afectaciones del inventario permanecen deshabilitados.</div>
<form method="post" action="/credit/simulate" class="card" style="display:grid;gap:14px;max-width:760px">
<input type="hidden" name="csrf" value="${esc(session.csrf)}">
<label>Precio de compra (L)<input type="number" min="0.01" max="10000000" step="0.01" required name="purchase" value="15000"></label>
<label>Prima (L)<input type="number" min="0" max="10000000" step="0.01" required name="down" value="0"></label>
<label>Escenario A — tasa nominal anual (%)<input type="number" min="0" max="1000" step="0.01" name="rateA" value="18" required></label>
<label>Escenario B — tasa nominal anual (%)<input type="number" min="0" max="1000" step="0.01" name="rateB" value="30" required></label>
<label>Escenario C — tasa nominal anual (%)<input type="number" min="0" max="1000" step="0.01" name="rateC" value="42" required></label>
<label>Plazo (meses)<select name="months"><option>6</option><option>9</option><option selected>12</option><option>24</option><option>36</option></select></label>
<label>Cargo de apertura (L)<input type="number" min="0" step="0.01" name="setup" value="0"></label>
<label>Cargo mensual (L)<input type="number" min="0" step="0.01" name="monthly" value="0"></label>
<label>Seguro mensual (L)<input type="number" min="0" step="0.01" name="insurance" value="0"></label>
<button type="submit">Comparar 3 escenarios y ver amortización</button></form>
<p><small>Los resultados son indicativos; las ofertas deben estar respaldadas por condiciones contractuales vigentes.</small></p>`,session));
    }
    if(url.pathname==="/credit/simulate"&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const num=(key:string)=>Number(fd.get(key));
      const purchase=num("purchase"),down=num("down"),months=num("months");
      const rates=["rateA","rateB","rateC"].map(num);
      const setup=num("setup"),monthly=num("monthly"),insurance=num("insurance");
      if([purchase,down,months,setup,monthly,insurance,...rates].some(v=>!Number.isFinite(v)||v<0)
        ||purchase<=0||purchase>10000000||down>purchase
        || ![6,9,12,24,36].includes(months)
        ||rates.some(v=>v>1000)||[setup,monthly,insurance].some(v=>v>1000000))
        return html(shell('<h1>Parámetros inválidos</h1><a href="/credit">Regresar al simulador</a>',session),400);
      const cents=(n:number)=>Math.round(n*100);
      const offers=rates.map((rate,i)=>({providerCode:"SCENARIO_"+(i+1),providerName:"Escenario "+String.fromCharCode(65+i)+" (hipotético)",months,annualNominalBps:Math.round(rate*100),downPaymentMinor:cents(down),setupFeeMinor:cents(setup),recurringFeeMinor:cents(monthly),insurancePerMonthMinor:cents(insurance)}));
      const result=await api("/v1/internal/credit/simulate",{method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,body:{purchaseMinor:cents(purchase),offers}});
      if(result.response?.status===403)return html("Permiso insuficiente para simulaciones financieras",403);
      if(!result.response?.ok)return html(shell('<h1>El simulador no está disponible</h1><a href="/credit">Volver</a>',session),502);
      const fmt=(minor:number)=>"L "+(Number(minor||0)/100).toLocaleString("es-HN",{minimumFractionDigits:2,maximumFractionDigits:2});
      const compare=(Array.isArray(result.body.comparison)?result.body.comparison:[]);
      const summary=compare.map((item:any)=>`<tr><td>${esc(item.offer.providerName)}</td><td>${esc(item.offer.months)} meses</td><td>${esc(fmt(item.simulation.regularPaymentMinor))}</td><td>${esc(fmt(item.simulation.totalInterestMinor))}</td><td>${esc(fmt(item.simulation.totalFeesMinor))}</td><td><strong>${esc(fmt(item.simulation.totalOutlayMinor))}</strong></td></tr>`).join("");
      const schedules=compare.map((item:any)=>`<details><summary>${esc(item.offer.providerName)} — tabla de amortización</summary><div style="overflow-x:auto"><table><thead><tr><th>Cuota</th><th>Capital</th><th>Interés</th><th>Cargos</th><th>Pago</th><th>Saldo</th></tr></thead><tbody>${item.simulation.rows.map((row:any)=>`<tr><td>${row.installment}</td><td>${esc(fmt(row.principalMinor))}</td><td>${esc(fmt(row.interestMinor))}</td><td>${esc(fmt(row.feesMinor))}</td><td>${esc(fmt(row.paymentMinor))}</td><td>${esc(fmt(row.balanceMinor))}</td></tr>`).join("")}</tbody></table></div></details>`).join("");
      return html(shell(`<div class="eyebrow">M15 · Comparación financiera</div><h1>Resultados indicativos</h1>
<p class="meta">Compra: ${esc(fmt(cents(purchase)))} · Prima: ${esc(fmt(cents(down)))} · Plazo: ${months} meses</p>
<div class="notice">No son cotizaciones de CrediLee, Mendels ni de ninguna institución. No se ha solicitado ni aprobado crédito.</div>
<div style="overflow-x:auto"><table><thead><tr><th>Escenario</th><th>Plazo</th><th>Cuota estimada*</th><th>Intereses</th><th>Otros cargos</th><th>Total a pagar</th></tr></thead><tbody>${summary}</tbody></table></div>
<p><small>*Cuota regular aproximada; el cargo de apertura se suma a la primera cuota. El último período puede variar por redondeo.</small></p>
${schedules}<p><a href="/credit">Nueva simulación</a></p>`,session));
    }

    if(url.pathname==="/integration-matrix"&&req.method==="GET"){
      const phases=["Catálogo e inventario","Pedidos y pagos","Fiscal y conciliación","Logística y notificaciones","Crédito y fidelización","Inteligencia de moda"];
      const statusLabel:Record<string,string>={pending:"Pendiente",implemented:"Código identificado",verified:"Verificado",blocked:"Bloqueado"};
      const columns=["api","webhooks","authentication","inventorySync","fiscalCompliance","production"] as const;
      const titles=["API","Webhooks","Autenticación","Inventario","Fiscal","Producción"];
      const saved=await api("/v1/internal/integration-matrix",{cookieHeader:session.cookieHeader});
      if(!saved.response?.ok)return html(shell("<h1>Matriz de integración</h1><div class=\"notice\">No se pudo consultar el registro de evaluaciones.</div>",session),502);
      const stored=new Map((Array.isArray(saved.body?.data)?saved.body.data:[]).map((x:any)=>[String(x.component_id),x]));
      const rows=integrationBaseline.map(item=>{
        const record:any=stored.get(item.id);
        const current=record?.checks||item;
        const cells=columns.map((key,i)=>'<td data-label="'+titles[i]+'" style="padding:9px;border-bottom:1px solid #eee">'+esc(statusLabel[current[key]]||"Pendiente")+'</td>').join("");
        return '<tr><td style="padding:9px;border-bottom:1px solid #eee">'+esc(item.phase)+' · '+esc(phases[item.phase-1])+'</td><td style="padding:9px;border-bottom:1px solid #eee"><b>'+esc(item.component)+'</b><br><small>'+esc(item.ownership)+' / '+esc(item.priority)+'</small></td>'+cells+'</tr>';
      }).join("");
      const editor=integrationBaseline.map(item=>{const record:any=stored.get(item.id);const current=record?.checks||item;return `<form method="post" action="/integration-matrix/update" class="panel" style="margin-top:12px"><h3>${esc(item.component)}</h3><input type="hidden" name="csrf" value="${esc(session.csrf)}"><input type="hidden" name="componentId" value="${esc(item.id)}"><input type="hidden" name="revision" value="${record?.revision??0}"><div class="toolbar">${columns.map((key,i)=>`<label>${esc(titles[i])}<select name="${key}">${Object.entries(statusLabel).map(([value,label])=>`<option value="${value}" ${current[key]===value?"selected":""}>${esc(label)}</option>`).join("")}</select></label>`).join("")}</div><label>Evidencia HTTPS<input name="evidenceUrl" maxlength="1000" value="${esc(record?.evidence_url||"")}"></label><label>Justificación<textarea name="note" maxlength="2000">${esc(record?.note||"")}</textarea></label><button>Guardar evaluación</button></form>`}).join("");
      const table='<div class="panel" style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:12px"><thead><tr>'+["Fase","Componente",...titles].map(x=>'<th style="padding:9px;text-align:left;border-bottom:2px solid #ded5c8">'+esc(x)+'</th>').join("")+'</tr></thead><tbody>'+rows+'</tbody></table></div>';
      const intro='<div class="eyebrow">Gobierno tecnológico · línea base</div><h1>Matriz de integración</h1><p class="meta">Inventario de '+integrationBaseline.length+' componentes en seis fases. Los estados son una línea base documental, no pruebas de funcionamiento en producción. «Código identificado» tampoco equivale a integración verificada.</p><div class="notice">Las evaluaciones editadas se guardan en PostgreSQL con historial y control de versiones. Las integraciones fiscales y financieras requieren autorización y pruebas independientes antes de habilitarse.</div>';
      return html(shell(intro+table+"<h2>Editar evaluaciones</h2>"+editor,session));
    }

    if(url.pathname==="/integration-matrix/update"&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const keys=["api","webhooks","authentication","inventorySync","fiscalCompliance","production"];
      const checks=Object.fromEntries(keys.map(k=>[k,String(fd.get(k)||"")]));
      const result=await api("/v1/internal/integration-matrix",{method:"PATCH",cookieHeader:session.cookieHeader,csrf:session.csrf,body:{componentId:String(fd.get("componentId")||""),expectedRevision:Number(fd.get("revision")),checks,evidenceUrl:String(fd.get("evidenceUrl")||"").trim()||null,note:String(fd.get("note")||"").trim()||null}});
      if(!result.response?.ok)return html(shell("<h1>No se guardó la evaluación</h1><p>"+esc(result.body?.error||"Error de conexión o permisos")+"</p><a href=\"/integration-matrix\">Volver</a>",session),result.response?.status===409?409:400);
      return redirect("/integration-matrix");
    }

    if(url.pathname==="/logout"&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);

      await api("/v1/auth/logout",{
        method:"POST",
        cookieHeader:session.cookieHeader,
        csrf:session.csrf
      });

      return redirect("/login",[
        clearCookie(SESSION_COOKIE),
        clearCookie(CSRF_COOKIE)
      ]);
    }

    const shipQuoteRoute=url.pathname.match(/^\/inquiries\/(\d+)\/shipping-choices(?:\/(withdraw))?$/);
    if(shipQuoteRoute){
      if(Bun.env.ENABLE_INQUIRY_SHIPPING_CHOICES!=="true")return html("Cotización no disponible",404);
      const id=Number(shipQuoteRoute[1]);
      if(req.method==="GET"&&!shipQuoteRoute[2])return html(await shippingQuotePage(id,session));
      if(req.method==="POST"){
        const fd=await req.formData();if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
        const r=await api(`/v1/internal/inquiries/${id}/shipping-choices${shipQuoteRoute[2]?"/withdraw":""}`,{method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,idempotencyKey:String(fd.get("key")||""),body:shipQuoteRoute[2]?{expectedRevision:Number(fd.get("expectedRevision")),confirmed:fd.get("confirmed")==="yes"}:shippingQuoteForm(fd)});
        if(!r.response?.ok)return html(r.response?.status===409?"La cotización o el destino cambiaron. Regresa y revisa la versión vigente.":"No se pudo registrar la cotización. Comprueba todos los datos verificados.",r.response?.status||502);
        return redirect(`/inquiries/${id}/shipping-choices`);
      }
    }
    if(url.pathname==="/"&&req.method==="GET"){
      return html(await dashboard(url,session));
    }

    if(url.pathname==="/workspace"&&req.method==="GET"){
      const permissions=Array.isArray(session.user?.permissions)?session.user.permissions:[];
      return html(shell(renderWorkspaceFlowMap(permissions,url.searchParams.get("flow")||undefined),session));
    }

    if(url.pathname==="/work-queue"&&req.method==="GET"){
      const {permissions,snapshots}=await operationalContextForSession(session);
      return html(shell(renderPriorityQueue(permissions,snapshots,{
        priority:url.searchParams.get("priority")||undefined,
        domain:url.searchParams.get("domain")||undefined
      }),session));
    }


    if(url.pathname==="/orders/phone"&&req.method==="GET")return html(await phonePage(url,session));
    const phonePickupMatch=url.pathname.match(/^\/orders\/phone\/receipt\/(\d+)\/pickup-cash$/);
    if(phonePickupMatch&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session)||fd.get("confirmed")!=="yes")return html("Solicitud inválida",403);
      const id=Number(phonePickupMatch[1]),action=String(fd.get("action")||"");
      const amount=String(fd.get("amount")||"").trim().replace(",",".");
      const parts=amount.split(".");
      const amountMinor=/^\d{1,12}(\.\d{1,2})?$/.test(amount)?Number(parts[0])*100+Number((parts[1]||"").padEnd(2,"0")):null;
      const r=await api("/v1/internal/orders/phone/"+id+"/pickup-cash",{method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{action,confirmed:true,amountMinor,reference:String(fd.get("reference")||"").trim(),reason:String(fd.get("reason")||"").trim()}});
      if(r.response?.ok)return redirect("/orders/phone/receipt/"+id);
      const msg:Record<string,string>={amount_mismatch:"El importe no coincide con el pedido. No se registró efectivo.",payment_evidence_conflict:"Ya existe un registro con otros datos. Revisa el pedido.",action_not_available:"La acción no corresponde al estado actual."};
      return html(shell(phoneHeading+'<p>'+esc(msg[r.body?.error]||"No se confirmó la acción. Consulta el estado antes de volver a intentar.")+'</p><a href="/orders/phone/receipt/'+id+'">Consultar pedido</a>',session),r.response?.status||503);
    }
    const phoneStatusMatch=url.pathname.match(/^\/orders\/phone\/receipt\/(\d+)\/status$/);
    if(phoneStatusMatch&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session)||fd.get("confirmed")!=="yes")return html("Solicitud inválida",403);
      const id=Number(phoneStatusMatch[1]);
      const result=await api("/v1/internal/orders/phone/"+id,{method:"PATCH",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{status:String(fd.get("status")||""),reason:String(fd.get("reason")||"").trim(),confirmed:true}});
      if(result.response?.ok||result.body?.error==="reservation_expired")return redirect("/orders/phone/receipt/"+id);
      return html(shell(phoneHeading+'<section class="panel"><p>No se confirmó el resultado de esta acción. Consulta el estado actual del pedido antes de intentarlo otra vez.</p><a href="/orders/phone/receipt/'+id+'">Consultar pedido</a></section>',session),result.response?.ok?409:result.response?.status||503);
    }
    const phoneReceiptMatch=url.pathname.match(/^\/orders\/phone\/receipt\/(\d+)$/);
    if(phoneReceiptMatch&&req.method==="GET")return phoneReceipt(Number(phoneReceiptMatch[1]),session);
    if((url.pathname==="/orders/phone/review"||url.pathname==="/orders/phone/confirm")&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      return url.pathname.endsWith("/review")?reviewPhone(fd,session):confirmPhone(fd,session);
    }
    if(url.pathname==="/reports/cash-log/reviews"&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session)||fd.get("confirmed")!=="yes")return html("Solicitud inválida",403);
      const loc=Number(fd.get("locationId")),date=String(fd.get("date")||"");
      const parse=(v:FormDataEntryValue|null,signed=false)=>{
        const input=String(v||"").trim().replace(",",".");
        if(!(signed?/^-?\d{1,13}(\.\d{1,2})?$/:/^\d{1,13}(\.\d{1,2})?$/).test(input))return null;
        const [whole,fraction=""]=input.replace(/^-/,"").split(".");
        const minor=BigInt(whole)*100n+BigInt(fraction.padEnd(2,"0"));
        return String(input.startsWith("-")?-minor:minor);
      };
      const body={locationId:loc,date,openingMinor:parse(fd.get("opening")),countedMinor:parse(fd.get("counted")),otherMinor:parse(fd.get("other"),true),note:String(fd.get("note")||"").trim(),previousId:String(fd.get("previousId")||"")||null,reportDigest:String(fd.get("reportDigest")||""),confirmed:true};
      const result=await api("/v1/internal/reports/cash-log/reviews",{method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,idempotencyKey:String(fd.get("key")||""),body});
      const back="/reports/cash-log?locationId="+loc+"&date="+encodeURIComponent(date);
      if(result.response?.ok)return redirect(back);
      if(!result.response||result.response.status>=500){
        const fields=["key","locationId","date","reportDigest","previousId","opening","counted","other","note","confirmed"].map(k=>'<input type="hidden" name="'+k+'" value="'+esc(fd.get(k))+'">').join("");
        return html(shell('<h1>Resultado por comprobar</h1><p>No inicies otra constancia. Reintenta el mismo registro.</p><form method="post" action="/reports/cash-log/reviews"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+fields+'<button>Comprobar la misma constancia</button></form>',session),503);
      }
      const msg:Record<string,string>={report_changed:"Los movimientos o pendientes cambiaron. Consulta de nuevo antes de guardar.",newer_review:"Se registró otra revisión. Consulta la constancia reciente.",note_required:"Hace falta justificar la diferencia, incidencia u otra revisión.",idempotency_conflict:"Esa referencia ya se utilizó con otros datos.",invalid_review:"Verifica fecha e importes."};
      return html(shell('<h1>No se guardó la constancia</h1><p>'+esc(msg[result.body?.error]||"Consulta nuevamente la caja.")+'</p><p><a href="'+esc(back)+'">Volver a consulta de caja</a></p>',session),result.response.status);
    }
    if(url.pathname==="/reports/cash-log"&&req.method==="GET")return html(await cashLogPage(url,session));
    if(url.pathname==="/orders"&&req.method==="GET")return html(await ordersPage(url,session));
    if(url.pathname==="/customers"&&req.method==="GET")return html(await customersPage(url,session));
    if(url.pathname==="/suppliers"&&req.method==="GET")return html(await suppliersPage(url,session));
    if(url.pathname==="/manufacturers"&&req.method==="GET")return html(await manufacturersPage(url,session));
    if(url.pathname==="/product-specifications"&&req.method==="GET")return html(await productSpecificationsPage(url,session));
    if(url.pathname==="/production"&&req.method==="GET")return html(await productionRunsPage(url,session));
    if(url.pathname==="/landed-cost"&&req.method==="GET")return html(await landedCostPage(url,session));
    if(url.pathname==="/traceability"&&req.method==="GET")return html(await traceabilityPage(url,session));
    if(url.pathname==="/quality-control"&&req.method==="GET")return html(await qualityControlPage(url,session));
    if(url.pathname==="/vendor-review"&&req.method==="GET")return html(await vendorReviewPage(url,session));
    if(url.pathname==="/purchases"&&req.method==="GET")return html(await purchasesPage(url,session));
    if(url.pathname==="/cancellation-reviews"&&req.method==="GET")return cancellationReviewPage(url,session);
    const paidResolutionMatch=url.pathname.match(/^\/cancellation-reviews\/(\d+)\/(authorize-cash|record-cash)$/);
    if(paidResolutionMatch&&req.method==="POST"){
      const fd=await req.formData(),record=paidResolutionMatch[2]==="record-cash";
      if(!requireFormCsrf(fd,session)||fd.get("confirmed")!=="yes"||(record&&fd.get("disbursed")!=="yes"))return html("Solicitud inválida",403);
      const id=Number(paidResolutionMatch[1]),locationId=Number(fd.get("locationId"));
      const r=await api("/v1/internal/cancellation-reviews/"+id+"/"+paidResolutionMatch[2],{method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,body:{
        confirmed:true,amountMinor:Number(fd.get("amountMinor")),currency:"HNL",reference:String(fd.get("reference")||"").trim(),
        ...(record?{authorizationId:Number(fd.get("authorizationId")),disbursed:true,disbursedOn:String(fd.get("disbursedOn")||"")}:{})
      }});
      return redirect("/cancellation-reviews?locationId="+locationId+"&n="+(r.response?.ok&&(r.body?.authorization||r.body?.receipt)?"action":record?"cash-unknown":"error"));
    }
    const unpaidResolutionMatch=url.pathname.match(/^\/cancellation-reviews\/(\d+)\/resolve-unpaid$/);
    if(unpaidResolutionMatch&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session)||fd.get("confirmed")!=="yes")return html("Solicitud inválida",403);
      const id=Number(unpaidResolutionMatch[1]),locationId=Number(fd.get("locationId"));
      const amountMinor=Number(fd.get("amountMinor"));
      const r=await api("/v1/internal/cancellation-reviews/"+id+"/resolve-unpaid",{method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{confirmed:true,amountMinor,currency:"HNL",reference:String(fd.get("reference")||"").trim()}});
      return redirect("/cancellation-reviews?locationId="+locationId+"&n="+(r.response?.ok&&r.body?.resolution?"action":"error"));
    }
    const cancelReviewMatch=url.pathname.match(/^\/cancellation-reviews\/(\d+)\/acknowledge$/);
    if(cancelReviewMatch&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session)||fd.get("confirmed")!=="yes")return html("Solicitud inválida",403);
      const id=Number(cancelReviewMatch[1]),locationId=Number(fd.get("locationId"));
      const r=await api("/v1/internal/cancellation-reviews/"+id+"/acknowledge",{method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,body:{confirmed:true}});
      return redirect("/cancellation-reviews?locationId="+locationId+"&n="+(r.response?.ok?"action":"error"));
    }
    if(url.pathname==="/payments/web-pickup/holds"&&req.method==="GET")return pickupHoldsPage(url,session);
    if(url.pathname==="/payments/web-pickup"&&req.method==="GET")return webCashPage(url,session);
    const webCashMatch=url.pathname.match(/^\/payments\/web-pickup\/(\d+)$/);
    if(webCashMatch&&req.method==="GET")return webCashPage(url,session,Number(webCashMatch[1]));
    if(webCashMatch&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session)||fd.get("confirmed")!=="yes")return html("Solicitud inválida",403);
      const id=Number(webCashMatch[1]),raw=String(fd.get("amount")||"").trim().replace(",", "."),parts=raw.split(".");
      const amountMinor=/^\d{1,12}(\.\d{1,2})?$/.test(raw)?Number(parts[0])*100+Number((parts[1]||"").padEnd(2,"0")):null;
      const result=await api("/v1/internal/web-pickup-cash/"+id,{method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{confirmed:true,amountMinor,reference:String(fd.get("reference")||"").trim()}});
      if(result.response?.ok)return redirect("/payments/web-pickup/"+id);
      const msg:Record<string,string>={amount_mismatch:"El importe no coincide con el pedido. No se registró efectivo.",receipt_reference_conflict:"La referencia corresponde a otra constancia. Revisa el recibo.",payment_evidence_conflict:"Ya existe una constancia con datos distintos. Consulta el pedido.",action_not_available:"El pedido requiere revisión antes de registrar efectivo."};
      return html(shell('<h1>Registro de efectivo</h1><p>'+esc(msg[result.body?.error]||"No se confirmó el resultado. Consulta el pedido antes de reintentar.")+'</p><a href="/payments/web-pickup/'+id+'">Consultar pedido</a>',session),result.response?.status||503);
    }
    if(url.pathname==="/address-reviews"&&req.method==="GET")return addressReviewsPage(url,session);
    const addressReviewMatch=url.pathname.match(/^\/address-reviews\/(\d+)\/(review|reject)$/);
    if(addressReviewMatch&&req.method==="POST"){
      const fd=await req.formData();if(!requireFormCsrf(fd,session)||fd.get("confirmed")!=="yes")return html("Solicitud inválida",403);
      const id=Number(addressReviewMatch[1]),loc=Number(fd.get("locationId")),action=addressReviewMatch[2];
      const r=await api("/v1/internal/address-reviews/"+id+"/"+action,{method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,body:{confirmed:true,...(action==="reject"?{originalDestinationVerified:true}:{})}});
      return redirect("/address-reviews?locationId="+loc+"&n="+(r.response?.ok?"action":"error"));
    }
    if(url.pathname==="/fulfillment"&&req.method==="GET")return html(await fulfillmentPage(url,session));
    if(url.pathname==="/returns"&&req.method==="GET")return html(await returnsPage(url,session));
    const returnDetail=url.pathname.match(/^\/returns\/(\d+)$/);
    if(returnDetail&&req.method==="GET")return html(await returnDetailPage(url,session,Number(returnDetail[1])));
    if(url.pathname==="/inventory-adjustments"&&req.method==="GET")return html(await inventoryAdjustmentsPage(url,session));
    if(url.pathname==="/health-desk"&&req.method==="GET")return html(await healthDeskPage(url,session));
    if(url.pathname==="/economic-readiness"&&req.method==="GET")return html(await economicReadinessPage(session));
    if(url.pathname==="/product-intelligence"&&req.method==="GET")return html(await productIntelligencePage(url,session));
    if(url.pathname==="/assortment-decisions"&&req.method==="GET")return html(await assortmentDecisionsPage(url,session));
    if(url.pathname==="/sourcing"&&req.method==="GET")return html(await sourcingPage(url,session));
    if(url.pathname==="/supplier-evaluations"&&req.method==="GET")return html(await supplierEvaluationsPage(url,session));



    if(url.pathname==="/quality-control"&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const target=String(fd.get("target")||"");
      const match=target.match(/^(PRODUCT|VARIANT):(\d+)$/);
      if(!match)return redirect("/quality-control?n=error");
      const specRaw=String(fd.get("specificationVersionId")||"").trim();
      const result=await api("/v1/internal/quality-inspections",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          inspectionType:String(fd.get("inspectionType")||"").trim(),
          targetType:match[1],
          targetId:Number(match[2]),
          specificationVersionId:specRaw?Number(specRaw):null,
          sampleReference:String(fd.get("sampleReference")||"").trim()||null,
          inspectedQuantity:Number(fd.get("inspectedQuantity")||1),
          aqlReference:String(fd.get("aqlReference")||"").trim()||null,
          evidenceReference:String(fd.get("evidenceReference")||"").trim()||null,
          rationale:String(fd.get("rationale")||"").trim()||null
        }
      });
      const id=Number(result.body?.inspection?.id||0);
      return redirect("/quality-control?n="+catalogResult(result,"created")+(id?"&inspectionId="+id:""));
    }

    const qualityUpdate=url.pathname.match(/^\/quality-control\/(\d+)\/update$/);
    if(qualityUpdate&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const id=Number(qualityUpdate[1]);
      const result=await api("/v1/internal/quality-inspections/"+id,{
        method:"PATCH",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          sampleReference:String(fd.get("sampleReference")||"").trim()||null,
          inspectedQuantity:Number(fd.get("inspectedQuantity")||1),
          aqlReference:String(fd.get("aqlReference")||"").trim()||null,
          evidenceReference:String(fd.get("evidenceReference")||"").trim()||null,
          rationale:String(fd.get("rationale")||"").trim()||null,
          changeNote:String(fd.get("changeNote")||"").trim()||null
        }
      });
      return redirect("/quality-control?inspectionId="+id+"&n="+catalogResult(result,"updated"));
    }

    const qualityDefects=url.pathname.match(/^\/quality-control\/(\d+)\/defects$/);
    if(qualityDefects&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const inspectionId=Number(qualityDefects[1]);
      const result=await api("/v1/internal/quality-inspections/"+inspectionId+"/defects",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          severity:String(fd.get("severity")||"").trim(),
          defectCode:String(fd.get("defectCode")||"").trim(),
          description:String(fd.get("description")||"").trim(),
          quantity:Number(fd.get("quantity")||1),
          evidenceReference:String(fd.get("evidenceReference")||"").trim()||null
        }
      });
      return redirect("/quality-control?inspectionId="+inspectionId+"&n="+catalogResult(result,"defect_created"));
    }

    const qualityDefectUpdate=url.pathname.match(/^\/quality-defects\/(\d+)\/update$/);
    if(qualityDefectUpdate&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const inspectionId=Number(fd.get("inspectionId")||0);
      const result=await api("/v1/internal/quality-defects/"+Number(qualityDefectUpdate[1]),{
        method:"PATCH",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          severity:String(fd.get("severity")||"").trim(),
          defectCode:String(fd.get("defectCode")||"").trim(),
          description:String(fd.get("description")||"").trim(),
          quantity:Number(fd.get("quantity")||1),
          evidenceReference:String(fd.get("evidenceReference")||"").trim()||null,
          active:fd.get("active")==="on",
          changeNote:String(fd.get("changeNote")||"").trim()||null
        }
      });
      return redirect("/quality-control"+(inspectionId?"?inspectionId="+inspectionId+"&":"?")+"n="+catalogResult(result,"defect_updated"));
    }

    const qualityFinalize=url.pathname.match(/^\/quality-control\/(\d+)\/finalize$/);
    if(qualityFinalize&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const id=Number(qualityFinalize[1]);
      const result=await api("/v1/internal/quality-inspections/"+id+"/finalize",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          result:String(fd.get("result")||"").trim(),
          rationale:String(fd.get("rationale")||"").trim(),
          note:String(fd.get("note")||"").trim()||null
        }
      });
      return redirect("/quality-control?inspectionId="+id+"&n="+catalogResult(result,"finalized"));
    }

    if(url.pathname==="/landed-cost"&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const source=String(fd.get("source")||"");
      const match=source.match(/^(GOODS_RECEIPT|PRODUCTION_RUN):(\d+)$/);
      if(!match)return redirect("/landed-cost?n=error");
      const result=await api("/v1/internal/landed-cost/cases",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          caseCode:String(fd.get("caseCode")||"").trim(),
          sourceType:match[1],
          sourceId:Number(match[2]),
          currency:String(fd.get("currency")||"").trim().toUpperCase()||null,
          notes:String(fd.get("notes")||"").trim()||null
        }
      });
      const id=Number(result.body?.landedCostCase?.id||0);
      return redirect("/landed-cost?n="+catalogResult(result,"created")+(id?"&caseId="+id:""));
    }

    const landedCaseUpdate=url.pathname.match(/^\/landed-cost\/(\d+)\/update$/);
    if(landedCaseUpdate&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const id=Number(landedCaseUpdate[1]);
      const result=await api("/v1/internal/landed-cost/cases/"+id,{
        method:"PATCH",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          notes:String(fd.get("notes")||"").trim()||null,
          changeNote:String(fd.get("changeNote")||"").trim()||null
        }
      });
      return redirect("/landed-cost?caseId="+id+"&n="+catalogResult(result,"updated"));
    }

    const landedComponentCreate=url.pathname.match(/^\/landed-cost\/(\d+)\/components$/);
    if(landedComponentCreate&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const id=Number(landedComponentCreate[1]);
      const amount=String(fd.get("amount")||"").trim();
      const result=await api("/v1/internal/landed-cost/cases/"+id+"/components",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          componentType:String(fd.get("componentType")||"").trim(),
          amountMinor:Math.round(Number(amount||0)*100),
          description:String(fd.get("description")||"").trim()||null
        }
      });
      return redirect("/landed-cost?caseId="+id+"&n="+catalogResult(result,"component_created"));
    }

    const landedComponentUpdate=url.pathname.match(/^\/landed-cost-components\/(\d+)\/update$/);
    if(landedComponentUpdate&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const caseId=Number(fd.get("caseId")||0);
      const amount=String(fd.get("amount")||"").trim();
      const result=await api("/v1/internal/landed-cost/components/"+Number(landedComponentUpdate[1]),{
        method:"PATCH",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          componentType:String(fd.get("componentType")||"").trim(),
          amountMinor:Math.round(Number(amount||0)*100),
          description:String(fd.get("description")||"").trim()||null,
          active:fd.get("active")==="on",
          changeNote:String(fd.get("changeNote")||"").trim()||null
        }
      });
      return redirect("/landed-cost?caseId="+caseId+"&n="+catalogResult(result,"component_updated"));
    }

    const landedAllocationCreate=url.pathname.match(/^\/landed-cost\/(\d+)\/allocations$/);
    if(landedAllocationCreate&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const id=Number(landedAllocationCreate[1]);
      const amount=String(fd.get("amount")||"").trim();
      const result=await api("/v1/internal/landed-cost/cases/"+id+"/allocations",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          targetId:Number(fd.get("targetId")||0),
          allocatedCostMinor:Math.round(Number(amount||0)*100),
          notes:String(fd.get("notes")||"").trim()||null
        }
      });
      return redirect("/landed-cost?caseId="+id+"&n="+catalogResult(result,"allocation_created"));
    }

    const landedAllocationUpdate=url.pathname.match(/^\/landed-cost-allocations\/(\d+)\/update$/);
    if(landedAllocationUpdate&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const caseId=Number(fd.get("caseId")||0);
      const amount=String(fd.get("amount")||"").trim();
      const result=await api("/v1/internal/landed-cost/allocations/"+Number(landedAllocationUpdate[1]),{
        method:"PATCH",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          allocatedCostMinor:Math.round(Number(amount||0)*100),
          notes:String(fd.get("notes")||"").trim()||null,
          changeNote:String(fd.get("changeNote")||"").trim()||null
        }
      });
      return redirect("/landed-cost?caseId="+caseId+"&n="+catalogResult(result,"allocation_updated"));
    }

    const landedFinalize=url.pathname.match(/^\/landed-cost\/(\d+)\/finalize$/);
    if(landedFinalize&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const id=Number(landedFinalize[1]);
      const result=await api("/v1/internal/landed-cost/cases/"+id+"/finalize",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{note:String(fd.get("note")||"").trim()||null}
      });
      return redirect("/landed-cost?caseId="+id+"&n="+catalogResult(result,"finalized"));
    }

    if(url.pathname==="/production"&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const result=await api("/v1/internal/production-runs",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          runCode:String(fd.get("runCode")||"").trim(),
          productSpecificationVersionId:Number(fd.get("productSpecificationVersionId")||0),
          manufacturerLinkId:Number(fd.get("manufacturerLinkId")||0),
          externalReference:String(fd.get("externalReference")||"").trim()||null,
          plannedStartAt:String(fd.get("plannedStartAt")||"").trim()||null,
          plannedEndAt:String(fd.get("plannedEndAt")||"").trim()||null,
          notes:String(fd.get("notes")||"").trim()||null
        }
      });
      return redirect("/production?n="+catalogResult(result,"created"));
    }

    const productionUpdate=url.pathname.match(/^\/production\/(\d+)\/update$/);
    if(productionUpdate&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const result=await api("/v1/internal/production-runs/"+Number(productionUpdate[1]),{
        method:"PATCH",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          externalReference:String(fd.get("externalReference")||"").trim()||null,
          plannedStartAt:String(fd.get("plannedStartAt")||"").trim()||null,
          plannedEndAt:String(fd.get("plannedEndAt")||"").trim()||null,
          notes:String(fd.get("notes")||"").trim()||null,
          changeNote:String(fd.get("changeNote")||"").trim()||null
        }
      });
      return redirect("/production?n="+catalogResult(result,"updated"));
    }

    const productionLotCreate=url.pathname.match(/^\/production\/(\d+)\/lots$/);
    if(productionLotCreate&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const result=await api("/v1/internal/production-runs/"+Number(productionLotCreate[1])+"/lots",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          lotCode:String(fd.get("lotCode")||"").trim(),
          variantId:Number(fd.get("variantId")||0),
          plannedQuantity:Number(fd.get("plannedQuantity")||0),
          notes:String(fd.get("notes")||"").trim()||null
        }
      });
      return redirect("/production?n="+catalogResult(result,"lot_created"));
    }

    const productionRunAction=url.pathname.match(/^\/production\/(\d+)\/(release|start|complete|cancel)$/);
    if(productionRunAction&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const runId=Number(productionRunAction[1]);
      const action=productionRunAction[2];
      const result=await api("/v1/internal/production-runs/"+runId+"/"+action,{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{note:String(fd.get("note")||"").trim()||null}
      });
      const success:any={release:"released",start:"started",complete:"completed",cancel:"cancelled"};
      return redirect("/production?n="+catalogResult(result,success[action]||"updated"));
    }

    const productionLotUpdate=url.pathname.match(/^\/production-lots\/(\d+)\/update$/);
    if(productionLotUpdate&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const result=await api("/v1/internal/production-lots/"+Number(productionLotUpdate[1]),{
        method:"PATCH",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          plannedQuantity:Number(fd.get("plannedQuantity")||0),
          notes:String(fd.get("notes")||"").trim()||null,
          changeNote:String(fd.get("changeNote")||"").trim()||null
        }
      });
      return redirect("/production?n="+catalogResult(result,"lot_updated"));
    }

    const productionLotAction=url.pathname.match(/^\/production-lots\/(\d+)\/(start|complete|cancel)$/);
    if(productionLotAction&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const lotId=Number(productionLotAction[1]);
      const action=productionLotAction[2];
      const body:any={note:String(fd.get("note")||"").trim()||null};
      if(action==="complete")body.producedQuantity=Number(fd.get("producedQuantity")||0);
      const result=await api("/v1/internal/production-lots/"+lotId+"/"+action,{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,body
      });
      const success:any={start:"lot_started",complete:"lot_completed",cancel:"lot_cancelled"};
      return redirect("/production?n="+catalogResult(result,success[action]||"lot_updated"));
    }

    if(url.pathname==="/product-specifications"&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const target=String(fd.get("target")||"");
      const match=target.match(/^(PRODUCT|VARIANT):(\d+)$/);
      if(!match)return redirect("/product-specifications?n=error");
      const result=await api("/v1/internal/product-specifications",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          code:String(fd.get("code")||"").trim(),
          title:String(fd.get("title")||"").trim(),
          targetType:match[1],
          targetId:Number(match[2])
        }
      });
      const id=Number(result.body?.specification?.id||0);
      return redirect("/product-specifications?n="+catalogResult(result,"created")+(id?"&specId="+id:""));
    }

    const productSpecUpdate=url.pathname.match(/^\/product-specifications\/(\d+)\/update$/);
    if(productSpecUpdate&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const id=Number(productSpecUpdate[1]);
      const result=await api("/v1/internal/product-specifications/"+id,{
        method:"PATCH",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          title:String(fd.get("title")||"").trim(),
          active:fd.get("active")==="on",
          changeNote:String(fd.get("changeNote")||"").trim()||null
        }
      });
      return redirect("/product-specifications?specId="+id+"&n="+catalogResult(result,"updated"));
    }

    const productSpecVersions=url.pathname.match(/^\/product-specifications\/(\d+)\/versions$/);
    if(productSpecVersions&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const id=Number(productSpecVersions[1]);
      const sections:any={};
      for(const field of ["materials","measurements","construction","packaging","labeling","qualityRequirements"]){
        const parsed=formJsonObject(fd,field);
        if(!parsed.ok)return redirect("/product-specifications?specId="+id+"&n=error");
        if(parsed.value!==undefined)sections[field]=parsed.value;
      }
      const cloneRaw=String(fd.get("cloneVersionId")||"").trim();
      const result=await api("/v1/internal/product-specifications/"+id+"/versions",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          cloneVersionId:cloneRaw?Number(cloneRaw):null,
          changeSummary:String(fd.get("changeSummary")||"").trim(),
          sections,
          notes:String(fd.get("notes")||"").trim()||null
        }
      });
      return redirect("/product-specifications?specId="+id+"&n="+catalogResult(result,"version_created"));
    }

    const productSpecVersionUpdate=url.pathname.match(/^\/product-specification-versions\/(\d+)\/update$/);
    if(productSpecVersionUpdate&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const versionId=Number(productSpecVersionUpdate[1]);
      const sections:any={};
      for(const field of ["materials","measurements","construction","packaging","labeling","qualityRequirements"]){
        const parsed=formJsonObject(fd,field);
        if(!parsed.ok)return redirect("/product-specifications?n=error");
        if(parsed.value!==undefined)sections[field]=parsed.value;
      }
      const detail=await api("/v1/internal/product-specification-versions/"+versionId,{cookieHeader:session.cookieHeader});
      const specId=Number(detail.body?.version?.specificationId||0);
      const result=await api("/v1/internal/product-specification-versions/"+versionId,{
        method:"PATCH",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          changeSummary:String(fd.get("changeSummary")||"").trim(),
          sections,
          notes:String(fd.get("notes")||"").trim()||null,
          changeNote:String(fd.get("changeNote")||"").trim()||null
        }
      });
      return redirect("/product-specifications"+(specId?"?specId="+specId+"&":"?")+"n="+catalogResult(result,"version_updated"));
    }

    const productSpecApprove=url.pathname.match(/^\/product-specification-versions\/(\d+)\/approve$/);
    if(productSpecApprove&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const versionId=Number(productSpecApprove[1]);
      const detail=await api("/v1/internal/product-specification-versions/"+versionId,{cookieHeader:session.cookieHeader});
      const specId=Number(detail.body?.version?.specificationId||0);
      const result=await api("/v1/internal/product-specification-versions/"+versionId+"/approve",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{note:String(fd.get("note")||"").trim()||null}
      });
      return redirect("/product-specifications"+(specId?"?specId="+specId+"&":"?")+"n="+catalogResult(result,"approved"));
    }

    const productSpecWithdraw=url.pathname.match(/^\/product-specification-versions\/(\d+)\/withdraw$/);
    if(productSpecWithdraw&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const versionId=Number(productSpecWithdraw[1]);
      const detail=await api("/v1/internal/product-specification-versions/"+versionId,{cookieHeader:session.cookieHeader});
      const specId=Number(detail.body?.version?.specificationId||0);
      const result=await api("/v1/internal/product-specification-versions/"+versionId+"/withdraw",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{note:String(fd.get("note")||"").trim()}
      });
      return redirect("/product-specifications"+(specId?"?specId="+specId+"&":"?")+"n="+catalogResult(result,"withdrawn"));
    }

    if(url.pathname==="/supplier-evaluations"&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const result=await api("/v1/internal/sourcing/evaluations",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          type:String(fd.get("type")||""),
          supplierId:Number(fd.get("supplierId")||0),
          supplierVariantId:String(fd.get("supplierVariantId")||"").trim()||null,
          sampleReference:String(fd.get("sampleReference")||"").trim()||null,
          decision:String(fd.get("decision")||""),
          criteria:{
            quality:String(fd.get("quality")||""),
            consistency:String(fd.get("consistency")||""),
            communication:String(fd.get("communication")||""),
            leadTimeConfidence:String(fd.get("leadTimeConfidence")||""),
            packaging:String(fd.get("packaging")||"")
          },
          rationale:String(fd.get("rationale")||"").trim(),
          evidenceReference:String(fd.get("evidenceReference")||"").trim()||null
        }
      });
      return redirect("/supplier-evaluations?n="+catalogResult(result,"created"));
    }

    const supplierEvaluationUpdate=url.pathname.match(/^\/supplier-evaluations\/(\d+)\/update$/);
    if(supplierEvaluationUpdate&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const result=await api("/v1/internal/sourcing/evaluations/"+Number(supplierEvaluationUpdate[1]),{
        method:"PATCH",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          status:String(fd.get("status")||""),
          decision:String(fd.get("decision")||""),
          criteria:{
            quality:String(fd.get("quality")||""),
            consistency:String(fd.get("consistency")||""),
            communication:String(fd.get("communication")||""),
            leadTimeConfidence:String(fd.get("leadTimeConfidence")||""),
            packaging:String(fd.get("packaging")||"")
          },
          sampleReference:String(fd.get("sampleReference")||"").trim()||null,
          rationale:String(fd.get("rationale")||"").trim(),
          evidenceReference:String(fd.get("evidenceReference")||"").trim()||null,
          note:String(fd.get("note")||"").trim()||null
        }
      });
      return redirect("/supplier-evaluations?n="+catalogResult(result,"updated"));
    }

    if(url.pathname==="/sourcing/offers"&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const quoted=String(fd.get("quotedCost")||"").trim();
      const result=await api("/v1/internal/sourcing/offers",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          supplierId:Number(fd.get("supplierId")||0),
          variantId:Number(fd.get("variantId")||0),
          supplierSku:String(fd.get("supplierSku")||"").trim()||null,
          quotedCostMinor:quoted?Math.round(Number(quoted)*100):null,
          currency:String(fd.get("currency")||"").trim().toUpperCase(),
          moq:String(fd.get("moq")||"").trim()||null,
          leadTimeDays:String(fd.get("leadTimeDays")||"").trim()||null,
          originCountryCode:String(fd.get("originCountryCode")||"").trim().toUpperCase()||null,
          preferred:fd.get("preferred")==="on",
          note:String(fd.get("note")||"").trim()||null
        }
      });
      const returnVariantId=Number(fd.get("returnVariantId")||fd.get("variantId")||0);
      return redirect("/sourcing"+(returnVariantId?"?variantId="+returnVariantId+"&":"?")+"n="+catalogResult(result,"created"));
    }

    const sourcingUpdate=url.pathname.match(/^\/sourcing\/offers\/(\d+)\/update$/);
    if(sourcingUpdate&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const quoted=String(fd.get("quotedCost")||"").trim();
      const result=await api("/v1/internal/sourcing/offers/"+Number(sourcingUpdate[1]),{
        method:"PATCH",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          supplierSku:String(fd.get("supplierSku")||"").trim()||null,
          quotedCostMinor:quoted?Math.round(Number(quoted)*100):null,
          currency:String(fd.get("currency")||"").trim().toUpperCase(),
          moq:String(fd.get("moq")||"").trim()||null,
          leadTimeDays:String(fd.get("leadTimeDays")||"").trim()||null,
          originCountryCode:String(fd.get("originCountryCode")||"").trim().toUpperCase()||null,
          preferred:fd.get("preferred")==="on",
          active:fd.get("active")==="on",
          note:String(fd.get("note")||"").trim()||null
        }
      });
      const returnVariantId=Number(fd.get("returnVariantId")||0);
      return redirect("/sourcing"+(returnVariantId?"?variantId="+returnVariantId+"&":"?")+"n="+catalogResult(result,"updated"));
    }

    if(url.pathname==="/assortment-decisions"&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const result=await api("/v1/internal/assortment-decisions",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          targetType:String(fd.get("targetType")||""),
          productId:String(fd.get("productId")||"").trim()||null,
          category:String(fd.get("category")||"").trim()||null,
          direction:String(fd.get("direction")||"WATCH"),
          priority:Number(fd.get("priority")||1),
          rationale:String(fd.get("rationale")||"").trim(),
          evidenceReference:String(fd.get("evidenceReference")||"").trim()||null
        }
      });
      return redirect("/assortment-decisions?n="+catalogResult(result,"created"));
    }

    const assortmentUpdate=url.pathname.match(/^\/assortment-decisions\/(\d+)\/update$/);
    if(assortmentUpdate&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const result=await api("/v1/internal/assortment-decisions/"+Number(assortmentUpdate[1]),{
        method:"PATCH",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          direction:String(fd.get("direction")||""),
          status:String(fd.get("status")||""),
          priority:Number(fd.get("priority")||0),
          rationale:String(fd.get("rationale")||"").trim(),
          evidenceReference:String(fd.get("evidenceReference")||"").trim()||null,
          note:String(fd.get("note")||"").trim()||null
        }
      });
      return redirect("/assortment-decisions?n="+catalogResult(result,"updated"));
    }

    if(url.pathname==="/health-desk/refresh"&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const result=await api("/v1/internal/health-desk/refresh",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,body:{}
      });
      return redirect("/health-desk?n="+catalogResult(result,"refreshed"));
    }

    const healthAction=url.pathname.match(/^\/health-desk\/incidents\/(\d+)\/(acknowledge|investigate|resolve)$/);
    if(healthAction&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const id=Number(healthAction[1]);
      const action=healthAction[2];
      const result=await api("/v1/internal/health-desk/incidents/"+id+"/"+action,{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{note:String(fd.get("note")||"").trim()||null}
      });
      const ok=action==="acknowledge"?"acknowledged":action==="investigate"?"investigating":"resolved";
      return redirect("/health-desk?n="+catalogResult(result,ok));
    }

    if(url.pathname==="/inventory-adjustments/count"&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const locationId=Number(fd.get("locationId")||0),variantId=Number(fd.get("variantId")||0);
      const numberField=(name:string)=>/^\d+$/.test(String(fd.get(name)||""))?Number(fd.get(name)):null;
      const result=await api("/v1/internal/inventory-adjustments/count",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,idempotencyKey:String(fd.get("key")||""),
        body:{locationId,variantId,expectedQuantity:numberField("expectedQuantity"),countedQuantity:numberField("countedQuantity"),
          note:String(fd.get("note")||""),confirmed:fd.get("confirmed")==="yes"}
      });
      if(!result.response || result.response.status>=500){
        const fields=["locationId","variantId","expectedQuantity","countedQuantity","note","key","confirmed"].map(k=>'<input type="hidden" name="'+k+'" value="'+esc(fd.get(k))+'">').join("");
        return html(shell('<section class="panel"><h2>Resultado sin confirmar</h2><p>No vuelvas a contar ni crees otra solicitud hasta confirmar este envío.</p><form method="post" action="/inventory-adjustments/count"><input type="hidden" name="csrf" value="'+esc(session.csrf)+'">'+fields+'<button>Reintentar la misma solicitud</button></form></section>',session),503);
      }
      const error=String(result.body?.error||"");
      const n=result.response.ok?"created":["count_stale","count_matches","reserved_exceeds_quantity"].includes(error)?error:"error";
      return redirect("/inventory-adjustments?locationId="+locationId+"&variantId="+variantId+"&n="+n);
    }

    if(url.pathname==="/inventory-adjustments"&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const locationId=Number(fd.get("locationId")||0);
      const result=await api("/v1/internal/inventory-adjustments",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          locationId,
          reasonCode:String(fd.get("reasonCode")||""),
          reasonText:String(fd.get("reasonText")||"").trim()||null,
          lines:[{
            variantId:Number(fd.get("variantId")||0),
            quantityDelta:Number(fd.get("quantityDelta")||0)
          }]
        }
      });
      return redirect("/inventory-adjustments?locationId="+locationId+"&n="+catalogResult(result,"created"));
    }

    const adjustmentAction=url.pathname.match(/^\/inventory-adjustments\/(\d+)\/(submit|approve|post)$/);
    if(adjustmentAction&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const id=Number(adjustmentAction[1]);
      const action=adjustmentAction[2];
      const locationId=Number(fd.get("locationId")||0);
      const result=await api("/v1/internal/inventory-adjustments/"+id+"/"+action,{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        idempotencyKey:action==="post"?"cc-m12-post-"+id:undefined,
        body:{}
      });
      return redirect("/inventory-adjustments?locationId="+locationId+"&n="+(result.body?.error==="count_stale"?"count_stale":result.body?.error==="reserved_exceeds_quantity"?"reserved_exceeds_quantity":catalogResult(result,action==="submit"?"submitted":action==="approve"?"approved":"posted")));
    }

    const adjustmentReject=url.pathname.match(/^\/inventory-adjustments\/(\d+)\/reject$/);
    if(adjustmentReject&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const id=Number(adjustmentReject[1]);
      const locationId=Number(fd.get("locationId")||0);
      const result=await api("/v1/internal/inventory-adjustments/"+id+"/reject",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{reason:String(fd.get("reason")||"").trim()}
      });
      return redirect("/inventory-adjustments?locationId="+locationId+"&n="+catalogResult(result,"rejected"));
    }

    const adjustmentEvidence=url.pathname.match(/^\/inventory-adjustments\/(\d+)\/evidence$/);
    if(adjustmentEvidence&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const id=Number(adjustmentEvidence[1]);
      const locationId=Number(fd.get("locationId")||0);
      const result=await api("/v1/internal/inventory-adjustments/"+id+"/evidence",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          evidenceType:String(fd.get("evidenceType")||"OTHER"),
          objectReference:String(fd.get("objectReference")||"").trim(),
          description:String(fd.get("description")||"").trim()||null
        }
      });
      return redirect("/inventory-adjustments?locationId="+locationId+"&n="+catalogResult(result,"evidence"));
    }

    if(url.pathname==="/catalog/photo-picker.js"&&req.method==="GET"){
      return new Response(photoScript,{headers:securityHeaders({
        "content-type":"text/javascript; charset=utf-8","cache-control":"no-store"
      })});
    }

    const catalogPhoto=url.pathname.match(/^\/catalog\/photo\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/);
    if(catalogPhoto&&req.method==="GET"){
      try{
        const response=await fetch(API_BASE+"/v1/internal/catalog/photos/"+catalogPhoto[1],{
          headers:{cookie:session.cookieHeader},redirect:"manual",signal:AbortSignal.timeout(5000)
        });
        const mime=response.headers.get("content-type")||"";
        if(!response.ok||!["image/jpeg","image/png","image/webp"].includes(mime)){
          return new Response(null,{status:response.status===403?403:404});
        }
        return new Response(response.body,{headers:securityHeaders({
          "content-type":mime,"cache-control":"no-store"
        })});
      }catch{return new Response(null,{status:502});}
    }

    if(url.pathname==="/catalog"&&req.method==="GET"){
      return html(await catalogPage(url,session),200,{
        "content-security-policy":securityHeaders()["content-security-policy"].replace("img-src 'self' data: https:","img-src 'self' data: blob: https:")
      });
    }

    if(url.pathname==="/catalog/products"&&req.method==="POST"){
      const fd=await catalogPhotoForm(req);
      if(!fd)return redirect("/catalog?n=photo");
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const photo=await photoBase64(fd);
      if(photo===false)return redirect("/catalog?n=photo");
      const cost=String(fd.get("cost")||"").trim();
      const result=await api("/v1/internal/catalog/products",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          photo,
          name:String(fd.get("name")||"").trim(),
          category:String(fd.get("category")||"").trim(),
          brand:String(fd.get("brand")||"").trim(),
          publicDescription:String(fd.get("publicDescription")||""),
          publicDescriptionConfirmed:fd.get("publicDescriptionConfirmed")==="yes",
          commercialModel:String(fd.get("commercialModel")||"").trim(),
          defaultCondition:String(fd.get("defaultCondition")||"").trim(),
          imageUrl:String(fd.get("imageUrl")||"").trim()||null,
          status:String(fd.get("status")||"draft"),
          variants:[{
            sku:String(fd.get("sku")||"").trim(),
            price:Number(fd.get("price")||0),
            cost:cost?Number(cost):null,
            size:String(fd.get("size")||"").trim(),
            color:String(fd.get("color")||"").trim(),
            currency:"HNL",
            stock:Number(fd.get("stock")||0)
          }]
        }
      });
      return redirect("/catalog?n="+(result.body?.error==="invalid_photo"?"photo":catalogResult(result,"created")));
    }

    const publicDescriptionMatch=url.pathname.match(/^\/catalog\/products\/(\d+)\/public-description$/);
    if(publicDescriptionMatch&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session)||fd.get("confirmed")!=="yes")return html("Solicitud inválida",403);
      let prior:string|null;
      try{if(!fd.has("expectedPublicDescriptionEncoded"))return html("Solicitud inválida",403);prior=decodeURIComponent(String(fd.get("expectedPublicDescriptionEncoded")||""))||null}catch{return html("Solicitud inválida",403)}
      const result=await api("/v1/internal/catalog/products/"+Number(publicDescriptionMatch[1])+"/public-description",{
        method:"PATCH",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{confirmed:true,publicDescription:String(fd.get("publicDescription")||""),expectedPublicDescription:prior}
      });
      return redirect("/catalog?n="+(result.body?.error==="public_description_conflict"?"descriptionConflict":result.response?.ok&&result.body?.product?"description":"error"));
    }

    const cps=url.pathname.match(/^\/catalog\/products\/(\d+)\/status$/);
    if(cps&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const result=await api("/v1/internal/catalog/products/"+Number(cps[1]),{
        method:"PATCH",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{status:String(fd.get("status")||"draft")}
      });
      return redirect("/catalog?n="+catalogResult(result,"updated"));
    }

    const cpc=url.pathname.match(/^\/catalog\/products\/(\d+)\/classification$/);
    if(cpc&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const result=await api("/v1/internal/catalog/products/"+Number(cpc[1]),{
        method:"PATCH",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          commercialModel:String(fd.get("commercialModel")||"").trim(),
          defaultCondition:String(fd.get("defaultCondition")||"").trim()
        }
      });
      return redirect("/catalog?n="+catalogResult(result,"updated"));
    }

    const cpi=url.pathname.match(/^\/catalog\/products\/(\d+)\/images$/);
    if(cpi&&req.method==="POST"){
      const fd=await catalogPhotoForm(req);
      if(!fd)return redirect("/catalog?n=photo");
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const photo=await photoBase64(fd);
      if(photo===false)return redirect("/catalog?n=photo");
      const result=await api("/v1/internal/catalog/products/"+Number(cpi[1])+"/images",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          photo,
          url:String(fd.get("url")||"").trim(),
          altText:String(fd.get("altText")||"").trim()||null
        }
      });
      return redirect("/catalog?n="+(result.body?.error==="invalid_photo"?"photo":catalogResult(result,"image")));
    }

    const cpv=url.pathname.match(/^\/catalog\/products\/(\d+)\/variants$/);
    if(cpv&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const cost=String(fd.get("cost")||"").trim();
      const result=await api("/v1/internal/catalog/products/"+Number(cpv[1])+"/variants",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          sku:String(fd.get("sku")||"").trim(),
          price:Number(fd.get("price")||0),
          cost:cost?Number(cost):null,
          size:String(fd.get("size")||"").trim(),
          color:String(fd.get("color")||"").trim(),
          currency:"HNL",
          stock:Number(fd.get("stock")||0)
        }
      });
      return redirect("/catalog?n="+catalogResult(result,"variant"));
    }

    const csv=url.pathname.match(/^\/catalog\/variants\/(\d+)\/stock$/);
    if(csv&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const result=await api("/v1/internal/catalog/variants/"+Number(csv[1])+"/stock",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{quantity:Number(fd.get("quantity")||0)}
      });
      return redirect("/catalog?n="+catalogResult(result,"stock"));
    }

    const orderStatus=url.pathname.match(/^\/orders\/(\d+)\/status$/);
    if(orderStatus&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const result=await api("/v1/internal/orders/"+Number(orderStatus[1])+"/status",{
        method:"PATCH",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{status:String(fd.get("status")||""),reason:String(fd.get("reason")||"").trim()||null}
      });
      return redirect("/orders?n="+(result.body?.error==="cancellation_review_active"?"cancellation_review_active":result.body?.error==="cancellation_requires_payment_review"?"cancellation_review":result.body?.error==="fulfillment_transition_required"?"fulfillment_required":result.body?.error==="order_payment_required"?"order_payment_required":catalogResult(result,"action")));
    }

    if(url.pathname==="/customers"&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const result=await api("/v1/internal/customers",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{displayName:String(fd.get("displayName")||"").trim(),customerType:String(fd.get("customerType")||"PERSON")}
      });
      return redirect("/customers?n="+catalogResult(result,"created"));
    }

    if(url.pathname==="/manufacturers"&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const result=await api("/v1/internal/manufacturers",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          name:String(fd.get("name")||"").trim(),
          legalName:String(fd.get("legalName")||"").trim()||null,
          countryCode:String(fd.get("countryCode")||"").trim().toUpperCase()||null,
          city:String(fd.get("city")||"").trim()||null,
          contactName:String(fd.get("contactName")||"").trim()||null,
          email:String(fd.get("email")||"").trim()||null,
          phone:String(fd.get("phone")||"").trim()||null,
          website:String(fd.get("website")||"").trim()||null,
          notes:String(fd.get("notes")||"").trim()||null
        }
      });
      return redirect("/manufacturers?n="+catalogResult(result,"created"));
    }

    const manufacturerUpdate=url.pathname.match(/^\/manufacturers\/(\d+)\/update$/);
    if(manufacturerUpdate&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const result=await api("/v1/internal/manufacturers/"+Number(manufacturerUpdate[1]),{
        method:"PATCH",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          name:String(fd.get("name")||"").trim(),
          legalName:String(fd.get("legalName")||"").trim()||null,
          countryCode:String(fd.get("countryCode")||"").trim().toUpperCase()||null,
          city:String(fd.get("city")||"").trim()||null,
          contactName:String(fd.get("contactName")||"").trim()||null,
          email:String(fd.get("email")||"").trim()||null,
          phone:String(fd.get("phone")||"").trim()||null,
          website:String(fd.get("website")||"").trim()||null,
          notes:String(fd.get("notes")||"").trim()||null,
          active:fd.get("active")==="on",
          changeNote:String(fd.get("changeNote")||"").trim()||null
        }
      });
      return redirect("/manufacturers?n="+catalogResult(result,"updated"));
    }

    if(url.pathname==="/manufacturer-links"&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const target=String(fd.get("target")||"");
      const match=target.match(/^(PRODUCT|VARIANT):(\d+)$/);
      if(!match)return redirect("/manufacturers?n=error");
      const result=await api("/v1/internal/manufacturer-links",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          manufacturerId:Number(fd.get("manufacturerId")||0),
          targetType:match[1],
          targetId:Number(match[2]),
          manufacturerReference:String(fd.get("manufacturerReference")||"").trim()||null,
          notes:String(fd.get("notes")||"").trim()||null
        }
      });
      return redirect("/manufacturers?n="+catalogResult(result,"linked"));
    }

    const manufacturerLinkUpdate=url.pathname.match(/^\/manufacturer-links\/(\d+)\/update$/);
    if(manufacturerLinkUpdate&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const result=await api("/v1/internal/manufacturer-links/"+Number(manufacturerLinkUpdate[1]),{
        method:"PATCH",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          manufacturerReference:String(fd.get("manufacturerReference")||"").trim()||null,
          notes:String(fd.get("notes")||"").trim()||null,
          active:fd.get("active")==="on",
          changeNote:String(fd.get("changeNote")||"").trim()||null
        }
      });
      return redirect("/manufacturers?n="+catalogResult(result,"link_updated"));
    }

    if(url.pathname==="/suppliers"&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const result=await api("/v1/internal/suppliers",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          name:String(fd.get("name")||"").trim(),
          contactName:String(fd.get("contactName")||"").trim()||null,
          phone:String(fd.get("phone")||"").trim()||null,
          email:String(fd.get("email")||"").trim()||null,
          countryCode:String(fd.get("countryCode")||"HN").trim().toUpperCase(),
          defaultCurrency:String(fd.get("defaultCurrency")||"HNL").trim().toUpperCase()
        }
      });
      return redirect("/suppliers?n="+catalogResult(result,"created"));
    }

    const inviteSupplier=url.pathname.match(/^\/suppliers\/(\d+)\/invite$/);
    if(inviteSupplier&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const result=await api("/v1/internal/vendor-invitations",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{supplierId:Number(inviteSupplier[1]),email:String(fd.get("email")||"").trim()||null}
      });
      if(!result.response?.ok)return redirect("/suppliers?n=error");
      const token=String(result.body?.invitation?.token||"");
      const link=url.origin+"/vendor/accept?token="+encodeURIComponent(token);
      return redirect("/suppliers?invite="+encodeURIComponent(link));
    }

    const vendorReview=url.pathname.match(/^\/vendor-review\/(\d+)\/(approve|reject)$/);
    if(vendorReview&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const action=vendorReview[2]==="approve"?"APPROVE":"REJECT";
      const result=await api("/v1/internal/vendor-products/"+Number(vendorReview[1])+"/review",{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{
          decision:action,
          note:String(fd.get("note")||"").trim()||null,
          commercialModel:action==="APPROVE"?String(fd.get("commercialModel")||"").trim():null,
          defaultCondition:action==="APPROVE"?String(fd.get("defaultCondition")||"").trim():null
        }
      });
      return redirect("/vendor-review?n="+catalogResult(result,"action"));
    }

    if(url.pathname==="/purchases"&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);

      const toMinor=(v:FormDataEntryValue|null)=>Math.max(0,Math.round((Number(v)||0)*100));
      const result=await api("/v1/internal/procurement/purchase-orders",{
        method:"POST",
        cookieHeader:session.cookieHeader,
        csrf:session.csrf,
        idempotencyKey:"cc-po-"+crypto.randomUUID(),
        body:{
          supplierId:Number(fd.get("supplierId")),
          destinationLocationId:Number(fd.get("destinationLocationId")),
          currency:"HNL",
          supplierReference:String(fd.get("supplierReference")||"").trim()||null,
          shippingEstimateMinor:toMinor(fd.get("shippingEstimate")),
          taxEstimateMinor:toMinor(fd.get("taxEstimate")),
          otherCostsMinor:toMinor(fd.get("otherCosts")),
          items:[{
            variantId:Number(fd.get("variantId")),
            quantityOrdered:Number(fd.get("quantityOrdered")),
            unitCostMinor:toMinor(fd.get("unitCost")),
            supplierSku:String(fd.get("supplierSku")||"").trim()||null,
            originCountryCode:String(fd.get("originCountryCode")||"").trim().toUpperCase()||null
          }]
        }
      });
      return redirect("/purchases?n="+catalogResult(result,"created"));
    }

    const receivePurchase=url.pathname.match(/^\/purchases\/(\d+)\/receive$/);
    if(receivePurchase&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);

      const items:any[]=[];
      for(const [key,value] of fd.entries()){
        const match=String(key).match(/^qty_(\d+)$/);
        if(!match)continue;
        const quantity=Number(value);
        if(Number.isSafeInteger(quantity)&&quantity>0){
          items.push({purchaseOrderItemId:Number(match[1]),quantityReceived:quantity});
        }
      }
      if(!items.length)return redirect("/purchases?n=error");

      const result=await api("/v1/internal/procurement/purchase-orders/"+Number(receivePurchase[1])+"/receipts",{
        method:"POST",
        cookieHeader:session.cookieHeader,
        csrf:session.csrf,
        idempotencyKey:"cc-gr-"+crypto.randomUUID(),
        body:{
          supplierDeliveryReference:String(fd.get("supplierDeliveryReference")||"").trim()||null,
          items
        }
      });
      return redirect("/purchases?n="+catalogResult(result,"action"));
    }

    const purchaseAction=url.pathname.match(/^\/purchases\/(\d+)\/(approve|order|cancel)$/);
    if(purchaseAction&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const result=await api("/v1/internal/procurement/purchase-orders/"+Number(purchaseAction[1])+"/"+purchaseAction[2],{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,body:{}
      });
      return redirect("/purchases?n="+catalogResult(result,"action"));
    }

    const fulfillmentStatus=url.pathname.match(/^\/fulfillment\/(\d+)\/status$/);
    if(fulfillmentStatus&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const result=await api("/v1/internal/fulfillments/"+Number(fulfillmentStatus[1])+"/status",{
        method:"PATCH",cookieHeader:session.cookieHeader,csrf:session.csrf,
        body:{status:String(fd.get("status")||""),reason:String(fd.get("reason")||"").trim()||null}
      });
      return redirect("/fulfillment?n="+(result.body?.error==="cancellation_review_active"?"cancellation_review_active":result.body?.error==="cancellation_requires_payment_review"?"cancellation_review":result.body?.error==="pickup_payment_required"?"pickup_payment_required":result.body?.error==="pickup_dispatch_not_allowed"?"pickup_dispatch_not_allowed":catalogResult(result,"action")));
    }

    const cashReceiptAction=url.pathname.match(/^\/returns\/(\d+)\/cash-receipt$/);
    if(cashReceiptAction&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const id=Number(cashReceiptAction[1]),dest="/returns/"+id;
      if(fd.get("confirmed")!=="yes")return redirect(dest+"?n=error");
      const amount=Number(fd.get("amountMinor"));
      if(!Number.isSafeInteger(amount)||amount<=0)return redirect(dest+"?n=error");
      const result=await api("/v1/internal/returns/"+id+"/cash-receipt",{method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,idempotencyKey:"cc-cash-receipt-"+id,body:{amountMinor:amount,receiptReference:String(fd.get("receiptReference")||"").trim(),disbursedOn:String(fd.get("disbursedOn")||""),disbursed:true}});
      return redirect(dest+"?n="+catalogResult(result,"action"));
    }
    const returnAction=url.pathname.match(/^\/returns\/(\d+)\/(approve|reject|receive|inspect|complete)$/);
    if(returnAction&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const id=Number(returnAction[1]),kind=returnAction[2],dest="/returns/"+id;
      if(kind!=="reject"&&fd.get("confirmed")!=="yes")return redirect(dest+"?n=error");
      let body:any={reason:String(fd.get("reason")||"").trim()||null};
      let idempotencyKey:string|undefined;
      if(kind==="receive"||kind==="inspect"){
        const read=await api("/v1/internal/returns/"+id,{cookieHeader:session.cookieHeader});
        if(!read.response?.ok||!read.body?.returnCase)return redirect(dest+"?n=error");
        const r=read.body.returnCase;
        idempotencyKey="cc-return-"+kind+"-"+id;
        if(kind==="receive"){
          body={locationId:Number(r.orderLocationId)};
        }else{
          const items=[];
          for(const item of r.items||[]){
            const dispositions=[];
            let sum=0;
            for(const d of Object.keys(RETURN_DESTINATIONS)){
              const raw=fd.get("disp_"+Number(item.id)+"_"+d);
              if(typeof raw!=="string"||!/^\d+$/.test(raw))return redirect(dest+"?n=error");
              const quantity=Number(raw);
              if(!Number.isSafeInteger(quantity)||quantity<0||quantity>Number(item.quantityReceived))return redirect(dest+"?n=error");
              sum+=quantity;
              if(quantity)dispositions.push({disposition:d,quantity,notes:String(fd.get("note_"+Number(item.id))||"").trim().slice(0,500)||null});
            }
            if(sum!==Number(item.quantityReceived))return redirect(dest+"?n=error");
            items.push({returnItemId:Number(item.id),dispositions});
          }
          if(!items.length)return redirect(dest+"?n=error");
          body={items};
        }
      }
      const result=await api("/v1/internal/returns/"+id+"/"+kind,{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,idempotencyKey,body
      });
      return redirect(dest+"?n="+catalogResult(result,"action"));
    }

    if(url.pathname==="/export/inquiries.csv"&&req.method==="GET"){
      const result=await api("/v1/internal/inquiries/export",{
        cookieHeader:session.cookieHeader
      });
      if(result.response?.status===403)return html("Permiso insuficiente",403);
      if(!result.response?.ok)return html("No se pudo exportar",502);

      const rows=Array.isArray(result.body?.data)?result.body.data:[];
      const head=["id","kind","status","priority","name","contact","country","product","created_at"];
      const csv=[
        head.join(","),
        ...rows.map((r:any)=>[
          r.id,r.kind,r.status,r.priority,r.name,r.contact,
          r.country_code,r.product_name,r.created_at
        ].map(csvCell).join(","))
      ].join("\n");

      return new Response(csv,{
        headers:securityHeaders({
          "content-type":"text/csv; charset=utf-8",
          "content-disposition":"attachment; filename=mr-intenciones.csv",
          "cache-control":"no-store"
        })
      });
    }

    const opportunityMatch=url.pathname.match(/^\/inquiries\/(\d+)\/opportunity$/);
    if(opportunityMatch&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);

      const result=await api(
        `/v1/internal/inquiries/${Number(opportunityMatch[1])}/opportunity`,
        {
          method:"POST",
          cookieHeader:session.cookieHeader,
          csrf:session.csrf,
          body:{}
        }
      );

      if(result.response?.status===403)return html("Permiso insuficiente",403);
      if(result.response?.status===404)return html("Solicitud no encontrada",404);
      if(!result.response?.ok)return html("No se pudo crear la oportunidad",502);
      return redirect("/");
    }

    const responseMatch=url.pathname.match(/^\/inquiries\/(\d+)\/more-units-response$/);
    if(responseMatch&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);
      const availability=String(fd.get("availability")||""),quantityRaw=String(fd.get("quantity")||"").trim();
      const price=String(fd.get("unitPrice")||"").trim().replace(",",".");
      if(price&&!/^\d{1,7}(\.\d{1,2})?$/.test(price))return html("Precio inválido",400);
      if(availability!=="confirmed"&&quantityRaw)return html("Deja la cantidad vacía si no está confirmada",400);
      const unitPriceMinor=price?Number(price.split(".")[0])*100+Number((price.split(".")[1]||"").padEnd(2,"0")):null;
      const result=await api(`/v1/internal/inquiries/${Number(responseMatch[1])}/more-units-response`,{
        method:"POST",cookieHeader:session.cookieHeader,csrf:session.csrf,idempotencyKey:String(fd.get("key")||""),
        body:{availability,quantity:availability==="unavailable"?0:quantityRaw?Number(quantityRaw):null,unitPriceMinor,
          readyDate:String(fd.get("readyDate")||"")||null,message:String(fd.get("message")||"")||null,
          expectedRevision:Number(fd.get("expectedRevision")),confirmed:fd.get("confirmed")==="yes"}
      });
      if(!result.response?.ok)return html(result.response?.status===409?"La respuesta cambió. Regresa y revisa la versión vigente.":"No se pudo registrar la respuesta",result.response?.status||502);
      return redirect("/?kind=product_request");
    }

    const updateMatch=url.pathname.match(/^\/inquiries\/(\d+)\/update$/);
    if(updateMatch&&req.method==="POST"){
      const fd=await req.formData();
      if(!requireFormCsrf(fd,session))return html("Solicitud inválida",403);

      const status=String(fd.get("status")||"").slice(0,32);
      if(!statuses.has(status))return html("Estado inválido",400);

      const priority=Math.min(
        3,
        Math.max(0,Number(fd.get("priority")||0)||0)
      );
      const assignedTo=String(fd.get("assigned_to")||"").trim().slice(0,120);
      const internalNotes=String(fd.get("internal_notes")||"").trim().slice(0,4000);

      const result=await api(`/v1/internal/inquiries/${Number(updateMatch[1])}`,{
        method:"PATCH",
        cookieHeader:session.cookieHeader,
        csrf:session.csrf,
        body:{
          status,
          priority,
          assignedTo:assignedTo||null,
          internalNotes:internalNotes||null
        }
      });

      if(result.response?.status===403)return html("Permiso insuficiente",403);
      if(result.response?.status===404)return html("Solicitud no encontrada",404);
      if(!result.response?.ok)return html("No se pudo guardar",502);
      return redirect("/");
    }

    return html("No encontrado",404);
  }
});
