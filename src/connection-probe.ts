// Portable server-side probe; no account identity, response body or credentials returned.
export type ConnectionStatus={connected:true}|{connected:false;reason:'not_configured'|'authentication_failed'|'rate_limited'|'provider_unavailable'|'invalid_response'};
const ENDPOINT='https://secure.splitwise.com/api/v3.0/get_current_user';
export async function probeSplitwise(key:string|undefined,request:typeof fetch=fetch):Promise<ConnectionStatus>{
  if(!key||!key.trim())return {connected:false,reason:'not_configured'};
  try{
    const response=await request(ENDPOINT,{method:'GET',headers:{Authorization:'Bearer '+key,Accept:'application/json'},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
    if(!response.ok){await response.body?.cancel();return {connected:false,reason:response.status===401||response.status===403?'authentication_failed':response.status===429?'rate_limited':'provider_unavailable'};}
    const reader=response.body?.getReader();if(!reader)return {connected:false,reason:'invalid_response'};
    const decoder=new TextDecoder();let data='',size=0;
    try{
      while(true){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.byteLength;if(size>65536){await reader.cancel();return {connected:false,reason:'invalid_response'};}data+=decoder.decode(chunk.value,{stream:true});}
      data+=decoder.decode();
      const parsed=JSON.parse(data);
      return Number.isSafeInteger(parsed?.user?.id)&&parsed.user.id>0&&!parsed.errors?.length&&!Object.keys(parsed.errors??{}).length?{connected:true}:{connected:false,reason:'invalid_response'};
    }catch{return {connected:false,reason:'invalid_response'};}finally{reader.releaseLock();}
  }catch{return {connected:false,reason:'provider_unavailable'};}
}
