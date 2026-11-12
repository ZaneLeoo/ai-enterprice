"""Start the durable Run Worker after applying local database migrations."""

import asyncio

from alembic import command
from alembic.config import Config

from eap_api.run_worker import serve_run_worker


def main() -> None:
    command.upgrade(Config("alembic.ini"), "head")
    asyncio.run(serve_run_worker())


if __name__ == "__main__":
    main()
