"""Explicit live model acceptance against a running API. Consumes model tokens."""

import getpass
import json
import os
import time
from pathlib import Path
from uuid import uuid4

import httpx


def main():
    with httpx.Client(base_url="http://127.0.0.1:8000/api/v1", timeout=75) as client:
        password = os.environ.get("EAP_TEST_PASSWORD") or getpass.getpass(
            "本地 Chat 用户密码："
        )
        client.post(
            "/auth/login",
            json={
                "username": os.environ.get("EAP_TEST_USERNAME", "local-user"),
                "password": password,
            },
        ).raise_for_status()
        response = client.post("/sessions", json={"title": "P1 实际模型验收"})
        response.raise_for_status()
        session = response.json()
        path = f"/sessions/{session['id']}/runs"
        payload = {
            "message": "请调用 MES 工具查询 WO-20261106-001 的进度和数量，说明是模拟数据。"
        }
        headers = {"Idempotency-Key": str(uuid4())}
        first = client.post(path, json=payload, headers=headers)
        first.raise_for_status()
        run = first.json()
        replay = client.post(path, json=payload, headers=headers)
        assert replay.json()["id"] == run["id"]
        conflict = client.post(path, json={"message": "different"}, headers=headers)
        assert conflict.status_code == 409
        busy = client.post(
            path, json=payload, headers={"Idempotency-Key": str(uuid4())}
        )
        assert busy.status_code == 409
        # Disconnect after one event. Run must continue without this subscription.
        with client.stream("GET", f"/runs/{run['id']}/events") as stream:
            for line in stream.iter_lines():
                if line.startswith("id:"):
                    break

        def wait(run_id):
            deadline = time.monotonic() + 75
            while time.monotonic() < deadline:
                state = client.get(f"/runs/{run_id}").json()
                if state["status"] in {
                    "succeeded",
                    "failed",
                    "cancelled",
                    "interrupted",
                }:
                    return state
                time.sleep(0.2)
            raise AssertionError("run did not finish")

        done = wait(run["id"])
        assert done["status"] == "succeeded", done["error_code"]
        assert "64" in done["output"] and "模拟" in done["output"]
        events = client.get(f"/runs/{run['id']}/events").text
        assert (
            "tool.completed" in events
            and "message.delta" in events
            and "run.finished" in events
        )
        transcript = client.get(f"/sessions/{session['id']}/transcript-events")
        transcript.raise_for_status()
        parts = transcript.json()
        completed = next(
            event for event in parts if event["kind"] == "message.completed"
        )
        assert completed["data"]["text"] == done["output"]
        if done["snapshot"].get("thinking"):
            assert any(event["kind"] == "reasoning.delta" for event in parts)
        suffix = client.get(
            f"/runs/{run['id']}/events", headers={"Last-Event-ID": "3"}
        ).text
        ids = [int(line[3:]) for line in suffix.splitlines() if line.startswith("id:")]
        assert ids and min(ids) > 3 and ids == sorted(set(ids))
        follow = client.post(
            path,
            json={"message": "根据刚才查询到的工单数量，还剩多少件没有完成？"},
            headers={"Idempotency-Key": str(uuid4())},
        ).json()
        followed = wait(follow["id"])
        assert followed["status"] == "succeeded" and "180" in followed["output"]
        cancelling = client.post(
            path,
            json={"message": "请详细介绍生产管理，至少一千字。"},
            headers={"Idempotency-Key": str(uuid4())},
        ).json()
        cancel = client.post(f"/runs/{cancelling['id']}/cancel")
        assert cancel.status_code == 200 and cancel.json()["status"] == "cancelled"
        messages = client.get(f"/sessions/{session['id']}").json()["messages"]
        assert len(messages) >= 5
        Path(".local").mkdir(exist_ok=True)
        Path(".local/live-session.json").write_text(
            json.dumps(
                {
                    "session_id": session["id"],
                    "run_id": run["id"],
                    "followup_id": follow["id"],
                    "message_count": len(messages),
                }
            ),
            encoding="utf-8",
        )
        print(
            "PASS: live DeepSeek -> MCP -> streamed reply -> durable messages; idempotency/conflict, SSE disconnect/replay, follow-up=180, cancellation"
        )


if __name__ == "__main__":
    main()
