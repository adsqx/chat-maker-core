import type {StreamField} from './types.js';

/** Projection is configured by the host, never inferred from arbitrary payload keys. */
export function normalizeFields(fields?:readonly StreamField[]):StreamField[]|undefined{
  if(fields===undefined)return;
  if(!Array.isArray(fields)||fields.length>16)throw new RangeError('Expected up to 16 additional fields');
  const used=new Set<string>();
  return fields.map(({name,path,role=name,contentMode})=>{
    if(typeof name!=='string'||!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(name)||used.has(name))
      throw new TypeError('Expected a unique field name');
    used.add(name);
    if(typeof path!=='string'||!path.trim()||path.length>65_536)throw new TypeError('Expected a field path');
    if(typeof role!=='string'||!role.trim()||role.length>128)throw new TypeError('Expected a role');
    if(contentMode!==undefined&&contentMode!=='delta'&&contentMode!=='snapshot')throw new TypeError('Invalid field mode');
    return {name,path,role,contentMode};
  });
}
