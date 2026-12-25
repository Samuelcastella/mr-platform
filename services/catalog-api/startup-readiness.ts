import { SQL } from "bun";
export type DbConnection = { hostname:string; port:number; username:string; password:string; database:string; tls:false };
const RETRYABLE = new Set(["ECONNREFUSED","ECONNRESET","ETIMEDOUT","EHOSTUNREACH","ENETUNREACH","EAI_AGAIN","ERR_POSTGRES_CONNECTION_CLOSED","ERR_POSTGRES_CONNECTION_REFUSED","ERR_POSTGRES_CONNECTION_TIMEOUT","ERR_POSTGRES_CONNECTION_FAILED","ERR_POSTGRES_IDLE_TIMEOUT","ERR_POSTGRES_QUERY_CANCELLED","MR_DB_PROBE_TIMEOUT","57P03","57P01","08000","08001","08003","08006","53300"]);
export function safeDbCode(error:unknown):string{
  const e=error as any;
  for(const candidate of [e?.errno,e?.code]){
    if(typeof candidate==="string"&&/^[A-Z0-9_]{2,64}$/.test(candidate))return candidate;
  }
  return "UNKNOWN_DB_ERROR";
}
export function isStartupRetryable(error:unknown){return RETRYABLE.has(safeDbCode(error));}
export function readConnection(env:Record<string,string|undefined>):DbConnection{
  const hostname=env.PGHOST,username=env.PGUSER,password=env.PGPASSWORD,database=env.PGDATABASE;
  const port=Number(env.PGPORT||5432);
  if(!hostname||!username||password===undefined||!database||!Number.isInteger(port)||port<1||port>65535)throw Object.assign(new Error("Database configuration missing or invalid"),{code:"MR_DB_CONFIG_INVALID"});
  return {hostname,username,password,database,port,tls:false};
}
export function startupBudget(env:Record<string,string|undefined>){
  const n=Number(env.MR_DB_STARTUP_TIMEOUT_MS||45000);
  if(!Number.isInteger(n)||n<5000||n>120000)throw Object.assign(new Error("Invalid database startup timeout"),{code:"MR_DB_CONFIG_INVALID"});
  return n;
}
// Probe only on its own tiny pool: no writes, no query cancellation on the commercial pool.
export async function probeDatabase(config:DbConnection,timeoutMs:number){
  const pool = new SQL({...config,adapter:"postgres",max:1,connectionTimeout:Math.max(1,Math.ceil(timeoutMs/1000))});
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    const query=pool`SELECT NOW() AS db_time`;
    const rows=await Promise.race([
      Promise.resolve(query),
      new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(new Error("Database probe timeout"),{code:"MR_DB_PROBE_TIMEOUT"})),timeoutMs)})
    ]);
    if(!rows[0]?.db_time)throw Object.assign(new Error("Database probe failed"),{code:"UNKNOWN_DB_ERROR"});
    return rows[0].db_time;
  }finally{
    if(timer)clearTimeout(timer);
    try{await pool.close({timeout:0})}catch{} // discard this probe connection only
  }
}
export async function waitForDatabase(
  probe:(timeoutMs:number)=>Promise<unknown>,
  options:{budgetMs:number;attemptMs?:number;retryMs?:number;onRetry?:(code:string,attempt:number)=>void}
){
  const deadline=performance.now()+options.budgetMs;
  let attempts=0;
  while(performance.now()<deadline){
    const remaining=Math.max(1,Math.floor(deadline-performance.now()));
    attempts++;
    try{await probe(Math.min(options.attemptMs??2000,remaining));return attempts;}
    catch(error){
      if(!isStartupRetryable(error))throw error;
      options.onRetry?.(safeDbCode(error),attempts);
      const pause=Math.min(options.retryMs??500,Math.max(0,deadline-performance.now()));
      if(pause>0)await Bun.sleep(pause);
    }
  }
  throw Object.assign(new Error("Database startup deadline exceeded"),{code:"MR_DB_STARTUP_DEADLINE"});
}
export function sharedProbe(probe:()=>Promise<unknown>){
  let active:Promise<unknown>|null=null;
  return ()=>active??(active=Promise.resolve().then(probe).finally(()=>{active=null;}));
}
