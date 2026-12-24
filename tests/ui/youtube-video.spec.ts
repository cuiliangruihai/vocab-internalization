import { test, expect } from "./fixtures";

// The SDK boundary is isolated so this verifies our lifecycle and commands,
// not third-party streaming availability or the contents of a real video.
const fakeSDK = `
  const probe = document.createElement('pre');
  probe.id = 'youtube-sdk-probe';
  document.body.append(probe);
  const log = (entry) => { probe.textContent += JSON.stringify(entry) + '\\n'; };
  window.YT = { Player: class {
    constructor(mount, options) {
      this.options = options;
      this.time = 0;
      this.frame = document.createElement('iframe');
      mount.replaceWith(this.frame);
      log({ event: 'constructed', videoId: options.videoId, vars: options.playerVars });
      this.ready = () => options.events.onReady({ target: this });
      this.ended = () => options.events.onStateChange({ target: this, data: 0 });
      window.addEventListener('qa-youtube-ready', this.ready);
      window.addEventListener('qa-youtube-ended', this.ended);
    }
    playVideo() { log({ event: 'play', at: this.time }); this.options.events.onStateChange({ target: this, data: 1 }); }
    pauseVideo() { log({ event: 'pause' }); this.options.events.onStateChange({ target: this, data: 2 }); }
    seekTo(time) { this.time = time; log({ event: 'seek', at: time }); }
    setPlaybackRate(rate) { log({ event: 'rate', rate }); }
    getCurrentTime() { return this.time; }
    getDuration() { return 90; }
    getIframe() { return this.frame; }
    destroy() {
      log({ event: 'destroyed' });
      window.removeEventListener('qa-youtube-ready', this.ready);
      window.removeEventListener('qa-youtube-ended', this.ended);
      this.frame.remove();
    }
  } };
  window.onYouTubeIframeAPIReady();
`;

test("在线视频只在请求播放后启动，并保留就绪前的定位和速度", async ({ page }) => {
  let requests = 0;
  await page.route("https://www.youtube.com/iframe_api", async route => {
    requests++;
    await route.fulfill({ contentType: "application/javascript", body: fakeSDK });
  });
  await page.goto("/tests/ui/fixtures/youtube-video.html");
  const probe = page.locator("#youtube-sdk-probe");
  await expect(probe).toContainText('"event":"constructed"');
  await expect(probe).not.toContainText('"event":"play"');
  await page.getByRole("button", { name: "从十二秒播放", exact: true }).click();
  await page.getByRole("button", { name: "调整速度", exact: true }).click();
  await expect(probe).not.toContainText('"event":"play"');
  await page.evaluate(() => window.dispatchEvent(new Event("qa-youtube-ready")));
  await expect(probe).toContainText('"event":"play","at":12');
  await expect(probe).toContainText('"event":"rate","rate":0.75');
  await expect(page.locator("iframe")).toHaveAttribute("title", "测试演讲视频");
  const dimensions = await page.locator("iframe").boundingBox();
  expect(dimensions?.height).toBeGreaterThanOrEqual(200);
  expect(requests).toBe(1);
});

test("暂停取消排队播放，进度轮询在暂停和卸载时停止", async ({ page }) => {
  await page.clock.install();
  await page.route("https://www.youtube.com/iframe_api", route => route.fulfill({ contentType: "application/javascript", body: fakeSDK }));
  await page.goto("/tests/ui/fixtures/youtube-video.html");
  const probe = page.locator("#youtube-sdk-probe");
  const updates = page.getByRole("status", { name: "进度更新次数", exact: true });
  await expect(probe).toContainText('"event":"constructed"');
  await page.getByRole("button", { name: "从十二秒播放", exact: true }).click();
  await page.getByRole("button", { name: "暂停", exact: true }).click();
  await page.evaluate(() => window.dispatchEvent(new Event("qa-youtube-ready")));
  await expect(probe).not.toContainText('"event":"play"');
  await page.getByRole("button", { name: "从十二秒播放", exact: true }).click();
  await page.clock.runFor(750);
  await page.getByRole("button", { name: "暂停", exact: true }).click();
  const stopped = await updates.textContent();
  await page.clock.runFor(1_000);
  await expect(updates).toHaveText(stopped!);
  await page.getByRole("button", { name: "从十二秒播放", exact: true }).click();
  await page.getByRole("button", { name: "卸载播放器", exact: true }).click();
  const unmounted = await updates.textContent();
  await page.clock.runFor(1_000);
  await expect(updates).toHaveText(unmounted!);
  await expect(probe).toContainText('"event":"destroyed"');
});

test("播放器卸载后迟到的脚本不会创建视频，重新打开可复用脚本", async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let requests = 0;
  await page.route("https://www.youtube.com/iframe_api", async route => {
    requests++;
    await gate;
    await route.fulfill({ contentType: "application/javascript", body: fakeSDK });
  });
  try {
    await page.goto("/tests/ui/fixtures/youtube-video.html", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "卸载播放器", exact: true }).click();
    release();
    await expect(page.locator("#youtube-sdk-probe")).toBeAttached();
    await expect(page.locator("#youtube-sdk-probe")).not.toContainText('"event":"constructed"');
    await page.getByRole("button", { name: "重新打开播放器", exact: true }).click();
    await expect(page.locator("#youtube-sdk-probe")).toContainText('"event":"constructed"');
    expect(requests).toBe(1);
  } finally { release(); }
});

test("脚本失败后显示错误并允许重开重试，就绪超时不会一直等待", async ({ page }) => {
  await page.clock.install();
  let requests = 0;
  await page.route("https://www.youtube.com/iframe_api", async route => {
    requests++;
    if (requests === 1) await route.abort();
    else await route.fulfill({ contentType: "application/javascript", body: fakeSDK });
  });
  await page.goto("/tests/ui/fixtures/youtube-video.html");
  await expect(page.getByRole("alert")).toContainText("无法加载在线视频播放器");
  await page.getByRole("button", { name: "卸载播放器", exact: true }).click();
  await page.getByRole("button", { name: "重新打开播放器", exact: true }).click();
  await expect(page.locator("#youtube-sdk-probe")).toContainText('"event":"constructed"');
  await page.clock.runFor(15_001);
  await expect(page.getByRole("alert")).toHaveText("在线视频加载超时，可以打开原视频继续。");
  await page.evaluate(() => window.dispatchEvent(new Event("qa-youtube-ready")));
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(requests).toBe(2);
});
