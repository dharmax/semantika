/**
 * Responsibility: Export the public declarative semantic query surface.
 * Scope: Read-only plans, scope sources and pageable witness views; no provider dependency.
 */
export * from './types.js'
export {finiteQueryScope} from './scope.js'
export {validateSemanticQuery} from './validate.js'
export {query} from './executor.js'
