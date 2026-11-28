import { useCallback, useEffect, useRef, useState } from "react";
import {
  parseRunEvent,
  parseTranscriptEvents,
  type ConfirmationDecision,
  type SessionDetail,
  type SessionInput,
  type RunView,
  type RunInput,
  type QuestionAnswer,
} from "@eap/contracts";
import {
  api,
  compactSession,
  deleteRunFeedback,
  errorText,
  ApiError,
  isActive,
  submitRunFeedback,
  type ChatAttachment,
  type ChatMessage,
  type ConfirmationDecisionResponse,
  type ContextSummary,
  type MessageFeedback,
  type MessageFeedbackInput,
  type QuestionAnswerResponse,
  type Run,
  type RunEvent,
  type Session,
} from "./api";

import { mergeEvents } from "./transcript";
import { applyRunEvents, createRunEventBuffer } from "./runEventStream";

export function useConversation(
  sessionId: string | null,
  onSelect: (id: string) => void,
  onChanged: () => void,
  agentId: string | null,
  onAuthRequired?: () => void,
  authBlocked = false,
) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [run, setRun] = useState<Run | null>(null);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [error, setError] = useState("");
  const [requestId, setRequestId] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!sessionId);
  const [sending, setSending] = useState(false);
  const [connected, setConnected] = useState(true);
  const [sessionAgent, setSessionAgent] = useState<string | null | undefined>(undefined);
  const [sessionTitle, setSessionTitle] = useState<string | null>(null);
  const [sessionScheduledTaskId, setSessionScheduledTaskId] = useState<string | null>(null);
  const [contextSummary, setContextSummary] = useState<ContextSummary | null>(null);
  const [feedbackByRun, setFeedbackByRun] = useState<Record<string, MessageFeedback>>({});
  const [compacting, setCompacting] = useState(false);
  const [compactionError, setCompactionError] = useState("");
  const compactRefreshTimer = useRef<number | null>(null);
  const pending = useRef<{
    message: string;
    key: string;
    sessionId: string;
    retryOf?: string | undefined;
    editMessageId?: string | undefined;
    regenerateRunId?: string | undefined;
    webSearchEnabled: boolean;
    modelId: string | undefined;
    workspaceId?: string | undefined;
    attachments?: ChatAttachment[] | undefined;
  } | null>(null);
  const questionKeys = useRef(new Map<string, string>());
  const questionSubmissions = useRef(new Set<string>());
  const confirmationKeys = useRef(new Map<string, string>());
  const confirmationSubmissions = useRef(new Set<string>());
  const mounted = useRef(true);
  const sendLock = useRef(false);
  const cancelRequested = useRef(false);
  const onAuthRequiredRef = useRef(onAuthRequired);
  const onChangedRef = useRef(onChanged);
  useEffect(() => {
    onAuthRequiredRef.current = onAuthRequired;
    onChangedRef.current = onChanged;
  }, [onAuthRequired, onChanged]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (compactRefreshTimer.current !== null) {
        window.clearTimeout(compactRefreshTimer.current);
        compactRefreshTimer.current = null;
      }
    };
  }, []);
  const load = useCallback(
    async (withTranscript = true) => {
      if (!sessionId || authBlocked) return;
      try {
        const [session, list, transcript] = await Promise.all([
          api<SessionDetail>(`/sessions/${sessionId}`),
          api<RunView[]>(`/sessions/${sessionId}/runs`),
          withTranscript
            ? api<unknown>(`/sessions/${sessionId}/transcript-events`).then(parseTranscriptEvents)
            : Promise.resolve([]),
        ]);
        const latest = list.at(-1);
        // A poll can observe completion before the SSE terminal event arrives.
        const history =
          !withTranscript && latest && !isActive(latest)
            ? parseTranscriptEvents(await api<unknown>(`/sessions/${sessionId}/transcript-events`))
            : transcript;
        if (!mounted.current) return;
        setMessages(session.messages);
        setSessionAgent(session.agent_id);
        setSessionTitle(session.title ?? null);
        setSessionScheduledTaskId(session.scheduled_task_id ?? null);
        setContextSummary(session.context_summary ?? null);
        setFeedbackByRun(session.feedback_by_run ?? {});
        setRuns(list);
        const activeRunIds = new Set(list.map((item) => item.id));
        setEvents((old) => {
          const kept = old.filter((event) => activeRunIds.has(event.run_id));
          return history.length ? mergeEvents(kept, history) : kept;
        });
        setRun((previous) =>
          previous && latest?.id === previous.id && previous.seq > latest.seq
            ? previous
            : (list.at(-1) ?? null),
        );
        setLoading(false);
      } catch (failure) {
        if (mounted.current) {
          if (failure instanceof ApiError && failure.code === "user_auth_required") {
            onAuthRequiredRef.current?.();
            setLoading(false);
            return;
          }
          setError(errorText(failure));
          setLoading(false);
        }
      }
    },
    [authBlocked, sessionId],
  );
  useEffect(() => {
    if (authBlocked) return;
    // load only updates state after network responses; it does not synchronously derive state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [authBlocked, load]);
  const runId = run?.id;
  const runActive = isActive(run);
  const awaitingInput = run?.status === "waiting_input";
  useEffect(() => {
    if (authBlocked || !sessionId || !runActive || runId === "optimistic-run") return;
    const timer = window.setInterval(() => void load(awaitingInput), 5000);
    return () => window.clearInterval(timer);
  }, [authBlocked, sessionId, runActive, runId, awaitingInput, load]);
  useEffect(() => {
    if (!runId || runId === "optimistic-run" || !runActive || authBlocked) return;
    const source = new EventSource(`/api/v1/runs/${runId}/events`);
    const buffer = createRunEventBuffer((items) => {
      setEvents((old) => mergeEvents(old, items));
      setRun((old) => applyRunEvents(old, runId, items));
    });
    const onVisibilityChange = () => buffer.flush();
    document.addEventListener("visibilitychange", onVisibilityChange);
    source.onopen = () => setConnected(true);
    source.onerror = () => {
      buffer.flush();
      setConnected(false);
    };
    source.addEventListener("run_event", (event: MessageEvent<string>) => {
      let item: RunEvent;
      try {
        item = parseRunEvent(event.data);
      } catch {
        buffer.flush();
        source.close();
        setConnected(false);
        setError("收到的运行数据格式不正确，请刷新重试。");
        return;
      }
      if (item.run_id !== runId) return;
      buffer.push(item);
      if (item.kind === "run.finished") {
        source.close();
        setConnected(true);
        void load();
        if (sessionId) {
          if (compactRefreshTimer.current !== null) {
            window.clearTimeout(compactRefreshTimer.current);
          }
          const targetSessionId = sessionId;
          compactRefreshTimer.current = window.setTimeout(() => {
            compactRefreshTimer.current = null;
            void api<SessionDetail>(`/sessions/${targetSessionId}`)
              .then((detail) => {
                if (mounted.current && detail.context_summary) {
                  setContextSummary(detail.context_summary);
                }
              })
              .catch(() => undefined);
          }, 4500);
        }
        onChangedRef.current();
      }
    });
    return () => {
      source.close();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      buffer.dispose();
    };
  }, [authBlocked, runId, runActive, sessionId, load]);
  async function send(
    message: string,
    retryOf?: string,
    webSearchEnabled = false,
    modelId?: string,
    prepareWorkspace?: (targetSessionId: string) => Promise<string | undefined>,
    attachments?: ChatAttachment[],
    replay?: { editMessageId?: string | undefined; regenerateRunId?: string | undefined },
    projectId?: string | null,
  ) {
    if (sendLock.current || isActive(run)) return;
    if ((!sessionId && !agentId) || (sessionId && sessionAgent === null)) {
      setError("请先选择一个可用的 Agent 并新建对话。");
      return;
    }
    const editMessageId = replay?.editMessageId;
    const regenerateRunId = replay?.regenerateRunId;
    sendLock.current = true;
    cancelRequested.current = false;
    setSending(true);
    setError("");
    setRequestId(null);
    const attachmentIds = attachments?.map((item) => item.id) ?? [];
    if (!retryOf && !editMessageId && !regenerateRunId && mounted.current) {
      const now = new Date().toISOString();
      setRun({
        id: "optimistic-run",
        session_id: sessionId ?? "optimistic-session",
        user_message_id: `optimistic-user-${Date.now()}`,
        input: message,
        output: "",
        status: "running",
        error_code: null,
        seq: 0,
        created_at: now,
        finished_at: null,
        ...(attachments?.length ? { optimistic_attachments: attachments } : {}),
      });
    }
    try {
      const id =
        pending.current?.sessionId ??
        sessionId ??
        (
          await api<Session>("/sessions", {
            method: "POST",
            body: JSON.stringify({
              agent_id: agentId!,
              ...(projectId ? { project_id: projectId } : {}),
            } satisfies SessionInput),
          })
        ).id;
      const workspaceId = prepareWorkspace
        ? await prepareWorkspace(id)
        : pending.current?.workspaceId;
      const sameAttachments =
        (pending.current?.attachments?.map((item) => item.id).join(",") ?? "") ===
        attachmentIds.join(",");
      const key =
        pending.current?.message === message &&
        pending.current.retryOf === retryOf &&
        pending.current.editMessageId === editMessageId &&
        pending.current.regenerateRunId === regenerateRunId &&
        pending.current.webSearchEnabled === webSearchEnabled &&
        pending.current.modelId === modelId &&
        pending.current.workspaceId === workspaceId &&
        sameAttachments
          ? pending.current.key
          : crypto.randomUUID();
      pending.current = {
        sessionId: id,
        message,
        key,
        retryOf,
        editMessageId,
        regenerateRunId,
        webSearchEnabled,
        modelId,
        workspaceId,
        attachments,
      };
      const created = await api<RunView>(`/sessions/${id}/runs`, {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body: JSON.stringify({
          message,
          retry_of: retryOf ?? null,
          ...(editMessageId ? { edit_message_id: editMessageId } : {}),
          ...(regenerateRunId ? { regenerate_run_id: regenerateRunId } : {}),
          web_search_enabled: webSearchEnabled,
          ...(modelId ? { model_id: modelId } : {}),
          ...(workspaceId ? { workspace_id: workspaceId } : {}),
          ...(attachmentIds.length ? { attachment_ids: attachmentIds } : {}),
        } satisfies RunInput),
      });
      pending.current = null;
      if (mounted.current) {
        setRun(attachments?.length ? { ...created, optimistic_attachments: attachments } : created);
      }
      if (cancelRequested.current) {
        cancelRequested.current = false;
        await api(`/runs/${created.id}/cancel`, { method: "POST" });
        if (id !== sessionId) onSelect(id);
        else await load();
        onChanged();
        return;
      }
      if (id !== sessionId) onSelect(id);
      else void load();
      onChanged();
    } catch (failure) {
      if (mounted.current) {
        setRun((current) => (current?.id === "optimistic-run" ? null : current));
        if (failure instanceof ApiError && failure.code === "user_auth_required") {
          onAuthRequired?.();
          return;
        }
        setError(
          failure instanceof ApiError || failure instanceof TypeError
            ? errorText(failure)
            : failure instanceof Error
              ? failure.message
              : errorText(failure),
        );
        setRequestId(failure instanceof ApiError ? failure.requestId : null);
      }
    } finally {
      sendLock.current = false;
      cancelRequested.current = false;
      if (mounted.current) setSending(false);
    }
  }
  async function cancel() {
    if (!run) return;
    if (run.id === "optimistic-run") {
      cancelRequested.current = true;
      return;
    }
    try {
      await api(`/runs/${run.id}/cancel`, { method: "POST" });
      await load();
      onChangedRef.current();
    } catch (failure) {
      setError(errorText(failure));
      setRequestId(failure instanceof ApiError ? failure.requestId : null);
    }
  }
  async function respondToQuestion(
    questionId: string,
    answers: Record<string, string>,
    cancelled = false,
  ): Promise<QuestionAnswerResponse> {
    const required = events.find(
      (event) =>
        event.run_id === run?.id &&
        event.kind === "question.required" &&
        event.data.question_id === questionId,
    );
    const resolved = events.some(
      (event) =>
        event.run_id === run?.id &&
        (event.kind === "question.completed" || event.kind === "question.cancelled") &&
        event.data.question_id === questionId,
    );
    if (
      !mounted.current ||
      authBlocked ||
      !run ||
      run.session_id !== sessionId ||
      !isActive(run) ||
      run.status === "cancelling" ||
      !required ||
      required.kind !== "question.required" ||
      resolved
    )
      throw new Error("此提问已处理或运行已结束，请刷新查看结果。");
    if (questionSubmissions.current.has(questionId)) throw new Error("回答正在提交，请稍候。");
    const cleanAnswers = Object.fromEntries(
      Object.entries(answers).map(([id, value]) => [id, value.trim()]),
    );
    const questionIds = required.data.questions?.map((question) => question.id) ?? [];
    if (
      !cancelled &&
      (!questionIds.length ||
        Object.keys(cleanAnswers).length !== questionIds.length ||
        questionIds.some(
          (id) =>
            !Object.hasOwn(cleanAnswers, id) ||
            !cleanAnswers[id] ||
            cleanAnswers[id]!.length > 2000,
        ))
    )
      throw new Error("请为每个问题选择一个选项或填写自定义回答。");
    const body = {
      answers: cancelled ? {} : cleanAnswers,
      ...(cancelled ? { cancelled: true } : {}),
    } satisfies QuestionAnswer;
    const signature = JSON.stringify([
      questionId,
      cancelled,
      Object.entries(body.answers).sort(([a], [b]) => a.localeCompare(b)),
    ]);
    let key = questionKeys.current.get(signature);
    if (!key) {
      key = crypto.randomUUID();
      questionKeys.current.set(signature, key);
    }
    questionSubmissions.current.add(questionId);
    try {
      const response = await api<QuestionAnswerResponse>(
        `/questions/${encodeURIComponent(questionId)}/answer`,
        {
          method: "POST",
          headers: { "Idempotency-Key": key },
          body: JSON.stringify(body),
        },
      );
      if (
        response.question_id !== questionId ||
        response.run_id !== run.id ||
        response.status !== (cancelled ? "cancelled" : "answered")
      )
        throw new Error("尚未确认回答已提交，请重试。");
      if (mounted.current) {
        await load();
        onChangedRef.current();
      }
      return response;
    } catch (failure) {
      if (mounted.current) {
        if (failure instanceof ApiError && failure.code === "user_auth_required")
          onAuthRequiredRef.current?.();
        else if (
          failure instanceof ApiError &&
          [
            "question_already_resolved",
            "question_not_found",
            "question_cancelled",
            "question_expired",
          ].includes(failure.code)
        )
          void load();
      }
      throw new Error(
        failure instanceof ApiError || failure instanceof TypeError
          ? errorText(failure)
          : failure instanceof Error
            ? failure.message
            : errorText(failure),
        { cause: failure },
      );
    } finally {
      questionSubmissions.current.delete(questionId);
    }
  }
  async function respondToConfirmation(
    confirmationId: string,
    decision: "confirmed" | "cancelled",
    comment = "",
    selectedIndices?: number[],
  ): Promise<ConfirmationDecisionResponse> {
    const required = events.find(
      (event) =>
        event.run_id === run?.id &&
        event.kind === "confirmation.required" &&
        event.data.confirmation_id === confirmationId,
    );
    const resolved = events.some(
      (event) =>
        event.run_id === run?.id &&
        (event.kind === "confirmation.completed" || event.kind === "confirmation.cancelled") &&
        event.data.confirmation_id === confirmationId,
    );
    if (
      !mounted.current ||
      authBlocked ||
      !run ||
      run.session_id !== sessionId ||
      !isActive(run) ||
      run.status === "cancelling" ||
      !required ||
      required.kind !== "confirmation.required" ||
      resolved
    )
      throw new Error("此单据确认已处理或运行已结束，请刷新查看结果。");
    if (confirmationSubmissions.current.has(confirmationId))
      throw new Error("确认操作正在提交，请稍候。");
    const cleanComment = comment.trim().slice(0, 500);
    const normalizedSelected =
      decision === "confirmed" && selectedIndices !== undefined
        ? [...new Set(selectedIndices)].sort((a, b) => a - b)
        : undefined;
    const body = {
      decision,
      comment: cleanComment,
      ...(normalizedSelected !== undefined ? { selected_indices: normalizedSelected } : {}),
    } satisfies ConfirmationDecision;
    const signature = JSON.stringify([
      confirmationId,
      decision,
      cleanComment,
      normalizedSelected ?? null,
    ]);
    let key = confirmationKeys.current.get(signature);
    if (!key) {
      key = crypto.randomUUID();
      confirmationKeys.current.set(signature, key);
    }
    confirmationSubmissions.current.add(confirmationId);
    try {
      const response = await api<ConfirmationDecisionResponse>(
        `/confirmations/${encodeURIComponent(confirmationId)}/decide`,
        {
          method: "POST",
          headers: { "Idempotency-Key": key },
          body: JSON.stringify(body),
        },
      );
      if (
        response.confirmation_id !== confirmationId ||
        response.run_id !== run.id ||
        response.status !== decision
      )
        throw new Error("尚未确认操作结果，请重试。");
      if (mounted.current) {
        await load();
        onChangedRef.current();
      }
      return response;
    } catch (failure) {
      if (mounted.current) {
        if (failure instanceof ApiError && failure.code === "user_auth_required")
          onAuthRequiredRef.current?.();
        else if (
          failure instanceof ApiError &&
          [
            "confirmation_already_resolved",
            "confirmation_not_found",
            "confirmation_cancelled",
            "confirmation_expired",
          ].includes(failure.code)
        )
          void load();
      }
      throw new Error(
        failure instanceof ApiError || failure instanceof TypeError
          ? errorText(failure)
          : failure instanceof Error
            ? failure.message
            : errorText(failure),
        { cause: failure },
      );
    } finally {
      confirmationSubmissions.current.delete(confirmationId);
    }
  }
  async function compact() {
    if (!sessionId || authBlocked || compacting || isActive(run)) return;
    if (compactRefreshTimer.current !== null) {
      window.clearTimeout(compactRefreshTimer.current);
      compactRefreshTimer.current = null;
    }
    setCompacting(true);
    setCompactionError("");
    try {
      const updated = await compactSession(sessionId);
      if (mounted.current) {
        setContextSummary(updated);
      }
    } catch (failure) {
      if (mounted.current) {
        if (failure instanceof ApiError && failure.code === "user_auth_required") {
          onAuthRequiredRef.current?.();
          return;
        }
        setCompactionError(errorText(failure));
      }
    } finally {
      if (mounted.current) setCompacting(false);
    }
  }
  async function submitFeedback(
    targetRunId: string,
    payload: MessageFeedbackInput,
  ): Promise<MessageFeedback | null> {
    if (authBlocked) return null;
    try {
      const saved = await submitRunFeedback(targetRunId, payload);
      if (mounted.current) {
        setFeedbackByRun((prev) => ({ ...prev, [targetRunId]: saved }));
      }
      return saved;
    } catch (failure) {
      if (mounted.current) {
        if (failure instanceof ApiError && failure.code === "user_auth_required") {
          onAuthRequiredRef.current?.();
          return null;
        }
        setError(errorText(failure));
        setRequestId(failure instanceof ApiError ? failure.requestId : null);
      }
      return null;
    }
  }
  async function clearFeedback(targetRunId: string): Promise<void> {
    if (authBlocked) return;
    try {
      await deleteRunFeedback(targetRunId);
      if (mounted.current) {
        setFeedbackByRun((prev) => {
          const next = { ...prev };
          delete next[targetRunId];
          return next;
        });
      }
    } catch (failure) {
      if (mounted.current) {
        if (failure instanceof ApiError && failure.code === "user_auth_required") {
          onAuthRequiredRef.current?.();
          return;
        }
        setError(errorText(failure));
        setRequestId(failure instanceof ApiError ? failure.requestId : null);
      }
    }
  }
  return {
    messages,
    runs,
    run,
    events,
    error,
    requestId,
    loading,
    sending,
    connected,
    sessionAgent,
    sessionTitle,
    sessionScheduledTaskId,
    contextSummary,
    feedbackByRun,
    compacting,
    compactionError,
    clearCompactionError: () => setCompactionError(""),
    send,
    cancel,
    compact,
    submitFeedback,
    clearFeedback,
    respondToQuestion,
    respondToConfirmation,
    reload: load,
    resend: () =>
      pending.current
        ? send(
            pending.current.message,
            pending.current.retryOf,
            pending.current.webSearchEnabled,
            pending.current.modelId,
            undefined,
            pending.current.attachments,
            {
              editMessageId: pending.current.editMessageId,
              regenerateRunId: pending.current.regenerateRunId,
            },
          )
        : load(),
  };
}
