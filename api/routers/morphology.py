from __future__ import annotations

from fastapi import APIRouter, Depends, Query

from api import deps
from api.routers import auth
from api.services import morphology as morphology_service

router = APIRouter()


@router.get("/api/morphology")
def lookup_morphology(
    text: str = Query(min_length=1, max_length=255),
    user_id: str | None = Depends(auth.optional_user),
) -> dict:
    """Return reviewed morphology and existing related learning items without changing learning state."""
    with deps.connect() as conn:
        return morphology_service.get_morphology(conn, text, user_id)
