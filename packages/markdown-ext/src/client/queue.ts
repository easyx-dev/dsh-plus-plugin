/**
 * A serial render queue.
 *
 * Mermaid lays out a diagram synchronously on the main thread, and a reply can
 * contain several diagrams that all become eligible at once. Rendering them
 * concurrently stalls the page, so work is drained one item at a time with a
 * macrotask between items — the yield is what lets the browser paint between
 * diagrams instead of freezing for the whole batch.
 */

/** One unit of queued work. */
interface QueueItem {
  run(): Promise<void>
}

const items: QueueItem[] = []
let draining = false

/** Let the browser handle pending work (paint, input) before the next item. */
function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
}

async function drain(): Promise<void> {
  if (draining) return
  draining = true
  try {
    for (let item = items.shift(); item !== undefined; item = items.shift()) {
      try {
        await item.run()
      } catch {
        // A failed item must not stop the queue; the card owning it reports
        // its own error state.
      }
      await yieldToBrowser()
    }
  } finally {
    draining = false
    if (items.length > 0) void drain()
  }
}

/**
 * Append one render to the queue.
 *
 * @param run - the work to perform when this item reaches the front.
 */
export function enqueueRender(run: () => Promise<void>): void {
  items.push({ run })
  void drain()
}

/** Drop every queued item, for teardown. */
export function clearRenderQueue(): void {
  items.length = 0
}
