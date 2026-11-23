"""Private document processing service. One process owns the local SDK stores."""

import asyncio
import hmac
import json
import logging
import os
import sys
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from starlette.responses import JSONResponse

from eap_rag.content import Element
from eap_rag.engine import ALLOWED_HOSTS, build_release, purge_document, search_release
from eap_rag.models import ModelClient, ModelResponseError

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
PARSE_LOCK = asyncio.Lock()
IMAGE_DESCRIPTION_CONCURRENCY = 3
ROOT = Path(os.environ.get("EAP_KNOWLEDGE_STORAGE_DIR", "/var/lib/eap/knowledge")).resolve()
TOKEN = os.environ.get("EAP_RAG_TOKEN", "")
logger = logging.getLogger("eap.rag")


def _image_description_prompt(heading: str, caption: str) -> str:
    return (
        "描述这张文档图片中可见的文字、数量、位置、连线和箭头。"
        "只描述可见信息，未标注的设备类型、部件用途和型号不要推断。"
        "保留图中的编码与单位，使用中文，控制在600字以内。"
        f"\n所属章节 {heading}\n图注 {caption}"
    )


def storage_path(key: str) -> Path:
    path = (ROOT / key).resolve()
    if not path.is_relative_to(ROOT) or path == ROOT:
        raise ValueError("文件路径无效。")
    return path


@app.middleware("http")
async def protect(request: Request, call_next):
    if request.url.path != "/healthz" and (
        not TOKEN or not hmac.compare_digest(request.headers.get("X-EAP-RAG-Token", ""), TOKEN)
    ):
        return JSONResponse({"error": "知识处理服务认证失败。"}, status_code=403)
    try:
        return await call_next(request)
    except ModelResponseError as error:
        logger.error("rag.model_response_failed code=%s", error.code)
        return JSONResponse({"error": {"code": error.code, "message": str(error)}}, status_code=502)
    except Exception as error:  # noqa: BLE001 -- private HTTP boundary never returns provider bodies.
        logger.error("rag.operation_failed type=%s", type(error).__name__)
        return JSONResponse({"error": "文档处理失败，请检查模型配置后重试。"}, status_code=502)


@app.get("/healthz")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/prepare")
async def prepare(payload: dict[str, Any]) -> dict[str, Any]:
    source = storage_path(payload["source_key"])
    destination = storage_path(payload["output_key"])
    max_chars = int(payload.get("max_chars", 1600))
    if not 100 <= max_chars <= 4000 or not source.is_file():
        raise HTTPException(422, "文件或切片参数无效。")
    async with PARSE_LOCK:
        # A real source filename lets Docling select PDF/DOCX pipelines.
        working = destination / "input"
        working.mkdir(parents=True, exist_ok=True)
        filename = Path(payload["filename"]).name
        named_source = working / filename
        await asyncio.to_thread(named_source.write_bytes, source.read_bytes())
        process = await asyncio.create_subprocess_exec(
            sys.executable,
            "-m",
            "eap_rag.parse_cli",
            str(named_source),
            str(destination),
            payload["media_type"],
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.DEVNULL,
        )
        try:
            async with asyncio.timeout(1200):
                code = await process.wait()
        except BaseException:
            process.kill()
            await process.wait()
            raise
        if code:
            raise ValueError("文档解析失败。")
    result = json.loads((destination / "parsed.json").read_text(encoding="utf-8"))
    vision_config = payload.get("providers", {}).get("vision")
    elements = [Element.model_validate(element) for element in result["elements"]]
    warnings = []
    if vision_config and result["assets"]:
        progress = storage_path(payload["progress_key"]) if payload.get("progress_key") else None
        if progress and progress.parent != destination:
            raise ValueError("图片进度文件路径无效。")
        total_images = len(result["assets"])
        completed_images = 0

        def report_progress() -> None:
            if progress:
                temporary = progress.with_suffix(".tmp")
                try:
                    temporary.write_text(
                        json.dumps({"completed": completed_images, "total": total_images}),
                        encoding="utf-8",
                    )
                    temporary.replace(progress)
                except OSError:
                    logger.warning("rag.image_progress_unavailable")

        report_progress()
        vision = ModelClient(vision_config, ALLOWED_HOSTS)
        semaphore = asyncio.Semaphore(IMAGE_DESCRIPTION_CONCURRENCY)
        image_elements = [
            element
            for element in elements
            if element.kind == "image" and element.asset_id is not None
        ]
        image_warnings: list[str | None] = [None] * len(image_elements)

        async def describe_one(idx: int, element: Element) -> None:
            nonlocal completed_images
            assert element.asset_id is not None
            try:
                async with semaphore:
                    element.content = await vision.complete(
                        _image_description_prompt(element.heading, element.content),
                        image=destination / (element.asset_id + ".png"),
                    )
            except Exception as error:  # noqa: BLE001 -- preserve extracted images on provider failure.
                logger.warning("rag.image_description_failed type=%s", type(error).__name__)
                image_warnings[idx] = (
                    f"图片 {element.asset_id} 描述生成失败，已保留原图与图注，请手动补充描述或点击重新生成描述。"
                )
            finally:
                completed_images += 1
                report_progress()

        try:
            await asyncio.gather(
                *(describe_one(idx, element) for idx, element in enumerate(image_elements))
            )
            warnings.extend(message for message in image_warnings if message is not None)
        finally:
            await vision.close()
    result["elements"] = [element.model_dump() for element in elements]
    result["warnings"] = warnings + (
        ["图片已提取。配置视觉模型后可重新解析并生成图片描述。"]
        if not vision_config and result["assets"]
        else []
    )
    return result


@app.post("/describe-image")
async def describe_image(payload: dict[str, Any]) -> dict[str, str]:
    image_path = storage_path(payload["asset_key"])
    if not image_path.is_file():
        raise HTTPException(404, "文档图片不存在。")
    vision_config = payload.get("providers", {}).get("vision")
    if not vision_config:
        raise HTTPException(422, "请先配置图片描述模型。")
    vision = ModelClient(vision_config, ALLOWED_HOSTS)
    try:
        description = await vision.complete(
            _image_description_prompt(
                str(payload.get("heading") or ""),
                str(payload.get("caption") or "文档图片"),
            ),
            image=image_path,
        )
    finally:
        await vision.close()
    return {"description": description}


@app.post("/releases")
async def publish(payload: dict[str, Any]) -> dict[str, Any]:
    return await build_release(payload)


@app.post("/search")
async def search(payload: dict[str, Any]) -> dict[str, Any]:
    return {"items": await search_release(payload)}


@app.post("/purge-document")
async def purge(payload: dict[str, Any]) -> dict[str, int]:
    return await purge_document(payload)
