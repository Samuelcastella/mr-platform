import { describe,expect,test } from "bun:test";
import { isStartupRetryable,readConnection,safeDbCode,sharedProbe,startupBudget,waitForDatabase } from "../startup-readiness";
const err=(code:string)=>Object.assign(new Error("do not log secret data"),{code});
describe("startup readiness",()=>{
 test("only transient connection failures retry; authentication, schema and invalid config stop",()=>{
  expect(isStartupRetryable(err("ERR_POSTGRES_CONNECTION_CLOSED"))).toBe(true);
  expect(isStartupRetryable({errno:"57P03",code:"ERR_POSTGRES_SERVER_ERROR"})).toBe(true);
  expect(isStartupRetryable({errno:"28P01",code:"ERR_POSTGRES_SERVER_ERROR"})).toBe(false);
  expect(isStartupRetryable({errno:"3D000"})).toBe(false);
  expect(isStartupRetryable(err("MR_DB_CONFIG_INVALID"))).toBe(false);
  expect(safeDbCode({code:"postgres://private@host"})).toBe("UNKNOWN_DB_ERROR");
 });
 test("explicit database config, valid port and bounded budget",()=>{
  expect(()=>readConnection({})).toThrow();
  expect(()=>readConnection({PGHOST:"127.0.0.1",PGUSER:"demo",PGDATABASE:"demo",PGPASSWORD:"",PGPORT:"NaN"})).toThrow();
  expect(readConnection({PGHOST:"127.0.0.1",PGUSER:"demo",PGDATABASE:"demo",PGPASSWORD:"",PGPORT:"5555"}).port).toBe(5555);
  expect(()=>startupBudget({MR_DB_STARTUP_TIMEOUT_MS:"999999"})).toThrow();
  expect(startupBudget({})).toBe(45000);
 });
 test("recovery repeats only the probe",async()=>{
  let attempts=0;const retries:string[]=[];
  const result=await waitForDatabase(async()=>{if(++attempts<3)throw err("ECONNREFUSED");return true;},{budgetMs:1000,retryMs:5,onRetry:(code)=>retries.push(code)});
  expect(result).toBe(3);expect(retries).toEqual(["ECONNREFUSED","ECONNREFUSED"]);
 });
 test("permanent denial fails without retry",async()=>{
  let attempts=0;await expect(waitForDatabase(async()=>{attempts++;throw {errno:"28P01"}},{budgetMs:1000,retryMs:5})).rejects.toEqual({errno:"28P01"});
  expect(attempts).toBe(1);
 });
 test("temporary failure is bounded; each probe deadline is limited",async()=>{
  const start=performance.now();let attempts=0;
  await expect(waitForDatabase(async(ms)=>{expect(ms).toBeLessThanOrEqual(10);attempts++;throw err("ECONNREFUSED")},{budgetMs:40,attemptMs:10,retryMs:5})).rejects.toMatchObject({code:"MR_DB_STARTUP_DEADLINE"});
  expect(attempts).toBeGreaterThan(1);expect(performance.now()-start).toBeLessThan(200);
 });
 test("concurrent health requests share one read-only probe",async()=>{
  let calls=0;const check=sharedProbe(async()=>{calls++;await Bun.sleep(10);return "ready"});
  expect(await Promise.all([check(),check(),check()])).toEqual(["ready","ready","ready"]);expect(calls).toBe(1);await check();expect(calls).toBe(2);
 });
});
