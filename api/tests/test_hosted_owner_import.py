"""The operator can carry only their own offline profile across, preserving rollback."""
import asyncio
from pathlib import Path

import pytest

from api.tests.helpers import hosted_worker_options
from desktop.data import create_backup
from hosted.accounts import Accounts
from hosted.owner_import import import_owner
from hosted.workers import Workspaces


@pytest.mark.hosted
def test_offline_owner_import_keeps_recovery_and_other_learners(tmp_path):
    source, server = tmp_path/'fake-desktop', tmp_path/'hosted'
    worker_opts = hosted_worker_options(tmp_path)
    accounts=Accounts(server)
    def sign(email, owner):
        value=accounts.register(email, 'not-a-real-password123', accounts.invite(owner=owner), None)
        return accounts.learner(value).id
    owner=sign('owner@example.test',True);friend=sign('friend@example.test',False)
    async def create(root,key,name):
        async with Workspaces(root, **worker_opts) as spaces:
            async with spaces.use(key) as c:
                result=await c.post('/api/items',json={'text':name,'item_type':'word','meaning_zh':'旅途'})
                assert result.status_code==201,result.text
    async def list_terms(key):
        async with Workspaces(server, **worker_opts) as spaces:
            async with spaces.use(key) as c:
                return [i['text'] for i in (await c.get('/api/items')).json()['items']]
    asyncio.run(create(source,'a'*32,'myjourney'))
    saved=create_backup(source/'learners'/('a'*32)/'work',tmp_path/'copy.vocab-backup')
    asyncio.run(create(server,owner,'beforetransfer'))
    asyncio.run(create(server,friend,'anotherjourney'))
    assert not import_owner(server,'owner@example.test',saved)['applied']
    assert 'beforetransfer' in asyncio.run(list_terms(owner))
    with pytest.raises(ValueError,match='站主'): import_owner(server,'friend@example.test',saved,True)
    result=import_owner(server,'owner@example.test',saved,True)
    assert result['results']==0 and result['applied']
    assert 'myjourney' in asyncio.run(list_terms(owner))
    assert 'anotherjourney' in asyncio.run(list_terms(friend))
    import_owner(server,'owner@example.test',Path(result['previousBackup']),True)
    assert 'beforetransfer' in asyncio.run(list_terms(owner))
