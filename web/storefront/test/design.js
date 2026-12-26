// Behavioral checks for the redesigned catalog and SPA journey lifecycle.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
let source = html.match(/<script>([\s\S]*?)<\/script>/)[1];
// Isolate startup; exercise the actual view functions and catalog synchronization.
source = source.slice(0, source.indexOf('brand.onclick='));
const storage = () => ({ getItem(key) { return this[key] ?? null; }, setItem(key,value) { this[key] = String(value); }, removeItem(key) { delete this[key]; } });
const input = { value: '' }, app = { dataset: {}, innerHTML: '', focus() {} }, statusNode = {};
const nav = ['#/', '#/catalog', '#/brand'].map(href => ({
  attrs: { href }, getAttribute(key) { return this.attrs[key]; },
  setAttribute(key, value) { this.attrs[key] = value; }, removeAttribute(key) { delete this.attrs[key]; },
}));
const document = {
  // This VM suite models the desktop (no mobile keyboard); actual mobile
  // chrome lifecycle is tested in Chromium and WebKit by the browser fixture.
  documentElement: { clientWidth: 1280, classList: { add() {}, remove() {}, contains() { return false; } } },
  activeElement: null, addEventListener() {},
  querySelector(selector) { return selector === '#searchInput' ? input : null; },
  querySelectorAll(selector) { return selector === 'nav a' ? nav : []; },
  getElementById(id) { return id === 'status' ? statusNode : null; },
};
const context = vm.createContext({
  console, URL, Intl, TextEncoder, document, app, location: { hash: '#/catalog', origin: 'https://example.com' },
  sessionStorage: storage(), localStorage: storage(),
  window: { innerHeight: 900, matchMedia() { return { matches: false }; }, addEventListener() {}, scrollTo() {}, setTimeout() {} },
  setTimeout() {}, clearTimeout() {}, addEventListener() {}, removeEventListener() {},
  fetch: async () => ({ ok: false }), crypto: require('node:crypto').webcrypto,
});
vm.runInContext(source, context);
const run = code => vm.runInContext(code, context);

