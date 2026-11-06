"""Accept text-only Agent Skills, without unpacking anything to disk."""

import hashlib
import json
import re
import stat
from dataclasses import dataclass
from io import BytesIO
from pathlib import PurePosixPath
from typing import cast
from zipfile import ZIP_DEFLATED, ZIP_STORED, BadZipFile, ZipFile
from zlib import error as ZipCompressionError

import yaml

from eap_api.control_errors import ControlError

MAX_UPLOAD = 768 * 1024
MAX_CONTENT = 256 * 1024
MAX_ENTRIES = 64
NAME = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*\Z")
PATH_SEGMENT = re.compile(r"[\w.-]{1,100}\Z")
REFERENCE_EXTENSIONS = {".md", ".txt", ".json", ".yaml", ".yml", ".csv"}


@dataclass(frozen=True)
class SkillPackage:
    name: str
    description: str
    documents: dict[str, str]
    content_hash: str


def invalid(message: str) -> ControlError:
    return ControlError(422, "invalid_skill_package", message)


def read_skill_package(data: bytes) -> SkillPackage:
    if len(data) > MAX_UPLOAD:
        raise ControlError(413, "skill_upload_too_large", "Skill ZIP 不得超过 768 KiB。")
    documents: dict[str, str] = {}
    seen: set[str] = set()
    try:
        with ZipFile(BytesIO(data)) as archive:
            entries = archive.infolist()
            if (
                len(entries) > MAX_ENTRIES
                or sum(entry.file_size for entry in entries) > MAX_CONTENT
            ):
                raise invalid("Skill 文件数或解压后体积超出限制。")
            for entry in entries:
                path = entry.orig_filename.removesuffix("/")
                parts = path.split("/")
                mode = stat.S_IFMT(entry.external_attr >> 16)
                if (
                    len(parts) > 8
                    or len(path) > 220
                    or any(
                        part in {".", ".."} or not PATH_SEGMENT.fullmatch(part) for part in parts
                    )
                    or path.casefold() in seen
                    or mode not in {0, stat.S_IFREG, stat.S_IFDIR}
                    or entry.flag_bits & 1
                    or entry.compress_type not in {ZIP_STORED, ZIP_DEFLATED}
                ):
                    raise invalid("ZIP 含有不安全的路径、重复文件或不支持的条目。")
                seen.add(path.casefold())
                if not entry.is_dir():
                    document = archive.read(entry).decode("utf-8-sig")
                    if "\0" in document:
                        raise invalid("Skill 文件必须是 UTF-8 文本。")
                    documents[path] = document
    except (BadZipFile, UnicodeError, ZipCompressionError, NotImplementedError, RuntimeError):
        raise invalid("请上传有效的 ZIP，包内文件须使用 UTF-8。") from None

    manifests = [path for path in documents if path.split("/")[-1] == "SKILL.md"]
    if len(manifests) != 1 or manifests[0].count("/") > 1:
        raise invalid("包根目录或唯一顶层目录下须有一个 SKILL.md。")
    folder = manifests[0].removesuffix("SKILL.md")
    if any(not path.startswith(folder) for path in documents):
        raise invalid("ZIP 中只能包含一个 Skill 目录。")
    documents = {path.removeprefix(folder): value for path, value in documents.items()}
    for path in documents:
        if path != "SKILL.md" and (
            not path.startswith("references/")
            or PurePosixPath(path).suffix.lower() not in REFERENCE_EXTENSIONS
        ):
            raise invalid("仅允许 SKILL.md 和 references/ 内的文本参考资料。")

    lines = documents["SKILL.md"].splitlines()
    if not lines or lines[0] != "---":
        raise invalid("SKILL.md 顶部须包含 name 和 description。")
    try:
        boundary = lines.index("---", 1)
        frontmatter = "\n".join(lines[1:boundary])
        if len(frontmatter) > 4096 or not any(line.strip() for line in lines[boundary + 1 :]):
            raise invalid("SKILL.md 须提供精简的头部和非空工作说明。")
        metadata: object = yaml.safe_load(frontmatter)
    except (ValueError, yaml.YAMLError, RecursionError):
        raise invalid("SKILL.md 的 YAML 头部无效。") from None
    if not isinstance(metadata, dict):
        raise invalid("SKILL.md 顶部须包含 name 和 description。")
    fields = cast(dict[object, object], metadata)
    name, description = fields.get("name"), fields.get("description")
    if not isinstance(name, str) or len(name) > 64 or not NAME.fullmatch(name):
        raise invalid("SKILL.md 的 name 须为小写字母、数字与单个连字符，长度为 1–64 个字符。")
    if folder and folder != f"{name}/":
        raise invalid(
            f"ZIP 内顶层目录「{folder.removesuffix('/')}」与 SKILL.md 的 name「{name}」不一致，"
            f"请将顶层目录改为「{name}」，或修改 name 与目录保持一致。"
        )
    if (
        not isinstance(description, str)
        or not 1 <= len(description.strip()) <= 1024
        or any(ord(char) == 0 or 0xD800 <= ord(char) <= 0xDFFF for char in description)
    ):
        raise invalid("SKILL.md 的 description 须为非空文本，去除首尾空白后长度为 1–1024 个字符。")
    content_hash = hashlib.sha256(
        json.dumps(documents, sort_keys=True, ensure_ascii=False).encode()
    ).hexdigest()
    return SkillPackage(name, description.strip(), documents, content_hash)
