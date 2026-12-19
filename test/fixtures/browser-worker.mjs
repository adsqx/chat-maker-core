import {parentPort, workerData} from 'node:worker_threads';

// Run the actual browser bundle in an isolated Worker, adapting only its host APIs.
globalThis.self = {postMessage: packet => parentPort.postMessage({packet})};
globalThis.fetch = async (_, {signal}) => {
  const {chunks, hold, contentType} = workerData;
  let position = 0;
  return new Response(new ReadableStream({
    start(controller) {
      signal.addEventListener('abort', () => {
        if (hold) controller.close();
        parentPort.postMessage({aborted: true});
      }, {once: true});
    },
    pull(controller) {
      if (position < chunks.length) controller.enqueue(chunks[position++]);
      else if (!hold) controller.close();
    },
  }), {headers: {'content-type': contentType}});
};
await import('@adsq/chat-maker-core/stream.worker.mjs');
parentPort.on('message', data => self.onmessage({data}));
parentPort.postMessage({ready: true});
