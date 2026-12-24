"""Real learning HTTP contract, two fresh profiles, no human data or credentials."""
from __future__ import annotations

import asyncio

import pytest

from api.tests.helpers import hosted_worker_options


@pytest.mark.hosted
def test_two_friends_get_independent_learning_sets_after_restart(tmp_path):
    from hosted.workers import Workspaces

    worker_opts = hosted_worker_options(tmp_path)

    async def scenario():
        first, second = '1' * 32, '2' * 32
        async with Workspaces(tmp_path, **worker_opts) as spaces:
            async with spaces.use(first) as client:
                added = await client.post('/api/learning/sets', json={'name': '我的星期三词单', 'entries': [{'text': 'winter'}]})
                assert added.status_code == 201, added.text
                saved_id = added.json()['id']
            async with spaces.use(second) as client:
                own = await client.get('/api/learning/sets')
                assert own.is_success and all(row['id'] != saved_id for row in own.json()['learning_sets'])
        async with Workspaces(tmp_path, **worker_opts) as spaces:
            async with spaces.use(first) as client:
                own = await client.get('/api/learning/sets')
                assert any(row['id'] == saved_id for row in own.json()['learning_sets'])

    asyncio.run(scenario())
