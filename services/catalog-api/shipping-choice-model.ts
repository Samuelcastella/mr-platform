/** Isolated M04/P2 DEMO foundation. No HTTP routes, checkout or database effects. */
export type ServiceLevel = "CONSOLIDATED" | "STANDARD" | "EXPRESS";
export type FulfillmentModality = "LOCAL_DELIVERY" | "COURIER";
export type QuoteCurrency = "HNL" | "USD";
export type ExactShippingScope = Readonly<{
  inquiryId: string; originLocationId: number; destinationScopeId: string; destinationRevision: number;
  countryCode: string; departmentCode: string; municipalityCode: string; parcelProfileFingerprint: string;
}>;
type TimeRange = Readonly<{minMinutes: number; maxMinutes: number}>;
export type VerifiedShippingOptionInput = Readonly<{
  optionId: string; optionVersion: number; verifiedScope: ExactShippingScope; serviceLevel: ServiceLevel;
  fulfillmentModality: FulfillmentModality; carrierId: string; carrierName: string; carrierServiceId: string;
  carrierServiceName: string; policyVersion: string; verificationReference: string; verifiedByOperatorId: number;
  verifiedAt: string; validFrom: string; validUntil: string; shippingMinor: number; currency: QuoteCurrency;
  shippingCostCoverage: "VERIFIED_COMPLETE_SHIPPING_CHARGE"; distanceMeters: number|null;
  estimateBasis: "ELAPSED_MINUTES"; preparation: TimeRange; transit: TimeRange; consolidationCutoffAt: string|null;
}>;
export type QuoteSetInput = Readonly<{
  quoteSetId: string; revision: number; issuedAt: string; scope: ExactShippingScope;
  options: readonly VerifiedShippingOptionInput[];
}>;
type VerifiedShippingOption = VerifiedShippingOptionInput & Readonly<{fingerprint: string}>;
export type VerifiedQuoteSet = Omit<QuoteSetInput,"options"> & Readonly<{options: readonly VerifiedShippingOption[]; fingerprint:string}>;
const MINUTE=60000;
const MAX_ELAPSED_MINUTES=525600; // explicit model bound, not an SLA or inferred schedule
const methodSet=new Set(["CONSOLIDATED","STANDARD","EXPRESS"]);
const modalities=new Set(["LOCAL_DELIVERY","COURIER"]);
const currencies=new Set(["HNL","USD"]);
function fail(code:string):never {throw new RangeError(code)}
function object(v:unknown) {if(!v||typeof v!=="object"||Array.isArray(v))fail("invalid_object");return v as Record<string,unknown>}
function id(v:unknown,code:string) {if(typeof v!=="string"||!/^[-A-Za-z0-9_.:]{1,128}$/.test(v))fail(code);return v}
function label(v:unknown,code:string) {if(typeof v!=="string"||!v||v!==v.trim()||v.length>160||/[\u0000-\u001f\u007f]/.test(v))fail(code);return v}
function integer(v:unknown,code:string,min=0,max=Number.MAX_SAFE_INTEGER) {if(typeof v!=="number"||!Number.isSafeInteger(v)||v<min||v>max)fail(code);return v}
function instant(v:unknown,code:string) {if(typeof v!=="string"||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v))fail(code);const n=Date.parse(v);if(!Number.isFinite(n)||new Date(n).toISOString()!==v)fail(code);return n}
const atIso=(n:number)=>{if(!Number.isSafeInteger(n)||Math.abs(n)>8640000000000000)fail("estimate_overflow");const result=new Date(n).toISOString();if(result.length!==24)fail("estimate_overflow");return result};
const digest=(v:unknown)=>new Bun.CryptoHasher("sha256").update(JSON.stringify(v)).digest("hex");
function scopeOf(raw:unknown):ExactShippingScope {
  const s=object(raw);
  if(typeof s.countryCode!=="string"||!(/^[A-Z]{2}$/).test(s.countryCode))fail("invalid_country");
  if(typeof s.parcelProfileFingerprint!=="string"||!(/^[a-f0-9]{64}$/).test(s.parcelProfileFingerprint))fail("invalid_parcel_fingerprint");
  return Object.freeze({inquiryId:id(s.inquiryId,"invalid_inquiry"),originLocationId:integer(s.originLocationId,"invalid_origin",1),destinationScopeId:id(s.destinationScopeId,"invalid_destination_scope"),destinationRevision:integer(s.destinationRevision,"invalid_destination_revision",1),countryCode:s.countryCode,departmentCode:id(s.departmentCode,"invalid_department"),municipalityCode:id(s.municipalityCode,"invalid_municipality"),parcelProfileFingerprint:s.parcelProfileFingerprint});
}
function sameScope(a:ExactShippingScope,b:ExactShippingScope){return JSON.stringify(a)===JSON.stringify(b)}
function timeRange(raw:unknown,code:string):TimeRange {const o=object(raw),minMinutes=integer(o.minMinutes,code,0,MAX_ELAPSED_MINUTES),maxMinutes=integer(o.maxMinutes,code,0,MAX_ELAPSED_MINUTES);if(maxMinutes<minMinutes)fail(code);return Object.freeze({minMinutes,maxMinutes})}
function optionOf(raw:unknown,scope:ExactShippingScope,issuedAt:number):VerifiedShippingOption {
  const o=object(raw),verifiedScope=scopeOf(o.verifiedScope);
  if(!sameScope(scope,verifiedScope))fail("quote_scope_mismatch");
  const serviceLevel=o.serviceLevel as ServiceLevel,fulfillmentModality=o.fulfillmentModality as FulfillmentModality,currency=o.currency as QuoteCurrency;
  if(!methodSet.has(serviceLevel))fail("invalid_service_level");
  if(!modalities.has(fulfillmentModality))fail("invalid_modality");
  if(!currencies.has(currency))fail("unsupported_currency");
  if(o.shippingCostCoverage!=="VERIFIED_COMPLETE_SHIPPING_CHARGE")fail("unverified_shipping_cost");
  if(o.estimateBasis!=="ELAPSED_MINUTES")fail("unsupported_estimate_basis");
  const verifiedAt=instant(o.verifiedAt,"invalid_verification_time"),validFrom=instant(o.validFrom,"invalid_valid_from"),validUntil=instant(o.validUntil,"invalid_valid_until");
  if(verifiedAt>issuedAt||validFrom>=validUntil||issuedAt>=validUntil)fail("invalid_validity");
  let consolidationCutoffAt:string|null=null;
  if(serviceLevel==="CONSOLIDATED") {
    const cutoff=instant(o.consolidationCutoffAt,"consolidation_cutoff_required");
    if(cutoff<validUntil||cutoff<=issuedAt)fail("invalid_consolidation_cutoff");
    consolidationCutoffAt=atIso(cutoff);
  } else if(o.consolidationCutoffAt!==null)fail("unexpected_consolidation_cutoff");
  const option:VerifiedShippingOptionInput={optionId:id(o.optionId,"invalid_option_id"),optionVersion:integer(o.optionVersion,"invalid_option_version",1),verifiedScope,serviceLevel,fulfillmentModality,carrierId:id(o.carrierId,"carrier_required"),carrierName:label(o.carrierName,"carrier_required"),carrierServiceId:id(o.carrierServiceId,"service_required"),carrierServiceName:label(o.carrierServiceName,"service_required"),policyVersion:id(o.policyVersion,"policy_version_required"),verificationReference:id(o.verificationReference,"verification_required"),verifiedByOperatorId:integer(o.verifiedByOperatorId,"invalid_verifier",1),verifiedAt:atIso(verifiedAt),validFrom:atIso(validFrom),validUntil:atIso(validUntil),shippingMinor:integer(o.shippingMinor,"invalid_shipping_minor"),currency,shippingCostCoverage:"VERIFIED_COMPLETE_SHIPPING_CHARGE",distanceMeters:o.distanceMeters===null?null:integer(o.distanceMeters,"invalid_distance"),estimateBasis:"ELAPSED_MINUTES",preparation:timeRange(o.preparation,"invalid_preparation"),transit:timeRange(o.transit,"invalid_transit"),consolidationCutoffAt};
  // Check estimates fit the representable timestamp range before publication of any option.
  atIso((consolidationCutoffAt?Date.parse(consolidationCutoffAt):validUntil)+(option.preparation.maxMinutes+option.transit.maxMinutes)*MINUTE);
  return Object.freeze({...option,fingerprint:digest(option)});
}
/** Call with a server-owned, operator-verified quote input (never raw customer body). */
export function buildVerifiedQuoteSet(raw:unknown):VerifiedQuoteSet {
  const o=object(raw),scope=scopeOf(o.scope),issuedAt=instant(o.issuedAt,"invalid_issued_at");
  if(!Array.isArray(o.options)||o.options.length>30)fail("invalid_options");
  const ids=new Set<string>();
  const options=o.options.map(x=>{const v=optionOf(x,scope,issuedAt);if(ids.has(v.optionId))fail("duplicate_option");ids.add(v.optionId);return v});
  const canonical={quoteSetId:id(o.quoteSetId,"invalid_quote_set"),revision:integer(o.revision,"invalid_revision",1),issuedAt:atIso(issuedAt),scope,options:Object.freeze(options)};
  return Object.freeze({...canonical,fingerprint:digest(canonical)});
}
/** Rebuild canonical data before use; only persisted authoritative input establishes provenance. */
function validateSet(set:VerifiedQuoteSet){const canonical=buildVerifiedQuoteSet(set);if(canonical.fingerprint!==set.fingerprint)fail("quote_content_mismatch");return canonical}
function publicOption(option:VerifiedShippingOption,at:number){
  const anchor=option.consolidationCutoffAt?Date.parse(option.consolidationCutoffAt):at;
  const waitMs=anchor-at;
  const minMinutes=option.preparation.minMinutes+option.transit.minMinutes;
  const maxMinutes=option.preparation.maxMinutes+option.transit.maxMinutes;
  return Object.freeze({optionId:option.optionId,optionVersion:option.optionVersion,optionFingerprint:option.fingerprint,serviceLevel:option.serviceLevel,fulfillmentModality:option.fulfillmentModality,carrierId:option.carrierId,carrierName:option.carrierName,carrierServiceId:option.carrierServiceId,carrierServiceName:option.carrierServiceName,policyVersion:option.policyVersion,shippingMinor:option.shippingMinor,currency:option.currency,distanceMeters:option.distanceMeters,validFrom:option.validFrom,validUntil:option.validUntil,consolidationCutoffAt:option.consolidationCutoffAt,waitUntilPreparationMs:waitMs,preparation:option.preparation,transit:option.transit,estimatedTotalMinMs:waitMs+minMinutes*MINUTE,estimatedTotalMaxMs:waitMs+maxMinutes*MINUTE,estimatedArrivalEarliest:atIso(anchor+minMinutes*MINUTE),estimatedArrivalLatest:atIso(anchor+maxMinutes*MINUTE)});
}
export type ShippingComparison=ReturnType<typeof compareShippingChoices>;
export function compareShippingChoices(quoteSet:VerifiedQuoteSet,expectedScope:ExactShippingScope,serverNow:string){
  const current=validateSet(quoteSet),scope=scopeOf(expectedScope),now=instant(serverNow,"invalid_server_time");
  if(!sameScope(current.scope,scope))fail("quote_scope_mismatch");
  if(now<Date.parse(current.issuedAt))fail("quote_not_issued");
  const available:ReturnType<typeof publicOption>[]=[];const unavailable:{optionId:string;reason:"EXPIRED"|"NOT_YET_VALID"}[]=[];
  for(const option of current.options){if(now>=Date.parse(option.validUntil)){unavailable.push(Object.freeze({optionId:option.optionId,reason:"EXPIRED"}));continue}if(now<Date.parse(option.validFrom)){unavailable.push(Object.freeze({optionId:option.optionId,reason:"NOT_YET_VALID"}));continue}available.push(publicOption(option,now))}
  // Separate currency groups; no cross-currency ranking or implied best option.
  const groups=Object.freeze([...new Set(available.map(o=>o.currency))].sort().map(currency=>Object.freeze({currency,options:Object.freeze(available.filter(o=>o.currency===currency))})));
  const content={quoteSetId:current.quoteSetId,revision:current.revision,quoteFingerprint:current.fingerprint,reviewedAt:atIso(now),quoteRequired:available.length===0,groups,unavailable:Object.freeze(unavailable)};
  return Object.freeze({...content,reviewFingerprint:digest(content)});
}
/** Pure customer-intent snapshot; caller must load latest authoritative set, scope and reviewed snapshot. */
export function selectShippingChoice(currentSet:VerifiedQuoteSet,expectedScope:ExactShippingScope,review:ShippingComparison,rawChoice:unknown,serverNow:string){
  const current=validateSet(currentSet),choice=object(rawChoice),selectedAt=instant(serverNow,"invalid_server_time");
  if(choice.confirmed!==true)fail("explicit_confirmation_required");
  if(choice.quoteSetId!==current.quoteSetId||choice.revision!==current.revision||choice.quoteFingerprint!==current.fingerprint)fail("stale_quote_set");
  const reviewed=compareShippingChoices(current,expectedScope,review.reviewedAt);
  if(selectedAt<Date.parse(reviewed.reviewedAt)||review.reviewFingerprint!==reviewed.reviewFingerprint||choice.reviewFingerprint!==reviewed.reviewFingerprint)fail("stale_comparison");
  const shown=reviewed.groups.flatMap(g=>g.options).find(o=>o.optionId===choice.optionId);
  if(!shown||shown.optionVersion!==choice.optionVersion||shown.optionFingerprint!==choice.optionFingerprint)fail("unreviewed_option");
  const now=compareShippingChoices(current,expectedScope,serverNow);
  const selected=now.groups.flatMap(g=>g.options).find(o=>o.optionId===shown.optionId);
  if(!selected)fail("option_no_longer_available");
  return Object.freeze({kind:"SHIPPING_PREFERENCE_ONLY" as const,quoteSetId:current.quoteSetId,revision:current.revision,quoteFingerprint:current.fingerprint,scope:current.scope,reviewFingerprint:reviewed.reviewFingerprint,reviewedAt:reviewed.reviewedAt,selectedAt:atIso(selectedAt),reviewedOption:shown,selectedOption:selected,operatorVerification:current.options.find(o=>o.optionId===shown.optionId)!.fingerprint,createsOrder:false,createsCharge:false,reservesStock:false,booksCarrier:false});
}
