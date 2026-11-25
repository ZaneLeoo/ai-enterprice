import type { Run, RunEvent } from "./api";

/** Retain every durable event, but publish text deltas at most once per frame. */
export function createRunEventBuffer(publish: (events: RunEvent[]) => void) {
  const pending = new Map<number, RunEvent>();
  const seen = new Set<number>();
  let frame: number | null = null;
  let disposed = false;

  function flush() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    if (disposed || pending.size === 0) return;
    const events = [...pending.values()].sort((a, b) => a.seq - b.seq);
    pending.clear();
    publish(events);
  }

  return {
    push(event: RunEvent) {
      if (disposed || seen.has(event.seq)) return;
      seen.add(event.seq);
      pending.set(event.seq, event);
      // Control events must include preceding text before the UI changes phase.
      if (event.kind !== "message.delta" || document.visibilityState === "hidden") flush();
      else if (frame === null) frame = requestAnimationFrame(flush);
    },
    flush,
    dispose() {
      disposed = true;
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      pending.clear();
      seen.clear();
    },
  };
}

export function applyRunEvents(run: Run | null, runId: string, events: RunEvent[]): Run | null {
  if (!run || run.id !== runId) return run;
  return events.reduce((current, event) => {
    if (event.run_id !== runId || event.seq <= current.seq) return current;
    return {
      ...current,
      seq: event.seq,
      output:
        event.kind === "message.completed"
          ? (event.data.text ?? current.output)
          : current.output + (event.kind === "message.delta" ? (event.data.text ?? "") : ""),
      status:
        event.kind === "question.required" || event.kind === "confirmation.required"
          ? "waiting_input"
          : (event.kind === "question.completed" ||
                event.kind === "question.cancelled" ||
                event.kind === "confirmation.completed" ||
                event.kind === "confirmation.cancelled") &&
              current.status === "waiting_input"
            ? "running"
            : event.kind === "run.queued" ||
                event.kind === "run.started" ||
                event.kind === "run.resumed" ||
                event.kind === "run.waiting_input" ||
                event.kind === "run.cancelling" ||
                event.kind === "run.finished"
              ? event.data.status
              : current.status,
      error_code:
        event.kind === "run.finished" || event.kind === "tool.failed"
          ? (event.data.error_code ?? current.error_code)
          : current.error_code,
      finished_at:
        event.kind === "run.finished"
          ? (event.created_at ?? current.finished_at)
          : current.finished_at,
    };
  }, run);
}
