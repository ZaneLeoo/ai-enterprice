"""Run with python -m eap_api.model_check --env-file .env."""

import argparse
import json
import logging
from pathlib import Path

from eap_api.model_config import ModelConfigurationError, load_model_settings
from eap_api.model_probe import ModelProbeError, probe_model


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="检查服务端模型配置与实际连通性")
    parser.add_argument("--env-file", type=Path, help="显式指定本地配置文件")
    parser.add_argument("--config-only", action="store_true", help="只检查配置，不发送请求")
    args = parser.parse_args(argv)
    # HTTP debug logs can contain request URLs and headers. This standalone CLI
    # reports sanitized outcomes only; it does not configure the API's logging.
    previous_logging_level = logging.root.manager.disable
    logging.disable(logging.CRITICAL)
    try:
        settings = load_model_settings(args.env_file)
        result = (
            {"status": "configured", "connected": False}
            if args.config_only
            else (probe_model(settings).model_dump())
        )
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except ModelConfigurationError as error:
        print(json.dumps({"error": "model_configuration_error", "fields": error.fields}))
        return 2
    except ModelProbeError as error:
        print(json.dumps({"error": error.code, "message": str(error)}, ensure_ascii=False))
        return 3
    finally:
        logging.disable(previous_logging_level)


if __name__ == "__main__":
    raise SystemExit(main())
