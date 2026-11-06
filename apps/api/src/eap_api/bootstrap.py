"""Single-host development startup: migrate before accepting traffic."""

import uvicorn
from alembic import command
from alembic.config import Config


def main() -> None:
    command.upgrade(Config("alembic.ini"), "head")
    uvicorn.run(
        "eap_api.main:create_app", factory=True, host="0.0.0.0", port=8000, access_log=False
    )


if __name__ == "__main__":
    main()
