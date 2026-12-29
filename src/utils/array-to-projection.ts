export function arrayToProjection(projection: string[], cursor:{project:(projection:Record<string,1>)=>unknown}) {
    projection = Array.from(new Set(projection))
    let p = projection.reduce<Record<string,1>>((res, cur) => {
        cur && (res[cur] = 1)
        return res
    }, {})
    cursor.project(p)
}