"""Read-only checks for Supabase sync setup; never uploads learning data."""
from __future__ import annotations

import httpx

from api.services.sync_cloud import SyncCloudClient, SyncCloudError, load_cloud_config


def main() -> int:
    try:
        settings = load_cloud_config()
        with httpx.Client() as client:
            protocol = SyncCloudClient(settings, client).protocol()
            print(f"Supabase 连接正常，同步协议版本 {protocol['protocol']}")
            auth = client.get(
                settings.url + "/auth/v1/settings",
                headers={"apikey": settings.publishable_key},
                timeout=15, follow_redirects=False,
            )
            if auth.status_code != 200:
                raise SyncCloudError("无法读取云端登录设置")
            try:
                email_enabled = auth.json().get("external", {}).get("email") is True
            except (ValueError, AttributeError):
                email_enabled = False
            if not email_enabled:
                raise SyncCloudError("云端尚未启用邮箱登录")
            print("邮箱登录已启用")
            # Public app keys must never grant anonymous access to records.
            for path, method, body in (
                ("/rest/v1/learning_sync_events?select=event_id&limit=1", "GET", None),
                ("/rest/v1/rpc/learning_sync_pull", "POST", {}),
                ("/rest/v1/rpc/learning_sync_push", "POST", {"events": []}),
            ):
                response = client.request(
                    method, settings.url + path, json=body,
                    headers={"apikey": settings.publishable_key},
                    timeout=15, follow_redirects=False,
                )
                if response.status_code not in {401, 403}:
                    raise SyncCloudError("匿名访问限制未通过，请检查数据库迁移与授权")
            print("匿名用户无法读写同步记录，权限检查通过")
            print("本命令没有上传学习资料；此检查只验证云端配置，不执行账号同步")
        return 0
    except (SyncCloudError, httpx.HTTPError) as error:
        detail = str(error) if isinstance(error, SyncCloudError) else "Supabase 网络请求失败"
        print(f"同步配置检查失败：{detail}")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
