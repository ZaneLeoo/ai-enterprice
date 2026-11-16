"""Export schemas without starting application services or reading deployment secrets."""

import json

from eap_api.chat_contract import run_event_adapter
from eap_api.config import Settings
from eap_api.main import create_app
from eap_api.schemas import ErrorResponse


def main() -> None:
    # model_construct uses declared defaults without reading environment values.
    # Lifespan is never entered, so no database, worker or provider is started.
    app = create_app(Settings.model_construct(environment="test", chat_enabled=False))
    print(
        json.dumps(
            {
                "openapi": app.openapi(),
                "run_event": run_event_adapter.json_schema(mode="serialization"),
                "error_response": ErrorResponse.model_json_schema(mode="serialization"),
            },
            ensure_ascii=False,
            sort_keys=True,
        )
    )


if __name__ == "__main__":
    main()
