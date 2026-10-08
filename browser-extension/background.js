"use strict";

const DEFAULT_API_BASE = "http://127.0.0.1:5174";
const SETTINGS_KEY = "mixedReadingSettings";
const MAX_TRANSLATION_REQUESTS = 2;
let activeTranslations = 0;
const translationQueue = [];

async function requestTranslation(settings, payload) {
  if (activeTranslations >= MAX_TRANSLATION_REQUESTS) {
    await new Promise((resolve) => translationQueue.push(resolve));
  } else {
    activeTranslations++;
  }
  try {
    return await requestApi(settings, "/api/browser-reading/translate", payload);
  } finally {
    // Transfer the slot directly so new messages cannot jump the queue.
    if (translationQueue.length) translationQueue.shift()();
    else activeTranslations--;
  }
}

async function readSettings() {
  const values = await browser.storage.local.get(SETTINGS_KEY);
  const settings = {
    apiBase: DEFAULT_API_BASE,
    localDataConnected: false,
    sites: {},
    ...(values[SETTINGS_KEY] || {}),
  };
  const hadLegacyCredentials = Object.hasOwn(settings, "accessToken") || Object.hasOwn(settings, "userEmail");
  delete settings.accessToken;
  delete settings.userEmail;
  if (hadLegacyCredentials) await saveSettings(settings);
  return settings;
}

async function saveSettings(settings) {
  await browser.storage.local.set({ [SETTINGS_KEY]: settings });
}

function websiteFor(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.hostname : "";
  } catch {
    return "";
  }
}

function normalizeApiBase(value) {
  const parsed = new URL(String(value || DEFAULT_API_BASE).trim());
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("API 地址必须使用 HTTP 或 HTTPS");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("API 地址不能包含账号、密码、查询参数或片段");
  }
  const hostname = parsed.hostname.toLowerCase();
  const ipv4Loopback = hostname.match(/^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  const validIpv4Loopback = ipv4Loopback && ipv4Loopback.slice(1).every((part) => Number(part) <= 255);
  const isLoopback = hostname === "localhost" || hostname === "[::1]" || Boolean(validIpv4Loopback);
  if (!isLoopback) throw new Error("首版只连接本机学习 API，以复用当前学习数据");
  return parsed.toString().replace(/\/+$/, "");
}

async function requestApi(settings, path, payload, method = "POST") {
  const headers = { "Content-Type": "application/json" };
  let response;
  try {
    response = await fetch(`${settings.apiBase}${path}`, {
      method,
      headers,
      body: payload === undefined ? undefined : JSON.stringify(payload),
      signal: AbortSignal.timeout(path === "/api/browser-reading/lookup" ? 15_000 : 10 * 60_000),
    });
  } catch (error) {
    if (error && error.name === "TimeoutError") {
      throw new Error(path === "/api/browser-reading/lookup" ? "本机学习记录查询超时，请重试" : "翻译请求超时，可稍后重试");
    }
    throw new Error("无法连接学习 API，请确认本地服务已启动");
  }

  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.detail || "请求失败，请稍后重试");
  return result;
}

async function deliverSiteState(tabId, enabled) {
  if (!Number.isInteger(tabId)) return;
  try {
    await browser.tabs.sendMessage(tabId, { type: "site-state", enabled });
  } catch {
    try {
      await browser.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    } catch {
      throw new Error("此页面暂不支持扩展脚本，请刷新网页后再试");
    }
  }
}

async function disableConnectedPages() {
  const tabs = await browser.tabs.query({ url: ["http://*/*", "https://*/*"] });
  await Promise.all(tabs.map((tab) => (
    Number.isInteger(tab.id)
      ? browser.tabs.sendMessage(tab.id, { type: "site-state", enabled: false }).catch(() => undefined)
      : undefined
  )));
}

async function handleMessage(message, sender) {
  const settings = await readSettings();
  switch (message && message.type) {
    case "get-config":
      return { apiBase: settings.apiBase, localDataConnected: Boolean(settings.localDataConnected) };
    case "get-site-state": {
      const host = websiteFor(message.href || sender.url || "");
      return {
        host,
        enabled: Boolean(settings.localDataConnected && host && settings.sites[host]),
      };
    }
    case "save-api-base": {
      const apiBase = normalizeApiBase(message.apiBase);
      const apiChanged = apiBase !== settings.apiBase;
      await saveSettings({ ...settings, apiBase, localDataConnected: apiChanged ? false : settings.localDataConnected });
      if (apiChanged) await disableConnectedPages();
      return { apiBase };
    }
    case "connect-local-data": {
      const apiBase = normalizeApiBase(message.apiBase || settings.apiBase);
      const profile = await requestApi({ ...settings, apiBase }, "/api/browser-reading/profile", undefined, "GET");
      if (profile.scope !== "anonymous_local_instance") throw new Error("该 API 未确认本机匿名学习数据空间");
      await saveSettings({ ...settings, apiBase, localDataConnected: true });
      return { connected: true, itemCount: profile.item_count };
    }
    case "toggle-site": {
      if (!settings.localDataConnected) throw new Error("请先连接本机现有学习数据");
      const host = websiteFor(message.href || "");
      if (!host) throw new Error("此页面不支持混合阅读");
      const sites = { ...settings.sites, [host]: Boolean(message.enabled) };
      await saveSettings({ ...settings, sites });
      await deliverSiteState(message.tabId, Boolean(message.enabled));
      return { host, enabled: Boolean(message.enabled) };
    }
    case "translate-sentence":
      return requestTranslation(settings, {
        text: message.text,
        source_language: "auto",
        links: message.links || [],
      });
    case "lookup-term":
      return requestApi(settings, "/api/browser-reading/lookup", { text: message.term });
    case "add-item":
      return requestApi(settings, "/api/items", message.item);
    case "recognize-item":
      return requestApi(settings, `/api/browser-reading/items/${encodeURIComponent(message.itemId)}/recognize`, {});
    default:
      return undefined;
  }
}

browser.runtime.onMessage.addListener((message, sender) => handleMessage(message, sender));
