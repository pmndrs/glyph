interface FrameRequested {
  onInvalidate: (() => void) | undefined;
}

interface FrameRequests {
  readonly previous: (() => void) | undefined;
  readonly canvases: Set<() => void>;
  readonly invalidate: () => void;
}

const requestsOf = new WeakMap<FrameRequested, FrameRequests>();

/**
 * Asks a canvas for a frame whenever `root` needs one, until the returned function is called. Canvases may leave in any
 * order: they share one callback, and the last to leave puts back the one the first found.
 */
export function joinFrameRequests(root: FrameRequested, request: () => void): () => void {
  let requests = requestsOf.get(root);
  // An application that set its own callback since is called too, and gets it back.
  if (requests === undefined || root.onInvalidate !== requests.invalidate) {
    const previous = root.onInvalidate;
    const canvases = new Set(requests?.canvases);
    requests = {
      previous,
      canvases,
      invalidate() {
        previous?.();
        for (const canvas of canvases) canvas();
      },
    };
    requestsOf.set(root, requests);
    root.onInvalidate = requests.invalidate;
  }
  requests.canvases.add(request);
  return () => {
    const current = requestsOf.get(root);
    if (current === undefined) return;
    current.canvases.delete(request);
    if (current.canvases.size !== 0) return;
    requestsOf.delete(root);
    if (root.onInvalidate === current.invalidate) root.onInvalidate = current.previous;
  };
}
