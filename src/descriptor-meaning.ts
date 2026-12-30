/** Responsibility: Define and validate optional, descriptive ontology metadata. Scope: Schema meaning only; never validation, inference or access policy. */
export interface LocalizedMeaning {
    label?: string
    aliases?: readonly string[]
    description?: string
}

export interface DescriptorMeaning {
    locales?: Readonly<Record<string,LocalizedMeaning>>
    scope?: string
    examples?: readonly string[]
    antiExamples?: readonly string[]
}

export interface FieldMeaning extends DescriptorMeaning {
    unit?: string
    timeMeaning?: string
}

export interface EntityMeaning extends DescriptorMeaning {
    fields?: Readonly<Record<string,FieldMeaning>>
}

export interface PredicateDirectionMeaning {
    /** Human descriptions of the existing source-to-target and target-to-source relationship. */
    forward?: Readonly<Record<string,string>>
    inverse?: Readonly<Record<string,string>>
    /** Explicitly descriptive; neither flag generates or permits a graph edge. */
    symmetric?: boolean
    transitive?: boolean
}

export interface PredicateMeaning extends DescriptorMeaning {
    payload?: Readonly<Record<string,FieldMeaning>>
    direction?: PredicateDirectionMeaning
}

type Shape = 'descriptor'|'entity'|'predicate'|'field'|'localized'|'direction'
type Rule = 'text'|'texts'|'boolean'|'locales'|'localeTexts'|'fields'|'direction'
const common:Readonly<Record<string,Rule>> = {locales:'locales',scope:'text',examples:'texts',antiExamples:'texts'}
const shapes:Readonly<Record<Shape,Readonly<Record<string,Rule>>>> = {
    descriptor:common,entity:{...common,fields:'fields'},predicate:{...common,payload:'fields',direction:'direction'},
    field:{...common,unit:'text',timeMeaning:'text'},localized:{label:'text',aliases:'texts',description:'text'},
    direction:{forward:'localeTexts',inverse:'localeTexts',symmetric:'boolean',transitive:'boolean'}
}

function entries(value:unknown,path:string):[string,unknown][] {
    if(!value||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))
        throw Error('Expected meaning object at '+path)
    return Object.entries(Object.getOwnPropertyDescriptors(value)).map(([key,descriptor])=>{
        if(!('value' in descriptor)||!descriptor.enumerable)throw Error('Invalid meaning property '+path+'.'+key)
        return [key,descriptor.value]
    })
}

function normalizedLocale(key:string,path:string):string {
    try {return Intl.getCanonicalLocales(key)[0]!}
    catch {throw Error('Invalid meaning locale '+path+'.'+key)}
}

function sanitize(value:unknown,shape:Shape,path:string):Record<string,unknown>|undefined {
    const result:Record<string,unknown> = Object.create(null)
    for(const [key,raw] of entries(value,path)){
        if(!Object.hasOwn(shapes[shape],key))throw Error('Unknown meaning property '+path+'.'+key)
        if(raw===undefined)continue
        const next=read(raw,shapes[shape][key],path+'.'+key)
        if(next!==undefined)result[key]=next
    }
    return Object.keys(result).length?Object.freeze(result):undefined
}

function read(value:unknown,rule:Rule,path:string):unknown {
    if(rule==='text'){
        if(typeof value==='string'&&value.trim())return value
    }else if(rule==='texts'){
        if(Array.isArray(value)&&Array.from(value).every(v=>typeof v==='string'&&v.trim()))
            return Object.freeze([...value])
    }else if(rule==='boolean'){
        if(typeof value==='boolean')return value
    }else if(rule==='direction')return sanitize(value,'direction',path)
    else {
        const result:Record<string,unknown> = Object.create(null)
        const encountered=new Set<string>()
        for(const [rawKey,raw] of entries(value,path)){
            const key=rule==='fields'?rawKey:normalizedLocale(rawKey,path)
            if(!key||encountered.has(key))throw Error('Duplicate or empty meaning key '+path+'.'+key)
            encountered.add(key)
            const next=rule==='localeTexts'?read(raw,'text',path+'.'+key):sanitize(raw,rule==='fields'?'field':'localized',path+'.'+key)
            if(next!==undefined)result[key]=next
        }
        return Object.keys(result).length?Object.freeze(result):undefined
    }
    throw Error('Invalid meaning value at '+path)
}

/** Copy and freeze just the closed schema metadata vocabulary; empty metadata is omitted. */
export function declaredMeaning<T extends EntityMeaning|PredicateMeaning>(value:T|undefined,kind:'entity'|'predicate'):T|undefined {
    return value===undefined?undefined:sanitize(value,kind,'meaning') as T|undefined
}
