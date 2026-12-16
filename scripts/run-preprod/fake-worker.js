// The fake connector's stand-in for the wallet's sync and prover workers: it takes `pages` of shared WebAssembly memory,
// touches every page so the operating system really commits it, holds it for `ms`, then answers. Started with `?nest`,
// it hands the work to a worker of its own named like the wallet's prover worker, as the wallet's worker starts its
// prover's.
const params = new URL(self.location.href).searchParams;
self.onmessage = (event) => {
  if (params.has("nest")) {
    const inner = new Worker("/fake-prover-worker.js");
    inner.onmessage = (answer) => {
      inner.terminate();
      postMessage(answer.data);
    };
    inner.postMessage(event.data);
    return;
  }
  const { pages, ms } = event.data;
  const memory = new WebAssembly.Memory({ initial: 1, maximum: Math.max(1, pages), shared: true });
  if (pages > 1) memory.grow(pages - 1);
  const bytes = new Uint8Array(memory.buffer);
  for (let i = 0; i < bytes.length; i += 4096) bytes[i] = 1;
  setTimeout(() => postMessage({ held: bytes.length }), ms);
};
