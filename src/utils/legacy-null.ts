/** Responsibility: Preserve historical nullable runtime results in legacy non-null public signatures. */
// A future breaking API can expose T | null; existing consumers keep their declarations.
export function legacyNull<T>():T {return null as unknown as T}
