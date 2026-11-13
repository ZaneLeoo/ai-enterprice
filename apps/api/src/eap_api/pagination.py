"""Validated control-plane list queries and SQL pagination."""

from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, Any

from fastapi import Depends, Query
from psycopg import sql
from pydantic import BaseModel

from eap_api.data_access import Conn, fetch_all, fetch_one


class PageView[ViewT: BaseModel](BaseModel):
    items: list[ViewT]
    total: int
    page: int
    page_size: int


@dataclass
class CatalogQuery:
    page: Annotated[int | None, Query(ge=1, le=1000000)] = None
    page_size: Annotated[int, Query(ge=1, le=100)] = 9
    keyword: Annotated[str | None, Query(max_length=200, pattern=r"^[^\x00]*$")] = None
    enabled: bool | None = None


CatalogQueryDep = Annotated[CatalogQuery, Depends()]


async def page_query(
    conn: Conn,
    *,
    select: sql.SQL | sql.Composed,
    params: tuple[object, ...],
    order: sql.SQL,
    page: int,
    page_size: int,
) -> tuple[list[dict[str, Any]], int, int]:
    count = await fetch_one(
        conn, sql.SQL("SELECT count(*)::int AS total FROM ({}) rows").format(select), params
    )
    total = int(count["total"]) if count else 0
    current = min(page, max(1, (total + page_size - 1) // page_size))
    rows = await fetch_all(
        conn,
        select + order + sql.SQL(" LIMIT %s OFFSET %s"),
        (*params, page_size, (current - 1) * page_size),
    )
    return rows, total, current


async def catalog_list[ViewT: BaseModel](
    conn: Conn,
    model: type[ViewT],
    query: CatalogQuery,
    *,
    select: sql.SQL | sql.Composed,
    params: tuple[object, ...],
    order: sql.SQL,
) -> list[ViewT] | PageView[ViewT]:
    if query.page is None:
        rows = await fetch_all(conn, select + order, params)
        return [model.model_validate(row) for row in rows]
    rows, total, current = await page_query(
        conn,
        select=select,
        params=params,
        order=order,
        page=query.page,
        page_size=query.page_size,
    )
    return PageView[ViewT](
        items=[model.model_validate(row) for row in rows],
        total=total,
        page=current,
        page_size=query.page_size,
    )


def created_filter(alias: str) -> sql.Composed:
    return sql.SQL(
        " AND (%s::timestamptz IS NULL OR {}.created_at >= %s::timestamptz)"
        " AND (%s::timestamptz IS NULL OR {}.created_at < %s::timestamptz) "
    ).format(sql.Identifier(alias), sql.Identifier(alias))


def created_params(start: datetime | None, end: datetime | None) -> tuple[datetime | None, ...]:
    return start, start, end, end
