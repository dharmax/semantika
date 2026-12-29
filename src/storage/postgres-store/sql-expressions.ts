/** Responsibility: Escape PostgreSQL identifiers and constant JSON field expressions, including index definitions. */
const core=new Set(['_id','_version','_created','_lastUpdate'])
export const identifier=(name:string)=>'"'+name.replace(/"/g,'""')+'"'
// Explicit escape-string syntax makes literal backslashes safe regardless of the session setting.
const literal=(value:string)=>"E'"+value.replace(/\\/g,'\\\\').replace(/'/g,"''")+"'"
export const fieldExpression=(field:string)=>core.has(field)?identifier(field):'data->>'+literal(field)
