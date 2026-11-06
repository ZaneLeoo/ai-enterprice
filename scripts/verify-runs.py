"""Run inside API container against real PostgreSQL; creates isolated test sessions."""

import asyncio
from uuid import uuid4

from eap_api.config import get_settings
from eap_api.run_store import RunStore
from eap_api.store import ChatStore, Identity, StoreError


async def main():
    store = ChatStore(get_settings().database_url.get_secret_value())
    await store.open()
    runs = RunStore(store)
    identity = Identity(user_id="p1-contract-check")
    session = await store.create_session(identity, "Run 契约验证")
    try:
        key = str(uuid4())
        first, second = await asyncio.gather(
            runs.create(session["id"], identity, "test", key, None, {}),
            runs.create(session["id"], identity, "test", key, None, {}),
        )
        assert first[0]["id"] == second[0]["id"]
        assert sum([first[1], second[1]]) == 1
        run = first[0]
        for message, replay_key, code in [("changed", key, "idempotency_conflict"), ("new", str(uuid4()), "session_busy")]:
            try:
                await runs.create(session["id"], identity, message, replay_key, None, {})
                raise AssertionError(code)
            except StoreError as error:
                assert error.code == code
        try:
            await runs.get(run["id"], Identity(user_id="other"))
            raise AssertionError("scope leak")
        except StoreError as error:
            assert error.status == 404
        assert await runs.start(run["id"])
        await asyncio.gather(*[runs.emit(run["id"], "message.delta", {"text": str(n)}) for n in range(10)])
        events = await runs.events(run["id"], 0)
        assert [event["seq"] for event in events] == list(range(1, 13))
        replay = await runs.events(run["id"], 5)
        assert all(event["seq"] > 5 for event in replay)
        await runs.request_cancel(run["id"], identity)
        await runs.finish(run["id"], "succeeded")
        cancelled = await runs.get(run["id"], identity)
        assert cancelled["status"] == "cancelled" and len(cancelled["output"]) == 10
        messages = await store.messages(session["id"], identity)
        assert len(messages) == 2 and messages[-1]["status"] == "partial"
        retry, created = await runs.create(session["id"], identity, "test", str(uuid4()), run["id"], {})
        assert created and retry["id"] != run["id"]
        assert retry["runtime_thread_id"] != run["runtime_thread_id"]
        assert len(await store.messages(session["id"], identity)) == 2
        await runs.finish(retry["id"], "failed", "test_failure")
        print("PASS: real PostgreSQL concurrent idempotency, active-run exclusion, scope, event order/replay, cancellation race, partial output, retry isolation")
    finally:
        await store.close()


asyncio.run(main())
