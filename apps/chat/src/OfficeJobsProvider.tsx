import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PropsWithChildren } from "react";
import { api, ApiError, type ArtifactJob } from "./api";
import { OfficeJobsContext, terminalOfficeJobs, type JobRecord } from "./officeJobs";

/** One authorized subscription per job and message, shared by cards and run status. */
export function OfficeJobsProvider({
  jobIds,
  children,
}: PropsWithChildren<{ jobIds: readonly string[] }>) {
  const [records, setRecords] = useState<Record<string, JobRecord>>({});
  const [retryVersion, setRetryVersion] = useState(0);
  const revisions = useRef<Record<string, number>>({});
  const ids = [...new Set(jobIds)].sort().join(",");
  const update = useCallback((job: ArtifactJob) => {
    // A slow GET started before cancellation must never restore an old busy state.
    revisions.current[job.id] = (revisions.current[job.id] ?? 0) + 1;
    setRecords((current) => ({ ...current, [job.id]: { job, error: "" } }));
  }, []);
  const retry = useCallback(() => setRetryVersion((value) => value + 1), []);

  useEffect(() => {
    if (!ids) return;
    const controller = new AbortController();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    for (const id of ids.split(",")) {
      let failures = 0;
      const poll = async () => {
        let wait = 1500;
        const revision = revisions.current[id] ?? 0;
        try {
          const job = await api<ArtifactJob>(`/artifacts/jobs/${id}`, {
            signal: controller.signal,
            cache: "no-store",
          });
          if (controller.signal.aborted) return;
          if (revision === (revisions.current[id] ?? 0)) {
            setRecords((current) => ({ ...current, [id]: { job, error: "" } }));
            if (terminalOfficeJobs.has(job.status)) return;
          }
          failures = 0;
        } catch (caught) {
          if (controller.signal.aborted) return;
          if (revision === (revisions.current[id] ?? 0)) {
            const denied =
              caught instanceof ApiError &&
              ["user_auth_required", "artifact_not_found", "session_not_found"].includes(
                caught.code,
              );
            failures += 1;
            const error = denied
              ? "文件已过期、已删除或当前账号无权访问"
              : failures >= 5
                ? "无法连接文件服务，请重试"
                : "暂时无法获取文件状态，正在重连";
            setRecords((current) => ({
              ...current,
              [id]: { job: denied ? null : (current[id]?.job ?? null), error },
            }));
            if (denied || failures >= 5) return;
          }
          wait = 3000;
        }
        const timer = setTimeout(() => {
          timers.delete(timer);
          void poll();
        }, wait);
        timers.add(timer);
      };
      void poll();
    }
    return () => {
      controller.abort();
      for (const timer of timers) clearTimeout(timer);
    };
  }, [ids, retryVersion]);

  const value = useMemo(() => ({ records, update, retry }), [records, update, retry]);
  return <OfficeJobsContext.Provider value={value}>{children}</OfficeJobsContext.Provider>;
}
