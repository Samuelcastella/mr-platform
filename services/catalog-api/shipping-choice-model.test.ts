import {describe, expect, test} from "bun:test";
import {buildVerifiedQuoteSet,compareShippingChoices,selectShippingChoice,type ExactShippingScope,type QuoteSetInput,type VerifiedShippingOptionInput} from "./shipping-choice-model";

const NOW="2030-01-15T10:00:00.000Z", LATER="2030-01-15T10:30:00.000Z", CUTOFF="2030-01-15T12:00:00.000Z";
const scope:ExactShippingScope={inquiryId:"DEMO-INQUIRY",originLocationId:1,destinationScopeId:"DEMO-DEST-OPAQUE",destinationRevision:2,countryCode:"HN",departmentCode:"DEMO-DEPT",municipalityCode:"DEMO-MUNI",parcelProfileFingerprint:"a".repeat(64)};
const baseOption:VerifiedShippingOptionInput={optionId:"standard",optionVersion:1,verifiedScope:scope,serviceLevel:"STANDARD",fulfillmentModality:"COURIER",carrierId:"DEMO-CARRIER-A",carrierName:"DEMO transportista A",carrierServiceId:"DEMO-SERVICE-1",carrierServiceName:"DEMO Estándar",policyVersion:"DEMO-policy-1",verificationReference:"DEMO-VERIFICATION-REF",verifiedByOperatorId:100,verifiedAt:"2030-01-15T09:00:00.000Z",validFrom:"2030-01-15T09:00:00.000Z",validUntil:"2030-01-15T18:00:00.000Z",shippingMinor:8500,currency:"HNL",shippingCostCoverage:"VERIFIED_COMPLETE_SHIPPING_CHARGE",distanceMeters:null,estimateBasis:"ELAPSED_MINUTES",preparation:{minMinutes:30,maxMinutes:60},transit:{minMinutes:120,maxMinutes:180},consolidationCutoffAt:null};
const consolidated:VerifiedShippingOptionInput={...baseOption,optionId:"consolidated",serviceLevel:"CONSOLIDATED",carrierServiceId:"DEMO-SERVICE-2",carrierServiceName:"DEMO Consolidada",shippingMinor:6200,consolidationCutoffAt:CUTOFF,validUntil:CUTOFF,preparation:{minMinutes:45,maxMinutes:90},transit:{minMinutes:180,maxMinutes:240},distanceMeters:12345};
const express:VerifiedShippingOptionInput={...baseOption,optionId:"express",serviceLevel:"EXPRESS",carrierId:"DEMO-CARRIER-B",carrierName:"DEMO transportista B",carrierServiceId:"DEMO-SERVICE-3",carrierServiceName:"DEMO Exprés",fulfillmentModality:"LOCAL_DELIVERY",shippingMinor:900,currency:"USD",preparation:{minMinutes:15,maxMinutes:25},transit:{minMinutes:40,maxMinutes:60}};
const input:QuoteSetInput={quoteSetId:"DEMO-SET",revision:3,issuedAt:NOW,scope,options:[consolidated,baseOption,express]};
const make=()=>buildVerifiedQuoteSet(structuredClone(input));
function one(overrides:Record<string,unknown>){return buildVerifiedQuoteSet({...input,options:[{...baseOption,...overrides}]})}
function choice(set:ReturnType<typeof make>,review:ReturnType<typeof compareShippingChoices>,optionId="consolidated"){
 const option=review.groups.flatMap(g=>g.options).find(o=>o.optionId===optionId)!;
 return {confirmed:true,quoteSetId:set.quoteSetId,revision:set.revision,quoteFingerprint:set.fingerprint,reviewFingerprint:review.reviewFingerprint,optionId,optionVersion:option.optionVersion,optionFingerprint:option.optionFingerprint};
}