(async () => {
  assert.match(run('cards()'), /Cargando productos/);
  assert.doesNotMatch(run('cards()'), /preparando la selección/);
  run("catalogState='ready'");
  assert.match(run('home()'), /preparando la selección/);
  assert.doesNotMatch(run('home()'), /Oferta|Popular/);
  run("catalogState='error'");
  assert.match(run('cards()'), /Volver a intentar/);

  // A customer's search must survive the asynchronous first catalog response.
  input.value = 'negra';
  run('searchProducts({preventDefault(){}})');
  context.fetch = async url => ({ ok: true, json: async () => ({ data: [
    { id: 1, name: 'Camisa negra', category: 'Ropa', price: 320, stock: 2, variants: [] },
    { id: 2, name: 'Bolso crema', category: 'Accesorios', price: 500, stock: 1, variants: [] },
  ] }) });
  await run('syncCatalog()');
  assert.equal(run('catalogState'), 'ready');
  assert.equal(run('filteredProducts().length'), 1);
  assert.match(app.innerHTML, /Camisa negra/);
  assert.doesNotMatch(app.innerHTML, /Bolso crema/);
  assert.equal(nav[1].attrs['aria-current'], 'page');
  assert.equal(nav[0].attrs['aria-current'], undefined);
  run("catalogQuery='';openCategory('Accesorios')");
  assert.equal(run('filteredProducts()[0].name'), 'Bolso crema');
  run("catalogQuery='inexistente'");
  assert.match(run('catalog()'), /No encontramos coincidencias/);
  run('resetCatalog()');
  assert.equal(run('filteredProducts().length'), 2);
  assert.equal(input.value, '');

  // API text is untrusted: neither names nor category values can become markup.
  run(`products[0].name='<img src=x onerror=alert(1)>';products[0].dept='Ropa" onclick="alert(1)';products[0].image='javascript:alert(1)'`);
  assert.match(run('cards()'), /&lt;img/);
  assert.doesNotMatch(run('cards()'), /src="javascript:|<img src=x/);
  assert.match(run('home()'), /data-category="Ropa&quot; onclick=&quot;alert\(1\)"/);
  run("location.hash='#app';render()");
  assert.match(app.innerHTML, /hero-title/); // Skip link must not route to Account.
  run("announce('Guardado')");
  assert.equal(statusNode.textContent, 'Guardado');


  // The public feed can serialize the aggregate as binary-looking text
  // while each variant still carries its numeric price.
  context.fetch = async () => ({ ok: true, json: async () => ({ data: [
    { id: 4, name: 'Jean de prueba', category: 'Ropa', currency: 'HNL',
      price: '\u0000\u0001\u0000\u0002\u001e', stock: 2,
      variants: [
        { id: 42, size: '12', price: 45, currency: 'HNL', available: 1 },
        { id: 41, size: '10', price: 30, currency: 'HNL', available: 1 },
      ] },
    { id: 5, name: 'Jean sin precio válido', currency: 'HNL',
      price: null, stock: 0, variants: [] },
    { id: 6, name: 'Jean con precio decimal', currency: 'HNL',
      price: '30.50', stock: 1, variants: [] },
  ] }) });
  await run('syncCatalog()');
  assert.equal(run("products.find(p=>p.id==='c4').price"), 30);
  const expectedPrice = run("money(30,'HNL')");
  assert.ok(run("cards(products.filter(p=>p.id==='c4'))").includes('<b>'+expectedPrice+'</b>'));
  assert.ok(run("productView('c4')").includes('id="variantPrice">'+expectedPrice+'</b>'));
  assert.match(run("productView('c5')"), /id="variantPrice">Precio por confirmar/);
  assert.equal(run("products.find(p=>p.id==='c6').price"), 30.5);

  // Size and availability must refer to the same variant, not the product total.
  context.fetch = async () => ({ ok: true, json: async () => ({ data: [
    { id: 7, name: 'Jeans demo', category: 'Pantalones', brand: 'Marca Única',
      defaultCondition: 'second_hand', stock: 2, price: 30, images: [
        {url:'/assets/front.svg', altText:'Frente'}, {url:'/assets/back.svg',altText:'Espalda'},
        {url:'javascript:alert(1)', altText:'No válida'},
      ], variants:[
        {id:71,size:'10',available:0,price:30}, {id:72,size:'12',available:2,price:30},
      ] },
    { id: 8, name: 'Otro jean demo', category: 'Pantalones', defaultCondition:'new',
      stock:1,price:45,variants:[{id:81,size:'10',available:1,price:45}] },
    { id: 9, name: 'Sin condición confirmada', stock:0,price:null,variants:[] },
  ] }) });
  await run('syncCatalog()');
  run("catalogSize='10';catalogAvailable=true");
  assert.equal(run("filteredProducts().map(p=>p.id).join(',')"), 'c8');
  run("catalogCondition='second_hand'");
  assert.equal(run('filteredProducts().length'), 0);
  run('catalogAvailable=false');
  assert.equal(run("filteredProducts().map(p=>p.id).join(',')"), 'c7');
  run("resetCatalog();catalogQuery='marca unica pantalon'");
  assert.equal(run("filteredProducts().map(p=>p.id).join(',')"), 'c7');
  assert.match(run('catalog()'), /1 producto para/);
  assert.match(run("cards([products[0]])"), /Segunda mano · Talla 12/);
  assert.match(run("productView('c7')"), /Condición: Segunda mano/);
  assert.doesNotMatch(run("productView('c9')"), /Condición:/);
  assert.match(run("productView('c7')"), /Ver foto 2 de 2/);
  assert.doesNotMatch(run("productView('c7')"), /javascript:alert/);
  run('resetCatalog()');

  // Exact-variant purchase behavior: no product-level auto-selection.
  context.fetch = async () => ({ ok: true, json: async () => ({ data: [
    { id: 1, name: 'Camisa negra', category: 'Ropa', price: 320, stock: 3,
      variants: [
        { id: 11, sku: 'CAM-M-NEG', size: 'M', color: 'Negro', price: 320, available: 2 },
        { id: 12, sku: 'CAM-L-NEG', size: 'L', color: 'Negro', price: 340, available: 1 },
      ] },
    { id: 2, name: 'Bolso crema', category: 'Accesorios', price: 500, stock: 1,
      variants: [{ id: 21, sku: 'BOL-UNI', color: 'Crema', price: 500, available: 1 }] },
  ] }) });
  await run('syncCatalog()');
  assert.match(run("productView('c1')"), /Seleccionar variante/);
  // Preview quote is isolated from checkout, including an out-of-order response.
  const previewField={value:"Cortés",isConnected:true},previewBox={textContent:"",isConnected:true};
  const previousQuery=document.querySelector;
  document.querySelector=(q)=>q==="#previewDepartment"?previewField:q==="#previewQuote"?previewBox:previousQuery.call(document,q);
  const responses=[];
  const checkoutQuoteBefore=run("sessionStorage.mrDeliveryQuote");
  context.fetch=()=>new Promise(resolve=>responses.push(resolve));
  const prevQuote=run("loadProductDeliveryPreview()");
  previewField.value="Francisco Morazán";
  const nextQuote=run("loadProductDeliveryPreview()");
  const reply=(department,shippingMinor)=>({ok:true,json:async()=>({department,options:[{type:"LOCAL_DELIVERY",shippingMinor,currency:"HNL",etaMinDays:1,etaMaxDays:2,quoteRequired:false}]})});
  responses[1](reply("Francisco Morazán",12000));await nextQuote;
  responses[0](reply("Cortés",6000));await prevQuote;
  assert.match(previewBox.textContent,/120/);
  assert.equal(run("sessionStorage.mrDeliveryQuote"),checkoutQuoteBefore);
  document.querySelector=previousQuery;

  assert.match(run("cards()"), /Elegir opciones/);

  // Legacy uncertainty and known pending attempts must not open a fresh checkout.
  run("sessionStorage.setItem('mrOrderIdempotency','legacy-qa')");
  assert.match(run('checkoutView()'), /No pudimos identificar el intento anterior/);
  assert.doesNotMatch(run('checkoutView()'), /Reanudar pedido/);
  run("sessionStorage.removeItem('mrOrderIdempotency');sessionStorage.setItem('mrCheckoutAttemptV1',JSON.stringify({fingerprint:'qa',orderNumber:'DEMO-1'}))");
  assert.match(run('cartView()'), /Reanudar pedido/);
  assert.match(run('reviewView()'), /DEMO-1/);
  assert.doesNotMatch(run('checkoutView()'), /Finalizar pedido/);
  run("sessionStorage.removeItem('mrCheckoutAttemptV1')");

  // Cart from before the rollout must require an explicit choice, even with
  // exactly one available server-side variant.
  run("localStorage.mrCart=JSON.stringify([{id:'c1',q:1}])");
  assert.equal(run('cartReady()'), false);
  assert.match(run('cartView()'), /Selecciona una variante disponible/);
  assert.match(run('checkoutView()'), /Revisa las variantes del carrito/);
  let requests = 0;
  context.fetch = async () => { requests++; throw new Error('Unexpected checkout request'); };
  await run('confirmOrder()');
  assert.equal(requests, 0, 'legacy line cannot submit an order');

  // Resolve the legacy line without silently assigning the first variant.
  run("chooseCartVariant('c1:legacy', '11')");
  assert.deepEqual(JSON.parse(run('JSON.stringify(cart())')), [{ id:'c1', q:1, variantId:11 }]);

  // Product detail accepts explicitly selected variant and keeps distinct
  // lines for M vs L, even if both belong to the same catalog product.
  const variantField = { value:'12', dataset:{ productId:'c1' } };
  const qtyField = { value:'1', innerHTML:'', disabled:false };
  const priceField = { textContent:'' }, availabilityField = { textContent:'' }, addButton = { disabled:true };
  document.querySelector = selector => ({
    '#searchInput': input, '#variant': variantField, '#qty': qtyField,
    '#variantPrice': priceField, '#variantAvailability': availabilityField,
    '#addVariantButton': addButton,
  })[selector] || null;
  context.fetch = async () => ({ ok:true, json:async()=>({}) });
  run('refreshVariantSelection()');
  assert.equal(addButton.disabled, false);
  assert.match(priceField.textContent, /340/);
  run("addQty('c1')");
  assert.deepEqual(JSON.parse(run('JSON.stringify(cart().map(x=>x.variantId))')), [11,12]);
  assert.equal(run('cartReady()'), true);
  assert.match(run('cartView()'), /M · Negro/);
  assert.match(run('cartView()'), /L · Negro/);
  assert.deepEqual(JSON.parse(run('JSON.stringify(orderItemsFromCart())')),
    [{variantId:11,quantity:1},{variantId:12,quantity:1}]);

  // Cannot increase beyond per-variant availability or merge over stock.
  run("changeQty('c1:11',1)");
  assert.equal(run('cart().find(x=>x.variantId===11).q'),2);
  run("changeQty('c1:11',1)");
  assert.equal(run('cart().find(x=>x.variantId===11).q'),2);
  run("chooseCartVariant('c1:12','11')");
  assert.equal(run('cart().length'),2);
  assert.match(run('reviewView()'), /Pedido no disponible/);
  run("sessionStorage.mrCheckout=JSON.stringify({name:'Test',phone:'9999',delivery:'Retiro en tienda',payment:'CASH'})");
  assert.match(run('reviewView()'), /Revisa nuevamente la entrega/);
  run("sessionStorage.mrCheckout=JSON.stringify({name:'Test',phone:'9999',delivery:'Retiro en tienda',payment:'CASH',fulfillmentType:'STORE_PICKUP',deliveryQuote:pickupQuote(),reviewed:reviewedDelivery(pickupQuote(),98000,98000)})");
  assert.match(run('reviewView()'), /L · Negro/);
  assert.match(run('reviewView()'), /Total a confirmar/);

  // Acknowledgement and destination edit are a pre-order safety gate.
  run("catalogPickupHoldPolicy=validatePickupHoldPolicy({version:1,locationId:1,durationMinutes:60},1)");
  assert.match(run('reviewView()'), /60 minutos transcurridos/);
  assert.match(run('reviewView()'), /acepto el plazo de retiro sin pago indicado/);
  assert.deepEqual(JSON.parse(run('JSON.stringify(checkoutPayload(checkoutDraft(),{id:1,token:"t"}).pickupHoldConsent)')),{version:1,locationId:1,durationMinutes:60,accepted:true});
  assert.equal(run('pickupHoldTerms({fulfillmentType:"STORE_PICKUP",payment:"BANK_TRANSFER"})'),null);
  assert.equal(run('pickupHoldTerms({fulfillmentType:"LOCAL_DELIVERY",payment:"CASH"})'),null);
  for (const p of [{version:1,locationId:2,durationMinutes:60},{version:1,locationId:1,durationMinutes:"60"},{version:1,locationId:1,durationMinutes:"<img src=x>"},{version:2,locationId:1,durationMinutes:60}]) {
    assert.equal(run('validatePickupHoldPolicy('+JSON.stringify(p)+',1)'),null);
  }
  run("catalogPickupHoldPolicy=null");
  assert.doesNotMatch(run('reviewView()'), /Plazo de retiro sin pago/);
  assert.equal(run('checkoutPayload(checkoutDraft(),{id:1,token:"t"}).pickupHoldConsent'),undefined);
  assert.match(run('reviewView()'), /No se enviará a domicilio/);
  assert.match(run('reviewView()'), /id="deliveryReviewConfirm"/);
  assert.match(run('reviewView()'), /Editar datos y entrega/);
  assert.match(run('reviewView()'), /id="confirmOrderButton"[^>]*disabled/);
  assert.match(run('checkoutView()'), /id="name"[^>]*value="Test"/);
  assert.match(run('checkoutView()'), /<option value="Retiro en tienda" selected>/);
  run(`sessionStorage.mrCheckout=JSON.stringify({name:'Cliente DEMO',phone:'0000',delivery:'Entrega a domicilio',payment:'CASH',department:'Cortés',municipality:'Municipio DEMO',address:'Dirección DEMO & <prueba>',reference:'Referencia DEMO',fulfillmentType:'LOCAL_DELIVERY',deliveryQuote:{type:'LOCAL_DELIVERY',department:'Cortés',provider:'DEMO',shippingMinor:6000,currency:'HNL',etaMinDays:1,etaMaxDays:2,quoteRequired:false},reviewed:{}})`);
  const homeSummary=run('reviewView()');
  assert.match(homeSummary, /Entrega a domicilio/);
  assert.match(homeSummary, /Departamento:.*Cortés/);
  assert.match(homeSummary, /Municipio \/ ciudad:.*Municipio DEMO/);
  assert.match(homeSummary, /Dirección:.*Dirección DEMO &amp; &lt;prueba&gt;/);
  assert.match(homeSummary, /Referencia:.*Referencia DEMO/);
  assert.doesNotMatch(homeSummary, /id="deliveryReviewConfirm"[^>]*checked/);
  assert.equal(run("validCheckoutDestination({...checkoutDraft(),municipality:' '})"),false);
  assert.equal(run("validCheckoutDestination({...checkoutDraft(),address:'x'.repeat(501)})"),false);
  assert.equal(run("validCheckoutDestination({...checkoutDraft(),department:'Yoro'})"),false);
  assert.equal(run("validCheckoutDestination({...checkoutDraft(),fulfillmentType:'STORE_PICKUP'})"),false);

  const editForm=run('checkoutView()');
  assert.match(editForm, /id="address"[^>]*value="Dirección DEMO &amp; &lt;prueba&gt;"/);
  assert.match(editForm, /<option value="Cortés" selected>/);
  assert.equal(run('sessionStorage.mrDeliveryQuote'),undefined,'al editar se vuelve a consultar cotización');
  let blockedPosts=0;
  context.fetch=async()=>{blockedPosts++;throw Error('No debería registrar pedido sin revisar destino')};
  await run('confirmOrder()');
  assert.equal(blockedPosts,0,'sin confirmación explícita no se crea orden');
  assert.equal(run('hasPendingCheckout()'),false);
  run("sessionStorage.mrCheckout=JSON.stringify({name:'Test',phone:'9999',delivery:'Retiro en tienda',payment:'CASH',fulfillmentType:'STORE_PICKUP',deliveryQuote:pickupQuote(),reviewed:reviewedDelivery(pickupQuote(),98000,98000)})");
  const oldSelector = document.querySelector;
  const ackNode={checked:true},confirmNode={disabled:true};
  document.querySelector = selector=>selector==='#deliveryReviewConfirm'?ackNode:selector==='#confirmOrderButton'?confirmNode:oldSelector(selector);
  run('updateConfirmOrderButton()');assert.equal(confirmNode.disabled,false);
  ackNode.checked=false;run('updateConfirmOrderButton()');assert.equal(confirmNode.disabled,true);
  ackNode.checked=true;



  // The real checkout code must post the customer's exact chosen variant IDs.
  const savedCart = run('localStorage.mrCart'), postedOrders = [];
  context.fetch = async (url, options = {}) => {
    if (url === '/api/v1/orders') {
      postedOrders.push(JSON.parse(options.body));
      return { ok:true, json:async()=>({order:{id:88,token:'order-88',orderNumber:'MR-88',status:'PENDING_CONFIRMATION',createdAt:'2026-10-21T10:00:00Z'}}) };
    }
    if (url === '/api/v1/fulfillments')
      return { ok:true, json:async()=>({fulfillment:{id:77,token:'ful-77',type:'STORE_PICKUP',provider:'MR',status:'PENDING',destination:{},quote:{shippingMinor:0,currency:'HNL',etaMinDays:0,etaMaxDays:0}}}) };
    if (url === '/api/v1/orders/88?token=order-88')
      return {ok:true,json:async()=>({order:{id:88,token:'order-88',orderNumber:'MR-88',status:'PENDING_CONFIRMATION',subtotalMinor:98000,grandTotalMinor:98000,currency:'HNL'}})};
    if (url === '/api/v1/checkouts') {
      assert.equal(JSON.parse(options.body).expectedAmountMinor,98000);
      return { ok:true, json:async()=>({checkout:{id:99,token:'chk-99',orderStatus:'CONFIRMED',paymentMethod:'CASH',currency:'HNL',amountMinor:98000,payment:{status:'PENDING'}}}) };
    }
    return { ok:true, json:async()=>({}) };
  };
  await run('confirmOrder()');
  assert.equal(postedOrders.length,1);
  assert.deepEqual(JSON.parse(JSON.stringify(postedOrders[0].items)),
    [{variantId:11,quantity:2},{variantId:12,quantity:1}]);
  assert.equal(run('localStorage.mrCart'),undefined,'cart clears only after server checkout success');
  run('localStorage.mrCart='+JSON.stringify(savedCart));

  // A changed checkout fingerprint cannot post. If a replay's state cannot be
  // independently verified, preserve the pending attempt and never charge.
  run("sessionStorage.mrCheckout=JSON.stringify({name:'DEMO',phone:'0000',delivery:'Retiro en tienda',payment:'CASH'});sessionStorage.setItem('mrCheckoutAttemptV1',JSON.stringify({items:[{variantId:11,quantity:1}],fingerprint:'changed',orderKey:'demo-order-key',fulfillmentKey:'demo-ful-key',checkoutKey:'demo-checkout-key'}))");
  let replayRequests=[];
  context.fetch=async(url)=>{replayRequests.push(url);throw Error('not expected')};
  await run('confirmOrder()');
  assert.equal(replayRequests.length,0);
  assert.equal(run('hasPendingCheckout()'),true);
  await run("(async()=>{const a=readCheckoutAttempt();a.fingerprint=await checkoutFingerprint(JSON.parse(sessionStorage.mrCheckout),a.items);sessionStorage.setItem(checkoutAttemptKey,JSON.stringify(a))})()");
  context.fetch=async(url)=>{replayRequests.push(url);if(url==='/api/v1/orders')return {ok:true,json:async()=>({replayed:true,order:{id:89,token:'order-89',status:'PENDING_CONFIRMATION'}})};return {ok:false};};
  await run('confirmOrder()');
  assert.deepEqual(replayRequests,['/api/v1/orders','/api/v1/orders/89?token=order-89']);
  assert.equal(run('hasPendingCheckout()'),true);
  assert.equal(run('localStorage.mrCart'),savedCart);
  assert.equal(await run("closeExpiredCheckout({status:'CANCELLED',cancellationReason:'customer_cancelled'})"),false);
  assert.equal(run('hasPendingCheckout()'),true);
  run("sessionStorage.removeItem('mrCheckoutAttemptV1');sessionStorage.removeItem('mrCheckout')");
  console.log('Checkout conflict checks: changed fingerprint and unverifiable replay stay blocked.');

  // A saved exact variant that disappears from the authoritative catalog
  // becomes blocked rather than being remapped to a different SKU.
  context.fetch = async () => ({ ok: true, json: async () => ({ data: [
    { id: 1, name:'Camisa negra', category:'Ropa', price:320, stock:2,
      variants:[{id:11,sku:'CAM-M-NEG',size:'M',color:'Negro',price:320,available:2}] },
  ] }) });
  await run('syncCatalog()');
  assert.equal(run('cartReady()'), false);
  assert.match(run('cartView()'), /Selecciona una variante disponible/);
  assert.match(run('checkoutView()'), /Revisa las variantes del carrito/);

  // Pickup tracking uses server state and never invents readiness on a stale response.
  run("location.hash='#/orders';orderVerification=new Map();saveOrderRefs([{id:88,token:'order-88',orderNumber:'<img src=x>',status:'CONFIRMED',checkoutId:99,checkoutToken:'chk-99',paymentMethod:'CASH',paymentStatus:'PENDING',grandTotalMinor:3000,currency:'HNL',fulfillmentId:77,fulfillmentToken:'ful-77',fulfillmentType:'STORE_PICKUP',fulfillmentStatus:'PENDING'}])");
  let orderState='CONFIRMED', deliveryState='PENDING', payState='PENDING', failDelivery=false, failPayment=false, failOrder=false;
  run(`products.splice(0,products.length,{name:'Nombre vigente',price:990,variants:[{id:123,price:990}],image:'/api/v1/catalog-photos/11111111-1111-1111-1111-111111111111'},{name:'Foto externa',variants:[{id:234}],image:'https://third-party.example/track'})`);
  const snapshot={id:88,orderNumber:'<img src=x>',currency:'HNL',subtotalMinor:6000,shippingTotalMinor:0,grandTotalMinor:6000,pickupLocationName:'Sede <DEMO>',items:[
    {variantId:123,productName:'Nombre histórico <seguro>',variant:JSON.stringify({size:'10',color:'Negro'}),quantity:2,unitPriceMinor:3000,lineTotalMinor:6000,currency:'HNL'},
    {variantId:234,productName:'Sin foto externa',variant:{},quantity:1,unitPriceMinor:0,lineTotalMinor:0,currency:'HNL'}
  ]};
  let scheduled=0, trackingRequests=0;
  context.setTimeout=()=>{scheduled++};
  context.fetch=async url=>{
    if(url.includes('?token='))trackingRequests++;
    if(url.includes('/orders/88?'))return {ok:!failOrder,json:async()=>({order:{...snapshot,status:orderState}})};
    if(url.includes('/fulfillments/77?'))return {ok:!failDelivery,json:async()=>({fulfillment:{id:77,orderId:88,orderStatus:orderState,type:'STORE_PICKUP',status:deliveryState}})};
    if(url.includes('/checkouts/99?'))return {ok:!failPayment,json:async()=>({checkout:{id:99,orderId:88,amountMinor:3000,currency:'HNL',paymentMethod:'CASH',payment:{status:payState}}})};
    return {ok:false};
  };
  run('render()');const onEntry=scheduled;
  await run('refreshOrders()');
  assert.equal(trackingRequests,3);
  assert.equal(scheduled,onEntry,'render after refresh must not schedule another refresh');
  assert.match(app.innerHTML,/Pedido recibido/);
  assert.match(app.innerHTML,/Espera a que esté listo/);
  assert.match(app.innerHTML,/Efectivo · Pendiente/);
  assert.match(app.innerHTML,/Nombre histórico &lt;seguro&gt;/);
  assert.match(app.innerHTML,/Talla 10 · Color Negro/);
  assert.match(app.innerHTML,/Cantidad: 2/);
  assert.match(app.innerHTML,/Precio unitario: [^<]*30/);
  assert.match(app.innerHTML,/Total del pedido<\/b><b>[^<]*60/);
  assert.match(app.innerHTML,/Sede &lt;DEMO&gt;/);
  assert.match(app.innerHTML,/catalog-photos\/11111111-1111-1111-1111-111111111111/);
  assert.match(app.innerHTML,/Foto no disponible/);
  assert.doesNotMatch(app.innerHTML,/Nombre vigente|990|third-party\.example/);
  assert.doesNotMatch(run('localStorage.mrOrderRefs'),/Nombre histórico|pickupLocationName|items/);
  failOrder=true;await run('refreshOrders()');
  assert.match(app.innerHTML,/Actualiza el pedido para consultar los productos/);
  assert.doesNotMatch(app.innerHTML,/Nombre histórico/);
  failOrder=false;await run('refreshOrders()');
  assert.match(run("orderDetailView({order:{id:88,status:'CONFIRMED'},fulfillment:null})"),/no tiene detalle de productos/);
  assert.doesNotMatch(app.innerHTML,/<img src=x>|order-88|chk-99|ful-77/);
  orderState='PROCESSING';deliveryState='PREPARING';
  await run('refreshOrders()');
  assert.match(app.innerHTML,/Todavía no está listo/);
  orderState='READY';deliveryState='READY';
  await run('refreshOrders()');
  assert.match(app.innerHTML,/aria-current="step"[^>]*><span[^>]*>3<\/span>Listo para retirar/);
  assert.match(app.innerHTML,/Confirma con la tienda la ubicación y el horario/);
  failDelivery=true;
  await run('refreshOrders()');
  assert.match(app.innerHTML,/No pudimos verificar toda la información/);
  assert.match(app.innerHTML,/Consulta el estado actual antes de ir/);
  assert.doesNotMatch(app.innerHTML,/aria-current="step"/);
  failDelivery=false;failPayment=true;payState='PAID';
  await run('refreshOrders()');
  assert.match(app.innerHTML,/Efectivo · Pendiente/);
  assert.match(app.innerHTML,/No pudimos verificar toda la información/);
  failPayment=false;await run('refreshOrders()');
  assert.match(app.innerHTML,/Efectivo · Recibido/);
  orderState='COMPLETED';deliveryState='DELIVERED';payState='PENDING';
  await run('refreshOrders()');
  assert.match(app.innerHTML,/El retiro está registrado/);
  assert.match(app.innerHTML,/Efectivo · Pendiente/);
  orderState='CANCELLED';deliveryState='READY';
  await run('refreshOrders()');
  assert.match(app.innerHTML,/Este pedido está cancelado/);
  assert.doesNotMatch(app.innerHTML,/aria-current="step"/);
  context.setTimeout=()=>{};
  console.log('Tracking checks passed: actual statuses, partial failures, no recursive refresh, cancellation, and escaped references.');

  // Expiration is reported by the authenticated server, never inferred from the phone clock.
  run(`globalThis.demoHold={state:'HOLD',expiryEnabled:true,readyAt:'2026-12-24T14:00:00.000Z',deadlineAt:'2026-12-24T18:00:00.000Z',durationMinutes:240};globalThis.demoHoldOrder={status:'READY',pickupHold:demoHold}`);
  assert.match(run("pickupHoldNotice(demoHoldOrder,true,{type:'STORE_PICKUP'})"),/Tu plazo vence el.*hora de Honduras/);
  assert.equal(run("pickupHoldNotice(demoHoldOrder,false,{type:'STORE_PICKUP'})"),'');
  assert.equal(run("pickupHoldNotice(demoHoldOrder,true,{type:'COURIER'})"),'');
  run("demoHoldOrder.pickupHold.state='DUE'");
  assert.match(run("pickupHoldNotice(demoHoldOrder,true,{type:'STORE_PICKUP'})"),/Aún no se confirma la cancelación/);
  run("demoHoldOrder.pickupHold.state='EXPIRED';demoHoldOrder.status='CANCELLED'");
  assert.match(run("pickupHoldNotice(demoHoldOrder,true,{type:'STORE_PICKUP'})"),/No hay cobro registrado/);
  run("demoHoldOrder.status='READY';demoHoldOrder.pickupHold.state='PAID'");
  assert.match(run("pickupHoldNotice(demoHoldOrder,true,{type:'STORE_PICKUP'})"),/no vence automáticamente/);
  run("demoHoldOrder.pickupHold.state='HOLD';demoHoldOrder.pickupHold.expiryEnabled=false");
  assert.equal(run("pickupHoldNotice(demoHoldOrder,true,{type:'STORE_PICKUP'})"),'');
  run("demoHoldOrder.pickupHold.deadlineAt='<img src=x>'");
  assert.equal(run("pickupHoldNotice(demoHoldOrder,true,{type:'STORE_PICKUP'})"),'');
  assert.equal(run("pickupHoldNotice({status:'READY'},true,{type:'STORE_PICKUP'})"),'');
  console.log('Pickup hold display: authoritative server states only, historical and invalid fail closed.');

  // The customer can review the actual destination from matching verified fulfillment;
  // no partial/stale data or pickup leaks a historical residence address.
  run(`globalThis.demoAddressOrder={id:77,status:'CONFIRMED',currency:'HNL',items:[]};globalThis.demoAddressFulfillment={orderId:77,orderStatus:'CONFIRMED',type:'COURIER',destination:{department:'Cortés',municipality:'Puerto Cortés',addressLine:'Barrio DEMO <img src=x>',addressReference:'Portón DEMO'}};globalThis.demoAddressDetail=verifiedOrderDetail({id:77},demoAddressOrder,demoAddressFulfillment)`);
  assert.match(run("orderDetailView(demoAddressDetail,true)"),/Dirección registrada:[\s\S]*Barrio DEMO &lt;img src=x&gt;/);
  assert.match(run("orderDetailView(demoAddressDetail,true)"),/Portón DEMO/);
  assert.doesNotMatch(run("orderDetailView(demoAddressDetail,true)"),/<img src=x>/);
  assert.doesNotMatch(run("orderDetailView(demoAddressDetail,false)"),/Barrio DEMO|Portón DEMO/);
  run("demoAddressDetail.fulfillment.type='STORE_PICKUP'");
  assert.doesNotMatch(run("orderDetailView(demoAddressDetail,true)"),/Barrio DEMO|Portón DEMO/);
  assert.doesNotMatch(run("orderDetailView(verifiedOrderDetail({id:77},demoAddressOrder,{...demoAddressFulfillment,orderId:78}),true)"),/Barrio DEMO|Portón DEMO/);
  console.log('Verified destination display: exact private tracking, escaped reversible review; pickup and stale read omit address.');

  // Public return page: exact historical line, quantity available and separate resolution.
  run(`returnPage={id:'88',loading:false,order:{id:88,status:'COMPLETED',items:[{id:7,quantity:2,productName:'<img src=x>',sku:'DEMO-A',variant:{size:'10',color:'Negro'}}]},returns:[],hasMore:false,error:'',notice:''}`);
  assert.match(run("returnView('88')"),/Solicitar revisión de una prenda/);
  assert.match(run("returnView('88')"),/Talla o ajuste/);
  assert.match(run("returnView('88')"),/max="2"/);
  assert.doesNotMatch(run("returnView('88')"),/<img src=x>|order-88|chk-99/);
  run(`returnPage.returns=[{returnNumber:'RET-DEMO',status:'APPROVED',requestedResolution:'REFUND',resolutionStatus:'PENDING_HANDOFF',items:[{orderItemId:7,quantityRequested:1,sku:'DEMO-A',productName:'Demostración'}]}]`);
  assert.match(run("returnView('88')"),/max="1"/);
  assert.match(run("returnView('88')"),/Resolución económica pendiente/);
  run('returnPage.returns[0].items[0].quantityRequested=2');
  assert.doesNotMatch(run("returnView('88')"),/Enviar solicitud de revisión/);
  run("returnPage.returns[0].status='REJECTED'");
  assert.match(run("returnView('88')"),/max="2"/);
  run("returnPage.order.status='CONFIRMED'");
  assert.doesNotMatch(run("returnView('88')"),/Enviar solicitud de revisión/);
  assert.match(run("returnView('88')"),/registrada como entregada/);
  run("returnPage.order.status='COMPLETED';sessionStorage.setItem(attemptReturnKey(88),JSON.stringify({key:'demo-key',payload:{}}))");
  assert.match(run("returnView('88')"),/Reanudar solicitud/);
  assert.doesNotMatch(run("returnView('88')"),/Enviar solicitud de revisión|demo-key/);
  run("sessionStorage.removeItem(attemptReturnKey(88))");
  run(`returnPage.returns=[{returnNumber:'RET-DEMO',status:'COMPLETED',requestedResolution:'REFUND',resolutionStatus:'RESOLVED',items:[{orderItemId:7,quantityRequested:1,sku:'DEMO-A',productName:'Prenda DEMO'}],cashReceipt:{amountMinor:3000,currency:'HNL',method:'CASH',disbursedOn:'2026-12-20',items:[{orderItemId:7,quantity:1,amountMinor:3000}],receiptReference:'NO-PUBLICAR'}}]`);
  assert.match(run("returnView('88')"),/Reembolso registrado en efectivo/);
  assert.match(run("returnView('88')"),/Reembolso registrado L\s30/);
  assert.doesNotMatch(run("returnView('88')"),/NO-PUBLICAR/);
  run('returnPage.returns[0].cashReceipt=null;returnPage.returns[0].resolutionStatus="PENDING_HANDOFF"');
  assert.match(run("returnView('88')"),/Resolución económica pendiente/);
  assert.doesNotMatch(run("returnView('88')"),/Reembolso registrado en efectivo/);
  run("returnPage.returns[0].requestedResolution='EXCHANGE';returnPage.returns[0].status='COMPLETED'");
  assert.match(run("returnView('88')"),/Cambio solicitado · disponibilidad por confirmar/);
  assert.doesNotMatch(run("returnView('88')"),/Resolución económica pendiente|Reembolso registrado en efectivo/);
  run("returnPage.returns[0].status='CANCELLED'");
  assert.match(run("returnView('88')"),/Solicitud cerrada sin sustitución registrada/);
  assert.doesNotMatch(run("returnCaseCard(returnPage.returns[0])"),/disponibilidad por confirmar|Reembolso registrado/);
  console.log('Returns design checks: exact line, remaining quantity, pending resolution, rejection, and resume.');

  // Journey: scroll updates, no film requests, teardown removes pending work.
  const callbacks = new Map(); let next = 0, scroll = 0, fetches = 0;
  const motion = new EventTarget(); motion.matches = false;
  const small = new EventTarget(); small.matches = false;
  const win = new EventTarget(); win.innerHeight = 800;
  const visual = { dataset: {}, style: { setProperty() {}, removeProperty() {} } };
  const label = {}, counter = {};
  const steps = ['Descubre','Elige','Recibe'].map((name,i) => ({ dataset: { label: name, scene: name }, getBoundingClientRect() { return { top: 500+i*800-scroll, height: 800, bottom: 1300+i*800-scroll }; } }));
  const host = { querySelector(selector) { return selector === '.journey-visual' ? visual : selector === '[data-journey-label]' ? label : counter; }, querySelectorAll() { return steps; } };
  const container = { querySelector() { return host; } };
  const journey = vm.createContext({
    window: win, navigator: {}, document: { getElementById() { return null; } },
    matchMedia: query => query.includes('reduced') ? motion : small,
    AbortController, URL, fetch() { fetches++; throw new Error('Unexpected media request'); },
    requestAnimationFrame(fn) { callbacks.set(++next, fn); return next; },
    cancelAnimationFrame(id) { callbacks.delete(id); },
  });
  vm.runInContext(fs.readFileSync(path.join(root,'assets/brand-journey.js'),'utf8'),journey);
  const flush = () => { const tasks=[...callbacks.values()]; callbacks.clear();tasks.forEach(fn=>fn()); };
  win.mrJourney.mount(container); flush();
  assert.equal(label.textContent, 'Descubre');
  scroll=1100;win.dispatchEvent(new Event('scroll'));flush();
  assert.equal(label.textContent, 'Elige');
  assert.equal(fetches, 0);
  win.dispatchEvent(new Event('scroll'));win.mrJourney.unmount();
  assert.equal(callbacks.size, 0);
  win.dispatchEvent(new Event('scroll'));
  assert.equal(callbacks.size, 0);
  motion.matches=true;win.mrJourney.mount(container);flush();
  assert.equal(fetches, 0);win.mrJourney.unmount();
  small.matches=true;motion.matches=false;win.mrJourney.mount(container);flush();
  assert.equal(fetches, 0);win.mrJourney.unmount();
  console.log('Design checks passed: catalog states, async search, filters, escaping, navigation, journey cleanup.');
})().catch(error => { console.error(error); process.exitCode=1; });
