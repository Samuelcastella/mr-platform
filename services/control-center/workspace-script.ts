// Serve same-origin JavaScript under the strict script-src 'self' policy.
// Inline handlers were blocked by CSP, making mobile navigation inaccessible.
export const workspaceScript = String.raw`
(() => {
 const side=document.getElementById("ws-side"),menu=document.querySelector(".ws-menu"),search=document.querySelector(".ws-search");
 const links=[...document.querySelectorAll(".ws-link")],groups=[...document.querySelectorAll(".ws-group")],status=document.getElementById("ws-search-status");
 function expanded(open){side?.classList.toggle("ws-open",open);menu?.setAttribute("aria-expanded",String(open))}
 menu?.addEventListener("click",()=>expanded(!side?.classList.contains("ws-open")));
 search?.addEventListener("input",()=>{
   const q=search.value.trim().toLocaleLowerCase();
   let count=0;
   for(const link of links){link.hidden=!link.textContent.toLocaleLowerCase().includes(q);if(!link.hidden)count++}
   for(const group of groups)group.hidden=![...group.querySelectorAll(".ws-link")].some(link=>!link.hidden);
   if(status)status.textContent=q?(count?(count===1?"1 m\u00F3dulo encontrado":count+" m\u00F3dulos encontrados"):"No se encontraron m\u00F3dulos"):"";
   if(q&&innerWidth<=850)expanded(true);
 });
 for(const link of links)if(link.getAttribute("href")===location.pathname)link.setAttribute("aria-current","page");

 for(const clock of document.querySelectorAll("time[data-inquiry-local]")){
   const date=new Date(clock.dateTime);if(Number.isFinite(date.getTime())){
    const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;clock.textContent=date.toLocaleString("es-HN",{timeZoneName:"short"})+" · "+zone;
   }
 }
 for(const form of document.querySelectorAll("form[data-inquiry-reply]")){
   const requested=Number(form.dataset.requested),availability=form.elements.availability,qty=form.elements.quantity,price=form.elements.unitPrice,currency=form.elements.priceCurrency,date=form.elements.readyDate,message=form.elements.message;
   const template=form.querySelector("[data-message-template]"),remaining=form.querySelector("[data-response-remaining]");
   const steps=[...form.querySelectorAll("[data-step]")];
   function cents(raw){const v=raw.trim().replace(",",".");if(!/^\d{1,7}(\.\d{1,2})?$/.test(v))return null;const parts=v.split(".");return Number(parts[0])*100+Number((parts[1]||"").padEnd(2,"0"))}
   function sync(){
     const confirm=availability.value==="confirmed";qty.required=confirm;
     for(const field of [qty,price,currency,date])field.disabled=!confirm;
     currency.required=confirm&&price.value.trim()!=="";
     form.querySelector("[data-clear-ready-date]").disabled=!confirm;
     const number=qty.value===""?null:Number(qty.value),valid=Number.isSafeInteger(number)&&number>=1&&number<=requested;
     const minor=cents(price.value),priceMax=999999999;
     qty.setCustomValidity(confirm&&qty.value!==""&&!valid?"Indica una cantidad entera entre 1 y "+requested+".":"");
     price.setCustomValidity(confirm&&price.value.trim()!==""&&minor===null?"Escribe un precio con hasta dos decimales.":"");
     for(const button of steps){
       const positive=button.dataset.delta==="1";
       if(button.dataset.step==="quantity")button.disabled=!confirm||(!valid&&qty.value!=="")||(positive?valid&&number>=requested:!valid||number<=1);
       else button.disabled=!confirm||(minor===null&&price.value.trim()!=="")||(positive?minor!==null&&minor>=priceMax:minor===null||minor<=0);
     }
     remaining.textContent=confirm&&valid?"Solicitadas: "+requested+" · Confirmadas: "+number+" · Pendientes de confirmar: "+(requested-number):availability.value==="unavailable"?"Solicitadas: "+requested+" · Disponibles: 0":"Solicitadas: "+requested+" · Cantidad por confirmar";
     if(template)for(const option of template.options){if(option.value==="partial")option.disabled=!confirm||!valid||number>=requested;else if(option.value==="unavailable")option.disabled=availability.value!=="unavailable";else if(option.value==="date")option.disabled=confirm&&date.value!=="";}
   }
   form.addEventListener("input",sync);form.addEventListener("change",sync);
   for(const button of steps)button.addEventListener("click",()=>{
      if(button.disabled)return;
      const delta=Number(button.dataset.delta);
      if(button.dataset.step==="quantity"){
        const next=qty.value===""?1:Number(qty.value)+delta;
        if(Number.isSafeInteger(next)&&next>=1&&next<=requested)qty.value=String(next);
      }else{
        const old=cents(price.value),next=old===null?1:old+delta;
        if(next>=0&&next<=999999999)price.value=Math.floor(next/100)+"."+String(next%100).padStart(2,"0");
      }
      sync();
   });
   form.querySelector("[data-clear-ready-date]")?.addEventListener("click",()=>{date.value="";sync()});
   template?.addEventListener("change",()=>{
     const selected=template.value,n=Number(qty.value);
     const choices={consulting:"La disponibilidad de las unidades solicitadas sigue en consulta.",partial:"Podemos confirmar "+n+" de "+requested+" unidades solicitadas. Las restantes siguen por consultar.",unavailable:"Por ahora no hay disponibilidad confirmada para esta solicitud.",date:"La fecha de disponibilidad aún está por confirmar.",other:""};
     if(Object.hasOwn(choices,selected)){message.value=choices[selected];message.focus();}
   });
   sync();
 }

 document.addEventListener("keydown",event=>{if(event.key==="Escape"){expanded(false);menu?.focus()}});
})();
`;
