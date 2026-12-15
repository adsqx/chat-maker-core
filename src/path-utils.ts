/** Compatibility aliases share the same bounded own-data selector. */
import {pickData} from './data-path.js';
export function pickPath(value:unknown,path?:string|null):any{return pickData(value,path);}
export const pickPathFast=pickPath;
