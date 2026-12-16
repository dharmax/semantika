import type {EntityTemplate} from './utils/template-processor.js'

type Node<T> = {name:string, parents:T[]}

/** One compiled view per ontology. Diamonds contribute their common ancestor once. */
export class Hierarchy<T extends Node<T>> {
    private readonly paths = new Map<T, Set<T>>()
    private readonly families = new Map<T, T[]>()
    private readonly templates = new Map<T, EntityTemplate>()

    constructor(nodes:T[], fields:(node:T)=>EntityTemplate | undefined) {
        const pending = new Set<T>()
        const registered = new Set(nodes)
        const visit = (node:T):Set<T> => {
            if (!registered.has(node)) throw Error('Unregistered parent '+node.name)
            if (pending.has(node)) throw Error('Inheritance cycle at '+node.name)
            if (this.paths.has(node)) return this.paths.get(node)!
            pending.add(node)
            const chain = new Set<T>()
            for (const parent of node.parents)
                for (const part of visit(parent)) chain.add(part)
            chain.add(node)
            pending.delete(node)
            this.paths.set(node,chain)
            return chain
        }
        for (const node of nodes) {
            const template:EntityTemplate = Object.create(null)
            let specified=false
            for (const part of visit(node)) {
                if (!this.families.has(part)) this.families.set(part,[])
                this.families.get(part)!.push(node)
                const own=fields(part)
                if (!own) continue
                specified=true
                for (const [key,value] of Object.entries(own)) {
                    if (key in template && !Object.is(template[key],value))
                        throw Error('Conflicting inherited field '+node.name+'.'+key)
                    template[key]=value
                }
            }
            if (specified) this.templates.set(node,Object.freeze(template))
        }
    }

    family(node:T,exact=false):T[] {
        if (!this.paths.has(node)) throw Error('Unregistered descriptor '+node.name)
        return exact ? [node] : [...this.families.get(node)!]
    }

    lineage(node:T):T[] {
        if (!this.paths.has(node)) throw Error('Unregistered descriptor '+node.name)
        return [...this.paths.get(node)!]
    }

    template(node:T) { return this.templates.get(node) }
}
