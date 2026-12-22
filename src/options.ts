import {normalizeFields} from './fields.js';
import type {StreamOptions,StreamBatchOptions} from './types.js';
export const defaultBatchMs=16, defaultBatchCost=65_536, defaultMaxMessages=1024;
export function settings({batchMs=defaultBatchMs,maxBatchCost=defaultBatchCost,maxMessages=defaultMaxMessages}:StreamBatchOptions){
  if(!Number.isFinite(batchMs)||batchMs<0||batchMs>50)throw new RangeError('batchMs must be a finite number between 0 and 50');
  if(!Number.isSafeInteger(maxBatchCost)||maxBatchCost<1||maxBatchCost>1_048_576)
    throw new RangeError('maxBatchCost must be an integer between 1 and 1048576');
  if(!Number.isSafeInteger(maxMessages)||maxMessages<1||maxMessages>65_536)
    throw new RangeError('maxMessages must be an integer between 1 and 65536');
  return {batchMs,maxBatchCost,maxMessages};
}
export function init(options:StreamOptions){
  const {highlightMs=0}=options;
  if(!Number.isFinite(highlightMs)||highlightMs<0||highlightMs>5000)
    throw new RangeError('highlightMs must be a finite number between 0 and 5000');
  return {additionalFields:normalizeFields(options.additionalFields),highlightMs,mode:options.mode,workerUrl:options.workerUrl?.toString(),...settings(options)};
}
