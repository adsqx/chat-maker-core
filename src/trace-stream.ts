/** Optional: let a trace read its own SSE or NDJSON response. */
import {readFrames} from './transport.js';
import type {Trace} from './trace.js';
import type {StreamRequest} from './types.js';

/** Resolves at the end of the response, with open reasoning steps marked done; a tool
 * still waiting for its result stays running. Aborting or failing marks open steps. */
export async function readTrace(trace: Trace, request: StreamRequest, signal = new AbortController().signal) {
  try {
    await readFrames(request, signal, frame => trace.push(frame));
  } catch (error) {
    trace.abort(signal.aborted ? 'Aborted' : error instanceof Error ? error.message : 'Stream error');
    if (!signal.aborted) throw error;
    return;
  }
  if (signal.aborted) return trace.abort();
  trace.apply(...trace.steps.filter(step => step.kind === 'reasoning' && step.status === 'running')
    .map(({id}) => ({id, status: 'done' as const})));
}
