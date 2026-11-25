"""Generate or verify all web/admin/desktop brand icons from assets/brand/logo.png."""

from __future__ import annotations

import io
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
MASTER_PATH = ROOT / "assets" / "brand" / "logo.png"

PNG_TARGETS: tuple[tuple[Path, int], ...] = (
    (ROOT / "apps" / "chat" / "public" / "brand-mark.png", 256),
    (ROOT / "apps" / "chat" / "public" / "favicon.png", 64),
    (ROOT / "apps" / "admin" / "public" / "brand-mark.png", 256),
    (ROOT / "apps" / "admin" / "public" / "favicon.png", 64),
    (ROOT / "apps" / "desktop" / "assets" / "icon.png", 256),
)

ICO_TARGET = ROOT / "apps" / "desktop" / "assets" / "icon.ico"
ICO_SIZES: list[tuple[int, int]] = [
    (16, 16),
    (24, 24),
    (32, 32),
    (48, 48),
    (64, 64),
    (128, 128),
    (256, 256),
]


def load_square_master(path: Path) -> Image.Image:
    if not path.is_file():
        raise FileNotFoundError(f"缺少品牌主源图：{path.relative_to(ROOT)}")
    image = Image.open(path).convert("RGBA")
    width, height = image.size
    if width == height:
        return image
    side = max(width, height)
    square = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    square.alpha_composite(image, ((side - width) // 2, (side - height) // 2))
    return square


def render_png_bytes(master: Image.Image, size: int) -> bytes:
    resized = master.resize((size, size), Image.Resampling.LANCZOS)
    buffer = io.BytesIO()
    resized.save(buffer, format="PNG", optimize=True)
    return buffer.getvalue()


def render_ico_bytes(master: Image.Image) -> bytes:
    base = master.resize((256, 256), Image.Resampling.LANCZOS)
    buffer = io.BytesIO()
    base.save(buffer, format="ICO", sizes=ICO_SIZES)
    return buffer.getvalue()


def main(argv: list[str]) -> int:
    check_mode = "--check" in argv
    master = load_square_master(MASTER_PATH)

    png_cache: dict[int, bytes] = {}
    outputs: list[tuple[Path, bytes]] = []
    for target, size in PNG_TARGETS:
        if size not in png_cache:
            png_cache[size] = render_png_bytes(master, size)
        outputs.append((target, png_cache[size]))
    outputs.append((ICO_TARGET, render_ico_bytes(master)))

    stale: list[str] = []
    for target, payload in outputs:
        rel = target.relative_to(ROOT).as_posix()
        if check_mode:
            existing = target.read_bytes() if target.is_file() else b""
            if existing != payload:
                stale.append(rel)
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(payload)

    if check_mode:
        if stale:
            for rel in stale:
                print(
                    f"品牌图标未与 assets/brand/logo.png 同步：{rel}", file=sys.stderr
                )
            print("请运行 pnpm brand:sync 并提交更新后的图标文件。", file=sys.stderr)
            return 1
        print("全端品牌图标与 assets/brand/logo.png 一致。")
        return 0

    print(f"已从 assets/brand/logo.png 同步生成 {len(outputs)} 个全端品牌图标。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
