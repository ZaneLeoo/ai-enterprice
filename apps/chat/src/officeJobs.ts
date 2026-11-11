import { createContext, useContext } from "react";
import type { ArtifactJob } from "./api";

export const terminalOfficeJobs = new Set(["succeeded", "failed", "cancelled", "interrupted"]);
export type JobRecord = { job: ArtifactJob | null; error: string };
type OfficeJobsState = {
  records: Readonly<Record<string, JobRecord>>;
  update: (job: ArtifactJob) => void;
  retry: () => void;
};
export const OfficeJobsContext = createContext<OfficeJobsState | null>(null);
export const useOfficeJobs = () => useContext(OfficeJobsContext);
