"""Explicit paid streaming check with the deployment model and a tool-capable Agent.

    docker compose run --rm --no-deps -T -v "${PWD}/scripts:/checks:ro" api \
      /app/.venv/bin/python /checks/verify-streaming-live.py

No account/password changes, chat data or provider drafts are printed or stored.
"""

import asyncio
import json
import logging
from time import perf_counter

from eap_api.agent_runtime import AgentRuntime, AgentSettings
from eap_api.events import event_sink
from eap_api.model_config import load_model_settings
from eap_api.tools import calculator


async def main():
    logging.getLogger("eap.api").setLevel(logging.WARNING)
    settings = load_model_settings()
    runtime = AgentRuntime(
        settings,
        AgentSettings(timeout_seconds=120, max_output_tokens=768),
        tools=[calculator],
    )
    deltas = []
    process_ids = set()
    answer_ids = set()
    started = perf_counter()

    async def capture(kind, data):
        if kind == "message.delta":
            deltas.append((perf_counter() - started, len(data["text"])))
            answer_ids.add(data["part_id"])
        elif kind == "message.segment.completed":
            process_ids.add(data["part_id"])

    token = event_sink.set(capture)
    try:
        reply = await runtime.invoke(
            "请用中文写一篇约250字的电脑日常维护建议，分三个自然段，直接回答即可，无需调用工具。",
            stream=True,
        )
        assert len(deltas) > 1, "Expected multiple provider deltas before the final answer"
        assert not answer_ids.intersection(process_ids), "Process and answer IDs must differ"
        assert sum(size for _, size in deltas) == len(reply.reply)
        print(
            json.dumps(
                {
                    "provider": settings.resolved_provider,
                    "model": settings.name,
                    "delta_count": len(deltas),
                    "output_chars": len(reply.reply),
                    "first_text_ms": round(deltas[0][0] * 1000),
                    "last_text_ms": round(deltas[-1][0] * 1000),
                    "elapsed_ms": round((perf_counter() - started) * 1000),
                    "shared_process_answer_ids": 0,
                }
            )
        )
    finally:
        event_sink.reset(token)
        await runtime.aclose()


if __name__ == "__main__":
    asyncio.run(main())
