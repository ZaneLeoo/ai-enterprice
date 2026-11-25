import type { components } from "./generated/api";
import { validateErrorResponse } from "./generated/error-response-validator.mjs";
import { validateRunEvent } from "./generated/run-event-validator.mjs";

export type { components, paths, operations } from "./generated/api";
export type SessionView = components["schemas"]["SessionView"];
export type SessionDetail = components["schemas"]["SessionDetail"];
export type ChatMessageView = components["schemas"]["ChatMessageView"];
export type RunView = components["schemas"]["RunView"];
export type RunInput = components["schemas"]["RunInput"];
export type SessionInput = components["schemas"]["SessionInput"];
export type PublicAgentView = components["schemas"]["PublicAgentView"];
export type VersionRef = components["schemas"]["VersionRef"];
export type Question = components["schemas"]["Question"];
export type QuestionAnswer = components["schemas"]["QuestionAnswer"];
export type QuestionAnswerResponse = components["schemas"]["QuestionAnswerResponse"];
export type ConfirmActionInput = components["schemas"]["ConfirmActionInput"];
export type ConfirmationDecision = components["schemas"]["ConfirmationDecision"];
export type ConfirmationDecisionResponse = components["schemas"]["ConfirmationDecisionResponse"];
export type UserSession = components["schemas"]["UserSession"];
export type TenantChoice = components["schemas"]["TenantChoice"];
export type ErrorResponse = components["schemas"]["ErrorResponse"];
export type KnowledgeSource = components["schemas"]["KnowledgeCitation"];
export type WebSource = components["schemas"]["WebSource"];
export type WebPreviewContent = components["schemas"]["WebPreviewContent"];
export type ToolEventData = components["schemas"]["ToolData"];
export type RunEvent = components["schemas"]["RunEvent"];

export class ContractError extends Error {
  constructor(public readonly code: "invalid_run_event" | "invalid_transcript_events") {
    super(code);
  }
}

export function isRunEvent(value: unknown): value is RunEvent {
  return validateRunEvent(value);
}

export function isErrorResponse(value: unknown): value is ErrorResponse {
  return validateErrorResponse(value);
}

export function parseRunEvent(json: string): RunEvent {
  const value: unknown = JSON.parse(json);
  if (!isRunEvent(value)) throw new ContractError("invalid_run_event");
  return value;
}

export function parseTranscriptEvents(value: unknown): RunEvent[] {
  if (!Array.isArray(value) || !value.every(isRunEvent))
    throw new ContractError("invalid_transcript_events");
  return value;
}
