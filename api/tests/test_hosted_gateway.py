from fastapi.testclient import TestClient


def test_hosted_visitor_sees_login_not_an_anonymous_learning_space(tmp_path, monkeypatch):
    from hosted.gateway import create_site
    origin = 'http://127.0.0.1:8000'
    dist = tmp_path / 'dist'
    dist.mkdir()
    (dist / 'index.html').write_text('<html><head></head><body>词汇内化</body></html>')
    with TestClient(create_site(tmp_path / 'state', origin, dist), base_url=origin, follow_redirects=False) as client:
        assert client.get('/').headers['location'] == '/account/login'
        denied = client.get('/api/learning/sets')
        assert denied.status_code == 401
        assert 'no-store' in denied.headers['cache-control']
