// A browser that nobody sees, for looking at the site: Edge or Chrome, by the DevTools protocol.
// PATCHBAY_BROWSER names another one.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const pause = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));

/** One page. Everything is asked for again until it is there, for ten seconds. */
class Tab {
  #next = 1;
  #open = new Map();
  /** What went wrong on the pages: errors, and what their policy forbids. */
  problems = [];

  constructor(socket) {
    this.socket = socket;
    socket.onmessage = ({ data }) => this.#take(JSON.parse(data));
    socket.onclose = () => {
      for (const { failed } of this.#open.values()) failed(new Error("the browser is gone"));
      this.#open.clear();
    };
  }

  static async open(port) {
    for (let tries = 0; ; tries++) {
      try {
        const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
        const socket = new WebSocket(targets.find(({ type }) => type === "page").webSocketDebuggerUrl);
        await new Promise((done, failed) => Object.assign(socket, { onopen: done, onerror: failed }));
        const tab = new Tab(socket);
        for (const domain of ["Page", "Runtime", "Log", "DOM"]) await tab.call(`${domain}.enable`);
        return tab;
      } catch (error) {
        if (tries > 50) throw error;
        await pause(200);
      }
    }
  }

  #take({ id, result, error, method, params }) {
    if (id) {
      const { done, failed } = this.#open.get(id);
      this.#open.delete(id);
      if (error) failed(new Error(error.message));
      else done(result);
      return;
    }
    if (method === "Runtime.exceptionThrown") {
      const { exception, text } = params.exceptionDetails;
      this.problems.push(exception?.description ?? text);
    }
    if (method === "Log.entryAdded" && params.entry.level === "error") this.problems.push(`${params.entry.text} ${params.entry.url ?? ""}`);
    if (method === "Runtime.consoleAPICalled" && params.type === "error") this.problems.push(params.args.map(({ value, description }) => value ?? description).join(" "));
  }

  call(method, params = {}) {
    const id = this.#next++;
    return new Promise((done, failed) => {
      this.#open.set(id, { done, failed });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async run(code) {
    const { result, exceptionDetails } = await this.call("Runtime.evaluate", { expression: code, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  async until(code, what = code) {
    for (let tries = 0; tries < 100; tries++) {
      if (await this.run(`Boolean(${code})`).catch(() => false)) return;
      await pause(100);
    }
    throw new Error(`waited in vain for ${what}`);
  }

  size(width, height = 800) {
    return this.call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
  }

  /** Always a new page, also if only the part after the # is another one. */
  async go(address) {
    await this.call("Page.navigate", { url: "about:blank" });
    await this.until(`location.href === "about:blank"`, "an empty page");
    await this.call("Page.navigate", { url: address });
    await this.until(`location.href !== "about:blank" && document.readyState === "complete"`, address);
  }

  /** Clicks the button with this text. */
  async press(text) {
    const button = `[...document.querySelectorAll("button, a.button")].find((one) => one.textContent.trim().startsWith(${JSON.stringify(text)}))`;
    await this.until(button, `the button ${text}`);
    await this.run(`${button}.click()`);
  }

  /** A real key, with everything the browser does with it. */
  async key(key, code = key, number = 0, modifiers = 0) {
    const all = { key, code, windowsVirtualKeyCode: number, modifiers };
    await this.call("Input.dispatchKeyEvent", { type: "keyDown", ...all, ...(key === "Enter" && { text: "\r" }) });
    await this.call("Input.dispatchKeyEvent", { type: "keyUp", ...all });
  }

  async choose(selector, file) {
    const { root } = await this.call("DOM.getDocument");
    const { nodeId } = await this.call("DOM.querySelector", { nodeId: root.nodeId, selector });
    await this.call("DOM.setFileInputFiles", { nodeId, files: [file] });
  }

  /** All of the page, also what is below the screen. */
  async picture() {
    // Those further down are only loaded when somebody gets there.
    await this.run(`Promise.all([...document.images].map((image) => ((image.loading = "eager"), image.decode().catch(() => {}))))`);
    const { cssContentSize } = await this.call("Page.getLayoutMetrics");
    const clip = { x: 0, y: 0, width: cssContentSize.width, height: cssContentSize.height, scale: 1 };
    const { data } = await this.call("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip });
    return Buffer.from(data, "base64");
  }
}

/** Starts one with an empty profile. `close` stops it and deletes the profile. */
export async function openBrowser() {
  const program = [
    process.env.PATCHBAY_BROWSER,
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "/usr/bin/google-chrome",
  ].find((path) => path && existsSync(path));
  if (!program) throw new Error("there is no Edge or Chrome here");

  const profile = await mkdtemp(join(tmpdir(), "patchbay-site-"));
  const port = 9300 + Math.floor(Math.random() * 500);
  const options = [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--hide-scrollbars"];
  const started = spawn(program, [...options, "about:blank"], { stdio: "ignore" });
  const ended = new Promise((done) => started.once("exit", done));
  let tab;
  const close = async () => {
    await tab?.call("Browser.close").catch(() => {});
    await Promise.race([ended, pause(5000)]);
    if (started.exitCode === null) started.kill();
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  };
  try {
    tab = await Tab.open(port);
  } catch (error) {
    await close();
    throw error;
  }
  return { tab, close };
}
