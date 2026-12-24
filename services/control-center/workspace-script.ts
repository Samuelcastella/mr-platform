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
 document.addEventListener("keydown",event=>{if(event.key==="Escape"){expanded(false);menu?.focus()}});
})();
`;
