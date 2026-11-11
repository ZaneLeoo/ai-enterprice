import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  errorText,
  ApiError,
  isActive,
  type ChatMessage,
  type QuestionAnswerResponse,
  type Run,
  type RunEvent,
  type Session,
} from "./api";

import { mergeEvents } from "./transcript";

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
  const [traceId, setTraceId] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!sessionId);
  const [sending, setSending] = useState(false);
  const [connected, setConnected] = useState(true);
  const [sessionAgent, setSessionAgent] = useState<string | null | undefined>(undefined);
  const pending = useRef<{
    message: string;
    key: string;
    sessionId: string;
    retryOf?: string | undefined;
  } | null>(null);
  const decisionKeys = useRef(new Map<string, string>());
  const questionKeys = useRef(new Map<string, string>());
  const questionSubmissions = useRef(new Set<string>());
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
    };
  }, []);
  const load = useCallback(
    async (withTranscript = true) => {
      if (!sessionId || authBlocked) return;
      try {
        const [session, list, transcript] = await Promise.all([
          api<Session & { messages: ChatMessage[] }>(`/sessions/${sessionId}`),
          api<Run[]>(`/sessions/${sessionId}/runs`),
          withTranscript
            ? api<RunEvent[]>(`/sessions/${sessionId}/transcript-events`)
            : Promise.resolve([]),
        ]);
        if (!mounted.current) return;
        setMessages(session.messages);
        setSessionAgent(session.agent_id);
        setRuns(list);
        if (transcript.length) setEvents((old) => mergeEvents(old, transcript));
        const latest = list.at(-1);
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
    source.onopen = () => setConnected(true);
    source.onerror = () => setConnected(false);
    source.addEventListener("run_event", (event: MessageEvent<string>) => {
      let item: RunEvent;
      try {
        item = JSON.parse(event.data) as RunEvent;
      } catch {
        return;
      }
      if (item.run_id !== runId) return;
      setEvents((old) =>
        old.some((entry) => entry.run_id === item.run_id && entry.seq === item.seq)
          ? old
          : [...old, item],
      );
      setRun((old) =>
        !old || old.id !== runId || old.seq >= item.seq
          ? old
          : {
              ...old,
              seq: item.seq,
              output:
                item.kind === "message.completed"
                  ? (item.data.text ?? old.output)
                  : old.output + (item.kind === "message.delta" ? (item.data.text ?? "") : ""),
              status:
                item.kind === "question.required"
                  ? "waiting_input"
                  : (item.kind === "question.completed" || item.kind === "question.cancelled") &&
                      old.status === "waiting_input"
                    ? "running"
                    : (item.data.status ?? old.status),
              error_code: item.data.error_code ?? old.error_code,
            },
      );
      if (item.kind === "run.finished") {
        source.close();
        setConnected(true);
        void load();
        onChangedRef.current();
      }
    });
    return () => source.close();
  }, [authBlocked, runId, runActive, load]);
  async function send(message: string, retryOf?: string) {
    if (sendLock.current || isActive(run)) return;
    sendLock.current = true;
    cancelRequested.current = false;
    setSending(true);
    setError("");
    setRequestId(null);
    setTraceId(null);
    if (!retryOf && mounted.current) {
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
      });
    }
    try {
      const id =
        pending.current?.sessionId ??
        sessionId ??
        (
          await api<Session>("/sessions", {
            method: "POST",
            body: JSON.stringify({ agent_id: agentId }),
          })
        ).id;
      const key =
        pending.current?.message === message && pending.current.retryOf === retryOf
          ? pending.current.key
          : crypto.randomUUID();
      pending.current = { sessionId: id, message, key, retryOf };
      const created = await api<Run>(`/sessions/${id}/runs`, {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body: JSON.stringify({ message, retry_of: retryOf ?? null }),
      });
      pending.current = null;
      if (mounted.current) {
        setRun(created);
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
        setError(errorText(failure));
        setRequestId(failure instanceof ApiError ? failure.requestId : null);
        setTraceId(failure instanceof ApiError ? failure.traceId : null);
      }
    } finally {
      sendLock.current = false;
      cancelRequested.current = false;
      if (mounted.current) setSending(false);
    }
  }
  async function respondToConfirmation(confirmationId: string, approved: boolean, note?: string) {
    const cleanNote = note?.trim() ? note.trim() : null;
    const signature = `${confirmationId}:${approved ? "1" : "0"}:${cleanNote ?? ""}`;
    let key = decisionKeys.current.get(signature);
    if (!key) {
      key = crypto.randomUUID();
      decisionKeys.current.set(signature, key);
    }
    try {
      setError("");
      setRequestId(null);
      setTraceId(null);
      await api(`/confirmations/${encodeURIComponent(confirmationId)}/decision`, {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body: JSON.stringify({ approved, note: cleanNote }),
      });
      await load();
      onChangedRef.current();
    } catch (failure) {
      const messageText = errorText(failure);
      if (mounted.current) {
        if (failure instanceof ApiError && failure.code === "user_auth_required") {
          onAuthRequiredRef.current?.();
          throw new Error(messageText, { cause: failure });
        }
        setError(messageText);
        setRequestId(failure instanceof ApiError ? failure.requestId : null);
        setTraceId(failure instanceof ApiError ? failure.traceId : null);
        void load();
      }
      throw new Error(messageText, { cause: failure });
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
      setTraceId(failure instanceof ApiError ? failure.traceId : null);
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
        ["question.completed", "question.cancelled"].includes(event.kind) &&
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
    };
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
  return {
    messages,
    runs,
    run,
    events,
    error,
    requestId,
    traceId,
    loading,
    sending,
    connected,
    sessionAgent,
    send,
    cancel,
    respondToConfirmation,
    respondToQuestion,
    reload: load,
    resend: () =>
      pending.current ? send(pending.current.message, pending.current.retryOf) : load(),
  };
}
