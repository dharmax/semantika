/** Responsibility: Resolve descriptor meaning against the existing ontology hierarchy. Scope: Descriptive export only, no record access or graph inference. */
import type {Hierarchy} from './inheritance.js'
import type {EntityMeaning,PredicateMeaning} from './descriptor-meaning.js'
type Meaning=EntityMeaning|PredicateMeaning
type Descriptor<T>={name:string,parents:T[],meaning?:Meaning}
type Leaf=string|boolean|readonly string[]

function leaves(value:object,path:string[]=[],out=new Map<string,Leaf>()):Map<string,Leaf>{
    for(const [key,entry] of Object.entries(value)){
        const child=[...path,key]
        if(entry&&typeof entry==='object'&&!Array.isArray(entry))leaves(entry,child,out)
        else out.set(JSON.stringify(child),entry as Leaf)
    }
    return out
}

function freeze(value:Record<string,unknown>):Record<string,unknown>{
    for(const entry of Object.values(value))
        if(entry&&typeof entry==='object'&&!Array.isArray(entry))freeze(entry as Record<string,unknown>)
    return Object.freeze(value)
}

/** More-specific declarations win; incomparable declarations must agree or be explicitly overridden. */
export class MeaningHierarchy<T extends Descriptor<T>> {
    private readonly resolved=new Map<T,Meaning>()
    constructor(nodes:T[],hierarchy:Hierarchy<T>,fieldGroup:'fields'|'payload'){
        if(!nodes.some(node=>node.meaning))return
        const declared=new Map<T,Map<string,Leaf>>()
        const lineage=new Map(nodes.map(node=>[node,new Set(hierarchy.lineage(node))]))
        for(const node of nodes){
            if(!node.meaning)continue
            const fields=(node.meaning as Record<string,unknown>)[fieldGroup] as object|undefined
            for(const field of Object.keys(fields??{}))
                if(!Object.hasOwn(hierarchy.template(node)??{},field))
                    throw Error('Unknown meaning field '+node.name+'.'+field)
            declared.set(node,leaves(node.meaning))
        }
        for(const node of nodes){
            const slots=new Map<string,{origin:T,value:Leaf}[]>()
            for(const part of lineage.get(node)!)
                for(const [key,value] of declared.get(part)??[]){
                    if(!slots.has(key))slots.set(key,[])
                    slots.get(key)!.push({origin:part,value})
                }
            if(!slots.size)continue
            const result:Record<string,unknown>=Object.create(null)
            for(const [key,values] of [...slots].sort(([a],[b])=>a<b?-1:a>b?1:0)){
                const maximal=values.filter(item=>!values.some(other=>
                    other.origin!==item.origin&&lineage.get(other.origin)!.has(item.origin)))
                const path=JSON.parse(key) as string[]
                const chosen=maximal[0].value
                if(maximal.some(item=>JSON.stringify(item.value)!==JSON.stringify(chosen)))
                    throw Error('Conflicting inherited meaning '+node.name+'.'+path.join('.'))
                let parent=result
                for(const segment of path.slice(0,-1)){
                    if(!Object.hasOwn(parent,segment))parent[segment]=Object.create(null)
                    parent=parent[segment] as Record<string,unknown>
                }
                parent[path.at(-1)!]=chosen
            }
            this.resolved.set(node,freeze(result))
        }
    }

    get(node:T):T['meaning'] {return this.resolved.get(node) as T['meaning']}
}
