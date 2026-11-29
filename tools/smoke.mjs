#!/usr/bin/env node
// LunPDF 冒烟测试：CDP 驱动无头 Chrome，对已构建的预览服务做一遍核心交互检查。
//
// 前置：
//   npm run build
//   npx vite preview --port 4173 --host 127.0.0.1
// 用法：
//   node tools/smoke.mjs 'http://127.0.0.1:4173/?url=/sample-cn.pdf'
//   CHROME_PATH=/path/to/chrome node tools/smoke.mjs ...   # 自定义浏览器
//   CDP_PORT=9412 node tools/smoke.mjs ...                # 换调试端口
//
// 输出一段 JSON（检查项 + 控制台错误 + 4xx 资源），失败时退出码 1。
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

const url = process.argv[2] || "http://127.0.0.1:4173/?url=/sample-cn.pdf";
const PORT = Number(process.env.CDP_PORT || 9411);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
].filter(Boolean);
const chromePath = CANDIDATES.find((p) => existsSync(p));
if (!chromePath) {
  console.error("找不到 Chrome，请用 CHROME_PATH 指定可执行文件");
  process.exit(2);
}

const origin = new URL(url).origin;
const profile = "/tmp/lunpdf-smoke-" + Date.now();
const chrome = spawn(chromePath, [
  "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
  "--remote-debugging-port=" + PORT, "--user-data-dir=" + profile, "--window-size=1440,1000", url,
], { stdio: ["ignore", "ignore", "pipe"] });
chrome.stderr.on("data", () => {});

let target = null;
for (let i = 0; i < 150 && !target; i++) {
  try {
    const list = await (await fetch("http://127.0.0.1:" + PORT + "/json/list")).json();
    target = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl && t.url.startsWith(origin));
  } catch {}
  if (!target) await sleep(200);
}
if (!target) {
  console.log(JSON.stringify({ ok: false, fatal: "无法连接 Chrome CDP" }));
  chrome.kill("SIGTERM");
  process.exit(1);
}

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let seq = 0;
const pending = new Map();
const logs = [];
ws.addEventListener("message", (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === "Log.entryAdded" && m.params.entry.level === "error") logs.push(m.params.entry.text);
  if (m.method === "Runtime.exceptionThrown") {
    const d = m.params.exceptionDetails;
    logs.push("exception: " + ((d.exception && d.exception.description) || d.text));
  }
  if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
    logs.push("console: " + (m.params.args || []).map((a) => a.value || a.description).join(" "));
  }
});
const send = (method, params = {}) => new Promise((res) => {
  const i = ++seq;
  pending.set(i, res);
  ws.send(JSON.stringify({ id: i, method, params }));
});
const ev = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  const res = r.result || {};
  if (res.exceptionDetails) return "__EVAL_ERROR__";
  return res.result ? res.result.value : undefined;
};
const waitFor = async (expr, ms = 30000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await ev(expr)) return true;
    await sleep(200);
  }
  return false;
};

await send("Runtime.enable");
await send("Log.enable");
await send("Page.enable");
await send("Page.bringToFront");

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });

try {
  const loaded = await waitFor(
    "document.querySelectorAll('.page-wrap').length > 1 && document.querySelectorAll('.textLayer span').length > 0",
    45000,
  );
  check("文档加载并渲染文本层", loaded);
  if (!loaded) throw new Error("页面未就绪");
  await sleep(1000);

  const pages = await ev("document.querySelectorAll('.page-wrap').length");
  const total = await ev("document.getElementById('page-total').textContent");
  check("页数与文档一致", pages > 1 && String(pages) === String(total).trim(), { pages, total });

  // 目录：打开侧栏，有 outline 时检查高亮唯一性
  await ev("document.getElementById('btn-outline').click()");
  await sleep(600);
  const outlineCount = await ev("document.querySelectorAll('.ol-item').length");
  check("目录侧栏可打开", outlineCount >= 0, { outlineCount });
  if (outlineCount > 2) {
    await ev("document.querySelectorAll('.ol-item')[1].click()");
    await sleep(1000);
    const active = await ev(
      "Array.from(document.querySelectorAll('.ol-item')).filter((e) => e.classList.contains('active')).length",
    );
    check("目录仅高亮当前项", active === 1, { active });
  }
  await ev("document.getElementById('side-close').click()");
  await sleep(400);

  // 搜索：用文档首页真实文字作为关键词
  const term = await ev(
    "(() => { for (const s of document.querySelectorAll('.textLayer span')) { const t = (s.textContent || '').trim(); if (t.length >= 2) return t.slice(0, 2); } return null; })()",
  );
  await ev("document.getElementById('btn-search').click()");
  await sleep(300);
  await ev(
    "(() => { const i = document.getElementById('search-input'); i.value = " + JSON.stringify(String(term)) + "; i.dispatchEvent(new Event('input', { bubbles: true })); })()",
  );
  const searched = await waitFor(
    "/(处|无结果)/.test(document.getElementById('search-count').textContent || '')",
    45000,
  );
  const searchCount = await ev("document.getElementById('search-count').textContent");
  const srItems = await ev("document.querySelectorAll('.sr-item').length");
  check("搜索返回结果", searched && srItems > 0, { term, searchCount, srItems });

  if (srItems > 0) {
    await ev("document.querySelector('.sr-item').click()");
    const highlighted = await waitFor("document.querySelectorAll('.hl.current').length > 0", 15000);
    check("点击结果后页内高亮", highlighted);
  }

  // 缩放
  const zoomBefore = await ev("document.getElementById('btn-zoom-reset').textContent");
  await ev("document.getElementById('btn-zoom-in').click()");
  await sleep(1200);
  const zoomAfter = await ev("document.getElementById('btn-zoom-reset').textContent");
  check("放大改变缩放比例", zoomBefore !== zoomAfter, { zoomBefore, zoomAfter });

  // 主题
  const themeBefore = await ev("document.documentElement.dataset.theme || ''");
  await ev("document.getElementById('btn-theme').click()");
  await sleep(400);
  const themeAfter = await ev("document.documentElement.dataset.theme || ''");
  check("主题切换", themeBefore !== themeAfter, { themeBefore, themeAfter });

  const badResources = JSON.parse(
    (await ev(
      "JSON.stringify(performance.getEntriesByType('resource').map((e) => e.name + ' ' + (e.responseStatus || 0)).filter((s) => / 4[0-9][0-9]$/.test(s)))",
    )) || "[]",
  );
  check("无 4xx 资源", badResources.length === 0, { badResources });
  check("无控制台错误", logs.length === 0, { logs });
} catch (e) {
  check("冒烟流程完整执行", false, String(e && e.message ? e.message : e));
}

const ok = checks.every((c) => c.ok);
console.log(JSON.stringify({ ok, url, chrome: chromePath, checks }, null, 2));
ws.close();
chrome.kill("SIGTERM");
process.exit(ok ? 0 : 1);
