#!/usr/bin/env bun
/** Static workspace contract checks. Run: bun test services/control-center/workspace.test.ts */
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import {workspaceScript} from "./workspace-script";
const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
const expected: Record<string,string[]> = {
  General:["/","/workspace","/work-queue","/health-desk","/integration-matrix"],
  Comercio:["/orders","/cancellation-reviews","/payments/web-pickup","/customers","/catalog","/credit","/returns","/reports/cash-log"],
  Operaciones:["/inventory-adjustments","/purchases","/fulfillment","/traceability","/quality-control"],
  Proveedores:["/suppliers","/manufacturers","/product-specifications","/production","/landed-cost","/vendor-review","/sourcing","/supplier-evaluations"],
  Inteligencia:["/product-intelligence","/assortment-decisions","/economic-readiness"],
};
test("workspace exposes every documented module as a navigation link",()=>{
  const nav=source.split('<nav id="ws-nav">')[1]?.split("</nav>")[0];
  expect(nav).toBeDefined();
  for (const [group,paths] of Object.entries(expected)) {
    for (const path of paths) expect(nav).toContain('href="'+path+'"');
  }
  expect((nav?.match(/class="ws-link"/g)||[]).length).toBe(Object.values(expected).flat().length);
  expect(nav).toContain("cashLogLink(session)?");
  expect(nav).toContain("webCashLink(session)?");
  expect(nav).toContain("cancelReviewLink(session)?");
});
test("workspace has responsive navigation and accessible controls",()=>{
  expect(source).toContain('@media(max-width:850px)');
  expect(source).toContain('aria-controls="ws-side"');
  expect(source).toContain('aria-expanded="false"');
  expect(source).toContain('aria-label="Buscar módulo"');
  expect(workspaceScript).toContain('event.key==="Escape"');
  expect(source).toContain('<script src="/assets/workspace.js" defer></script>');
  expect(source).toContain("script-src 'self';");
  expect(source).not.toContain('onclick="const side=document.getElementById');
  expect(source).not.toContain('oninput="const q=this.value');
  expect(workspaceScript).toContain('menu?.addEventListener("click"');
  expect(source).toContain(".ws-link[hidden],.ws-group[hidden]{display:none!important}");
  expect(source).toContain(".ws-link:focus-visible");
});
test("keyboard users can skip navigation",()=>{
  expect(source).toContain('<a class="ws-skip" href="#main-content">Saltar al contenido</a>');
  expect(source).toContain('<main class="wrap" id="main-content">');
  expect(source).toContain(".ws-skip:focus{top:8px}");
});
test("module search announces results and opens navigation on mobile",()=>{
  expect(source).toContain('id="ws-search-status" role="status" aria-live="polite"');
  expect(source).toContain('aria-controls="ws-nav"');
  expect(workspaceScript).toContain(String.raw`No se encontraron m\u00F3dulos`);
  expect(workspaceScript).toContain(String.raw`count+" m\u00F3dulos encontrados"`);
  expect(workspaceScript).toContain("if(q&&innerWidth<=850)");
  expect(workspaceScript).toContain('search?.addEventListener("input"');
});
test("logout remains a CSRF-protected POST",()=>{
  expect(source).toContain('method="post" action="/logout"');
  expect(source).toContain('name="csrf" value="${esc(session.csrf)}"');
});
