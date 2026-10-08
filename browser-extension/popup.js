"use strict";

const byId = (id) => document.getElementById(id);
const status = byId("status");
let activeTab = null;
let currentHost = "";
let siteEnabled = false;

async function send(message) {
  const response = await browser.runtime.sendMessage(message);
  return response;
}

function showStatus(message, isError = true) {
  status.textContent = message || "";
  status.style.color = isError ? "#9a493b" : "#29594e";
}

async function refresh() {
  showStatus("");
  activeTab = (await browser.tabs.query({ active: true, currentWindow: true }))[0] || null;
  const config = await send({ type: "get-config" });
  byId("apiBase").value = config.apiBase;
  byId("connectionStatus").textContent = config.localDataConnected
    ? "已连接本机匿名学习数据。"
    : "连接后会复用本机应用的匿名学习项和阅读进度。";
  byId("connectLocal").textContent = config.localDataConnected ? "重新连接本机学习数据" : "连接本机现有学习数据";
  byId("siteControl").hidden = !config.localDataConnected;

  const site = await send({ type: "get-site-state", href: activeTab && activeTab.url });
  currentHost = site.host;
  siteEnabled = site.enabled;
  byId("siteHost").textContent = currentHost || "此页面不支持";
  byId("toggleSite").disabled = !config.localDataConnected || !currentHost;
  byId("toggleSite").textContent = siteEnabled ? "关闭此网站的混合阅读" : "开启混合阅读";
  byId("toggleSite").classList.toggle("enabled", siteEnabled);
}

byId("connectLocal").addEventListener("click", async () => {
  try {
    const result = await send({ type: "connect-local-data", apiBase: byId("apiBase").value.trim() });
    await refresh();
    showStatus(`已连接本机数据（${result.itemCount} 个学习项）`, false);
  } catch (error) {
    showStatus(error.message || "无法连接本机学习数据");
  }
});

byId("saveApi").addEventListener("click", async () => {
  try {
    await send({ type: "save-api-base", apiBase: byId("apiBase").value.trim() });
    await refresh();
    showStatus("本机学习 API 地址已保存", false);
  } catch (error) {
    showStatus(error.message || "API 地址无效");
  }
});

byId("toggleSite").addEventListener("click", async () => {
  try {
    const result = await send({
      type: "toggle-site",
      href: activeTab && activeTab.url,
      tabId: activeTab && activeTab.id,
      enabled: !siteEnabled,
    });
    siteEnabled = result.enabled;
    await refresh();
    showStatus(siteEnabled ? "此网站已开启" : "此网站已关闭", false);
  } catch (error) {
    showStatus(error.message || "无法更新网站设置");
  }
});

void refresh().catch((error) => showStatus(error.message || "扩展初始化失败"));
