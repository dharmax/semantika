/**
 * Responsibility: Validate and populate declared entity and predicate fields.
 * Scope: Synchronous structural Zod/Joi validators and literal/computed defaults; no dependency on a validator runtime.
 */
import {LoggedException} from "./logged-exception.js";

type Validation={ok:true;value:unknown}|{ok:false;error:unknown}
type JoiLike={validate:(value:unknown)=>{error?:unknown;value:unknown}}
type ZodLike={safeParse:(value:unknown)=>{success:true;data:unknown}|{success:false;error:unknown}}
function validator(entry:unknown):((input:unknown)=>Validation)|undefined{
    if(!entry||typeof entry!=="object")return
    if("safeParse" in entry&&typeof entry.safeParse==="function"){
        const schema=entry as ZodLike
        return input=>{
            const result=schema.safeParse(input)
            return result.success===true?{ok:true,value:result.data}:{ok:false,error:result.error}
        }
    }
    if("validate" in entry&&typeof entry.validate==="function"){
        const schema=entry as JoiLike
        return input=>{
            const result=schema.validate(input)
            return result.error?{ok:false,error:result.error}:{ok:true,value:result.value}
        }
    }
}

/** A field can be a synchronous schema, a literal default, a computed default, or unvalidated (null/undefined). */
export type EntityTemplate=Record<string,unknown>

export function processTemplate(template:EntityTemplate|undefined,givenFields:Object,superSetAllowed:boolean,strict:boolean,
    entityType:string,update=false){
    if(!template)return givenFields
    const fields:Record<string,unknown>={}
    const templateKeys=new Set(Object.keys(template))
    function validated(name:string,input:unknown,parse:(input:unknown)=>Validation){
        const result=parse(input)
        if(result.ok===false)throw new LoggedException(`Missing or invalid field '${name}' in ${entityType}: ${result.error}`)
        return result.value
    }
    for(const [name,input] of Object.entries(givenFields)){
        if(templateKeys.has(name)){
            const parse=validator(template[name])
            // On insertion, undefined is handled exactly once by the default/required pass.
            if(input===undefined&&!update)continue
            fields[name]=parse?validated(name,input,parse):input
        }else{
            if(superSetAllowed&&!strict){fields[name]=input;continue}
            if(!strict)throw new LoggedException(`Writing a field ${name} that is not within the template of ${entityType}`)
            console.warn(`Writing a field ${name} that is not within the template of ${entityType}`)
        }
    }
    if(!update)for(const [name,entry] of Object.entries(template)){
        if(Object.prototype.hasOwnProperty.call(givenFields,name)&&(givenFields as Record<string,unknown>)[name]!==undefined||entry==null)continue
        const parse=validator(entry)
        const value=parse?validated(name,undefined,parse):typeof entry==="function"?entry(givenFields):entry
        if(value!==undefined)fields[name]=value
    }
    return fields
}
