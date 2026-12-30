/**
 * Responsibility: Authorize a writable child's references to original persisted parent artifacts.
 * Scope: Exact admitted instances and identity-only reads; no live parent handle, registry lookup, copied fields or ACL storage.
 */
import type {SemanticPackage} from './semantic-package.js'
import type {ArtifactKind,SemanticArtifact} from './semantic-artifact.js'
import type {PackageComposition} from './package-composition.js'
import {ID_SEPARATOR} from './utils/constants.js'

export type ParentReference=Readonly<{parent:SemanticPackage;kind:ArtifactKind;id:string;type:string}>
/** A host synchronously admits the exact reference at the point of read and mutation dispatch. */
export type ParentReferenceAuthority=(reference:ParentReference)=>boolean
/** Capture graph identity before any async work; a caller-owned artifact is mutable. */
export function endpointIdentity(endpoint:SemanticArtifact):ParentReference{
    const ref={parent:endpoint.semanticPackage,kind:endpoint.artifactKind,id:endpoint.id,type:endpoint.typeName()}
    if((ref.kind!=='entity'&&ref.kind!=='predicate')||typeof ref.id!=='string'||!ref.id||
        typeof ref.type!=='string'||!ref.type)throw new RangeError('Invalid endpoint identity')
    return Object.freeze(ref)
}
async function verifyPersisted(ref:ParentReference,check:()=>void){
    check()
    const predicate=ref.kind==='predicate'
    const parent=ref.parent
    if(!predicate&&ref.id.split(ID_SEPARATOR).at(-2)!==ref.type)
        throw new RangeError('Endpoint reference has mismatched type')
    const collection=predicate?await parent.predicateCollection(parent.ontology.pdcr(ref.type)):
        await parent.collectionForEntityType(parent.ontology.edcr(ref.type))
    check()
    const rows=await collection.findSome<Record<string,unknown>>({_id:ref.id},{
        projection:['_id','_version',...predicate?['predicateName']:[]],limit:1,asDto:true
    })
    check()
    const row=rows[0]
    if(!row||row._id!==ref.id||typeof row._version!=='number'||!Number.isSafeInteger(row._version)||row._version<1||
        predicate&&row.predicateName!==ref.type)
        throw new RangeError('Endpoint reference does not identify a persisted artifact')
}

export class ParentReferenceGate {
    private readonly direct:readonly SemanticPackage[]
    constructor(private readonly child:SemanticPackage,private readonly topology:PackageComposition,
        private readonly authorize?:ParentReferenceAuthority){
        this.direct=[...child.parents]
    }
    requireLocalId(id:string){
        if(!id.startsWith(this.child.name+ID_SEPARATOR))
            throw new RangeError('Use a composed scoped query to read inherited artifacts; the child does not expose live parent handles.')
    }
    check(ref:ParentReference){
        if(!this.topology.current()||this.child.parents.length!==this.direct.length||
            !this.direct.every((parent,i)=>this.child.parents[i]===parent)||
            this.topology.owner(ref.parent.name,ref.id)!==ref.parent||this.authorize?.(ref)!==true)
            throw new RangeError('Parent reference is not admitted')
    }
    reference(ref:ParentReference,copyFields?:readonly string[]){
        this.check(ref)
        // An identity-reference grant is not permission to copy parent fields into the child.
        if(copyFields?.length)throw new RangeError('Parent reference cannot copy indexed endpoint fields')
        return ref
    }
    verify(ref:ParentReference){return verifyPersisted(ref,()=>this.check(ref))}
    verifyLocal(ref:ParentReference){
        return verifyPersisted(ref,()=>{
            if(ref.parent!==this.child)throw new RangeError('Endpoint owner is not the local child')
            this.requireLocalId(ref.id)
        })
    }
}