describe("M04 verified shipping choice DEMO foundation",()=>{
 test("three verified levels, same scope, separate currencies without ranking",()=>{
  const set=make(),r=compareShippingChoices(set,scope,NOW);
  expect(r.quoteRequired).toBe(false);expect(r.groups.map(g=>g.currency)).toEqual(["HNL","USD"]);
  expect(r.groups[0].options.map(o=>o.serviceLevel)).toEqual(["CONSOLIDATED","STANDARD"]);
  expect(r.groups[1].options.map(o=>o.serviceLevel)).toEqual(["EXPRESS"]);
  expect(r.groups[1].options[0].shippingMinor).toBe(900);expect(r.groups[0].options[0].shippingMinor).toBe(6200);
  expect(JSON.stringify(r)).not.toContain("DEMO-VERIFICATION-REF");expect(JSON.stringify(r)).not.toContain("verifiedByOperatorId");
 });
 test("consolidated includes wait to cutoff, prep and transit; standard shows no consolidation wait",()=>{
  const r=compareShippingChoices(make(),scope,NOW),[c,s]=r.groups[0].options;
  expect(c.waitUntilPreparationMs).toBe(120*60000);
  expect(c.estimatedTotalMinMs).toBe((120+45+180)*60000);expect(c.estimatedTotalMaxMs).toBe((120+90+240)*60000);
  expect(c.estimatedArrivalEarliest).toBe("2030-01-15T15:45:00.000Z");expect(c.estimatedArrivalLatest).toBe("2030-01-15T17:30:00.000Z");
  expect(c.distanceMeters).toBe(12345);expect(s.distanceMeters).toBeNull();expect(s.waitUntilPreparationMs).toBe(0);expect(s.estimatedArrivalEarliest).toBe("2030-01-15T12:30:00.000Z");
 });
 test("does not infer express superiority or consolidation discount",()=>{
  const set=buildVerifiedQuoteSet({...input,options:[{...express,currency:"HNL",shippingMinor:300,preparation:{minMinutes:500,maxMinutes:600}}, {...consolidated,shippingMinor:10000},baseOption]});
  const r=compareShippingChoices(set,scope,NOW);expect(r.groups[0].options.map(o=>o.optionId)).toEqual(["express","consolidated","standard"]);expect(r.groups[0].options[0].estimatedTotalMinMs).toBeGreaterThan(r.groups[0].options[2].estimatedTotalMinMs);
 });
 test("explicit zero accepted; blank, boolean, unsafe and negative amounts rejected",()=>{
  expect(one({shippingMinor:0}).options[0].shippingMinor).toBe(0);
  for(const shippingMinor of [null,undefined,"",false,true,"8500",-1,0.1,Number.MAX_SAFE_INTEGER+1,NaN])expect(()=>one({shippingMinor})).toThrow("invalid_shipping_minor");
 });
 test("scope binds inquiry, origin, destination revision/ID, geography and parcel profile exactly",()=>{
  const set=make();for(const altered of [{inquiryId:"OTHER"},{originLocationId:2},{destinationScopeId:"OTHER"},{destinationRevision:3},{countryCode:"US"},{departmentCode:"OTHER"},{municipalityCode:"OTHER"},{parcelProfileFingerprint:"b".repeat(64)}]){
   expect(()=>one({verifiedScope:{...scope,...altered}})).toThrow("quote_scope_mismatch");
   expect(()=>compareShippingChoices(set,{...scope,...altered},NOW)).toThrow("quote_scope_mismatch");
  }
 });
 test("requires verified evidence, provider, service, policy and operator; no default guesses",()=>{
  for(const [field,value,code] of [["verificationReference","","verification_required"],["carrierId",null,"carrier_required"],["carrierName"," ","carrier_required"],["carrierServiceId",null,"service_required"],["carrierServiceName","","service_required"],["policyVersion",null,"policy_version_required"],["verifiedByOperatorId",0,"invalid_verifier"],["shippingCostCoverage",null,"unverified_shipping_cost"],["estimateBasis","BUSINESS_DAYS","unsupported_estimate_basis"],["currency","EUR","unsupported_currency"],["serviceLevel","FREE","invalid_service_level"],["fulfillmentModality","STORE_PICKUP","invalid_modality"],["distanceMeters",undefined,"invalid_distance"],["distanceMeters",-2,"invalid_distance"]] as const)expect(()=>one({[field]:value})).toThrow(code);
 });
 test("requires exact UTC timestamps and explicitly bounded preparation/transit estimates",()=>{
  for(const [field,value,code] of [["verifiedAt","2030-01-15","invalid_verification_time"],["verifiedAt","2030-01-16T00:00:00.000Z","invalid_validity"],["validFrom","2030-02-30T00:00:00.000Z","invalid_valid_from"],["validUntil",NOW,"invalid_validity"],["preparation",{minMinutes:10,maxMinutes:9},"invalid_preparation"],["transit",{minMinutes:0,maxMinutes:525601},"invalid_transit"],["preparation",{minMinutes:false,maxMinutes:2},"invalid_preparation"]] as const)expect(()=>one({[field]:value})).toThrow(code);
 });
 test("consolidated requires cutoff and exclusive valid-through <= cutoff; others reject cutoff",()=>{
  expect(()=>one({serviceLevel:"CONSOLIDATED"})).toThrow("consolidation_cutoff_required");
  expect(()=>one({serviceLevel:"CONSOLIDATED",consolidationCutoffAt:CUTOFF})).toThrow("invalid_consolidation_cutoff");
  expect(()=>one({consolidationCutoffAt:CUTOFF})).toThrow("unexpected_consolidation_cutoff");
  const r=compareShippingChoices(make(),scope,CUTOFF);expect(r.unavailable).toContainEqual({optionId:"consolidated",reason:"EXPIRED"});expect(r.groups[0].options.length).toBe(1);
 });
 test("invalid/future/empty comparisons never choose or invent options",()=>{
  const future=one({validFrom:LATER});expect(compareShippingChoices(future,scope,NOW)).toMatchObject({quoteRequired:true,groups:[],unavailable:[{optionId:"standard",reason:"NOT_YET_VALID"}]});
  expect(compareShippingChoices(buildVerifiedQuoteSet({...input,options:[]}),scope,NOW)).toMatchObject({quoteRequired:true,groups:[]});
  expect(compareShippingChoices(make(),scope,"2030-01-15T18:00:00.000Z").quoteRequired).toBe(true);
  expect(()=>compareShippingChoices(make(),scope,"2030-01-15T09:59:00.000Z")).toThrow("quote_not_issued");
 });
 test("duplicate IDs and unversioned choices rejected",()=>{
  expect(()=>buildVerifiedQuoteSet({...input,options:[baseOption,{...baseOption,optionVersion:2}]})).toThrow("duplicate_option");
  expect(()=>buildVerifiedQuoteSet({...input,revision:0})).toThrow("invalid_revision");expect(()=>one({optionVersion:0})).toThrow("invalid_option_version");
 });
 test("selection snapshots exact explicit reviewed option; no purchase, charge, booking or reserve",()=>{
  const set=make(),r=compareShippingChoices(set,scope,NOW),s=selectShippingChoice(set,scope,r,choice(set,r),LATER);
  expect(s.kind).toBe("SHIPPING_PREFERENCE_ONLY");expect(s).toMatchObject({createsOrder:false,createsCharge:false,reservesStock:false,booksCarrier:false,selectedAt:LATER,revision:3});
  expect(s.reviewedOption.waitUntilPreparationMs).toBe(120*60000);expect(s.selectedOption.waitUntilPreparationMs).toBe(90*60000);expect(s.selectedOption.estimatedArrivalEarliest).toBe(s.reviewedOption.estimatedArrivalEarliest);expect(s.selectedOption.shippingMinor).toBe(6200);
 });
 test("no implicit choice; rejects stale set, changed quote contents/revision, unreviewed option and expired choice",()=>{
  const set=make(),r=compareShippingChoices(set,scope,NOW),c=choice(set,r);
  expect(()=>selectShippingChoice(set,scope,r,{...c,confirmed:false},NOW)).toThrow("explicit_confirmation_required");
  expect(()=>selectShippingChoice(buildVerifiedQuoteSet({...input,revision:4}),scope,r,c,NOW)).toThrow("stale_quote_set");
  expect(()=>selectShippingChoice(buildVerifiedQuoteSet({...input,options:[{...consolidated,shippingMinor:6800},baseOption,express]}),scope,r,c,NOW)).toThrow("stale_quote_set");
  expect(()=>selectShippingChoice(set,scope,r,{...c,optionVersion:2},NOW)).toThrow("unreviewed_option");
  expect(()=>selectShippingChoice(set,scope,r,{...c,optionId:"unknown"},NOW)).toThrow("unreviewed_option");
  expect(()=>selectShippingChoice(set,scope,{...r,reviewFingerprint:"tampered"},c,NOW)).toThrow("stale_comparison");
  expect(()=>selectShippingChoice(set,scope,r,c,CUTOFF)).toThrow("option_no_longer_available");
 });
 test("selection cannot supply a lower price, currency or different destination and cannot predate review",()=>{
  const set=make(),r=compareShippingChoices(set,scope,LATER),c=choice(set,r);
  expect(()=>selectShippingChoice(set,scope,r,c,NOW)).toThrow("stale_comparison");
  expect(()=>selectShippingChoice(set,{...scope,destinationRevision:9},r,c,LATER)).toThrow("quote_scope_mismatch");
  const s=selectShippingChoice(set,scope,r,{...c,shippingMinor:0,currency:"USD",destinationScopeId:"OTHER"},LATER);
  expect(s.selectedOption.shippingMinor).toBe(6200);expect(s.selectedOption.currency).toBe("HNL");expect(s.scope.destinationScopeId).toBe(scope.destinationScopeId);
 });
 test("rejects estimates exceeding canonical timestamp domain",()=>{
  expect(()=>one({validUntil:"9999-12-31T23:59:00.000Z"})).toThrow("estimate_overflow");
 });
 test("immutable canonical copies and snapshot remain unchanged after modifying source arrays/objects",()=>{
  const draft=structuredClone(input) as any,set=buildVerifiedQuoteSet(draft),r=compareShippingChoices(set,scope,NOW),s=selectShippingChoice(set,scope,r,choice(set,r),NOW);
  draft.options[0].shippingMinor=1;draft.options[0].preparation.minMinutes=1;draft.scope.destinationRevision=999;
  expect(s.selectedOption.shippingMinor).toBe(6200);expect(s.selectedOption.preparation.minMinutes).toBe(45);expect(s.scope.destinationRevision).toBe(2);
  expect(Object.isFrozen(set.options)).toBe(true);expect(Object.isFrozen(set.options[0].preparation)).toBe(true);expect(Object.isFrozen(s.selectedOption)).toBe(true);
  expect(()=>compareShippingChoices({...set,options:[{...set.options[0],shippingMinor:1},...set.options.slice(1)]},scope,NOW)).toThrow("quote_content_mismatch");
 });
});
