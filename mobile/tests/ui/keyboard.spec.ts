import { test, expect } from "@playwright/test";
import { navigate } from "../../../tests/ui/fixtures";

test("native keyboard leaves the focused login field visible and restores navigation when dismissed", async ({ page, context }) => {
  await context.route("**/*", route => new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort());
  await page.addInitScript(() => {
    const files = new Map<string, string>();
    const listeners = new Map<string, (data: unknown) => void>();
    Object.assign(window, {
      androidBridge: {},
      qaKeyboard: (event: string) => listeners.get(event)?.({ keyboardHeight: 300 }),
      Capacitor: {
        PluginHeaders: [
          { name: "Filesystem", methods: ["readFile", "writeFile", "deleteFile", "readdir"].map(name => ({ name, rtype: "promise" })) },
          ...["App", "Keyboard"].map(name => ({ name, methods: [{ name: "addListener", rtype: "callback" }, { name: "removeListener", rtype: "promise" }] })),
        ],
        nativeCallback(plugin: string, method: string, options: { eventName: string }, callback: (data: unknown) => void) {
          if (plugin === "Keyboard" && method === "addListener") listeners.set(options.eventName, callback);
          return `${plugin}-${options.eventName}`;
        },
        async nativePromise(plugin: string, method: string, options: { path: string; data?: string }) {
          if (plugin !== "Filesystem") return {};
          if (method === "writeFile") files.set(options.path, options.data!);
          if (method === "deleteFile") files.delete(options.path);
          if (method === "readdir") return { files: [...files.keys()].map(name => ({ name })) };
          if (method === "readFile") {
            if (!files.has(options.path)) throw Object.assign(new Error("Missing file"), { code: "OS-PLUG-FILE-0008" });
            return { data: files.get(options.path) };
          }
          return {};
        },
      },
    });
  });
  await page.goto("/");
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  await navigate(page, "设置");
  const email = page.getByLabel("邮箱", { exact: true });
  await email.fill("keyboard@example.test");
  const navigation = page.getByRole("navigation", { name: "手机导航" });
  await expect(navigation).toBeVisible();
  await page.setViewportSize({ width: 390, height: 420 });
  await email.evaluate(element => element.scrollIntoView({ block: "end" }));
  await page.evaluate(() => (window as typeof window & { qaKeyboard: (event: string) => void }).qaKeyboard("keyboardWillShow"));
  await page.evaluate(() => (window as typeof window & { qaKeyboard: (event: string) => void }).qaKeyboard("keyboardDidShow"));
  await expect(navigation).toBeHidden();
  await expect(email).toBeFocused();
  expect(await email.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    return document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2) === element;
  })).toBe(true);
  await page.evaluate(() => (window as typeof window & { qaKeyboard: (event: string) => void }).qaKeyboard("keyboardWillHide"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => (window as typeof window & { qaKeyboard: (event: string) => void }).qaKeyboard("keyboardDidHide"));
  await expect(navigation).toBeVisible();
  await expect(email).toHaveValue("keyboard@example.test");
});
