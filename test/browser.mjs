import puppeteer from "puppeteer-core";

const browser = await puppeteer.launch({
  executablePath: "/usr/local/bin/google-chrome",
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

const logs = [];
function watch(page, name) {
  page.on("pageerror", (err) => logs.push(`${name} ERR ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") logs.push(`${name} CON ${msg.text()}`);
  });
}

async function clickText(page, text) {
  const found = await page.evaluate((label) => {
    const button = [...document.querySelectorAll("button")].find((node) => node.textContent === label);
    if (!button) return false;
    button.click();
    return true;
  }, text);
  if (!found) throw new Error(`Button not found: ${text}`);
}

async function step(name, fn) {
  console.log("STEP", name);
  await fn();
}

try {
  const page = await browser.newPage();
  await page.setCacheEnabled(false);
  watch(page, "reviewer");
  await page.setViewport({ width: 1280, height: 800 });
  await page.goto("http://127.0.0.1:5173/", { waitUntil: "domcontentloaded", timeout: 30000 });
  await step("login", async () => {
    await page.waitForFunction(() => document.body.innerText.includes("Sign in with Google"), { timeout: 20000 });
    await clickText(page, "Sign in with Google");
    await page.waitForFunction(() => document.body.innerText.includes("New board"), { timeout: 20000 });
  });
  await step("create", async () => {
    await clickText(page, "New board");
    await page.waitForSelector("dialog input", { timeout: 10000 });
    await page.$eval("dialog input", (input) => { input.value = "Review board"; });
    await clickText(page, "Create");
    await page.waitForSelector(".viewport", { timeout: 20000 });
  });

  async function boardBox() {
    return page.$eval(".viewport", (node) => {
      const rect = node.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    });
  }
  async function draw(tool, x1, y1, x2, y2) {
    await clickText(page, tool);
    const box = await boardBox();
    await page.mouse.move(box.x + box.width * x1, box.y + box.height * y1);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * x2, box.y + box.height * y2, { steps: 8 });
    await page.mouse.up();
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  await step("draw", async () => {
    console.log("viewport", await boardBox());
    await draw("Pen", 0.08, 0.2, 0.28, 0.35);
    await draw("Highlighter", 0.08, 0.5, 0.4, 0.58);
  });
  const blend = await page.$eval('[data-pen="highlighter"]', (node) => getComputedStyle(node).mixBlendMode);
  if (blend !== "multiply") throw new Error(`Highlighter blend mode was not multiply: ${blend}`);
  await step("sticky-mind", async () => {
    const box = await boardBox();
    await clickText(page, "Sticky");
    await page.mouse.click(box.x + box.width * 0.55, box.y + box.height * 0.3);
    await page.waitForSelector(".obj-sticky", { timeout: 10000 });
    await clickText(page, "Mind map");
    const hits = await page.evaluate(() => [240, 300, 360, 420, 480, 540].map((y) => {
      const hit = document.elementFromPoint(520, y);
      return { y, hit: hit ? `${hit.tagName}.${hit.className}` : "none" };
    }));
    console.log("hits", hits);
    const spot = hits.find((item) => item.hit.includes("world") || item.hit.includes("viewport"));
    if (!spot) throw new Error(`Empty board space not found ${JSON.stringify(hits)}`);
    await page.mouse.click(520, spot.y);
    await page.waitForSelector(".obj-node", { timeout: 10000 });
    await page.waitForFunction(() => {
      const bar = [...document.querySelectorAll(".subbar")].find((node) => node.textContent.includes("Child"));
      return Boolean(bar && !bar.hidden);
    }, { timeout: 10000 });
    await clickText(page, "Child");
    await page.waitForFunction(() => document.querySelectorAll(".obj-node").length >= 2, { timeout: 10000 });
  });

  await clickText(page, "Share");
  await page.waitForSelector("dialog input[type=checkbox]");
  await page.click("dialog input[type=checkbox]");
  await clickText(page, "Close");

  const shared = new URL(page.url());
  shared.searchParams.set("as", "guest@example.com");
  const context = await browser.createBrowserContext();
  const other = await context.newPage();
  watch(other, "guest");
  await other.setViewport({ width: 1100, height: 700 });
  await other.goto(shared.toString(), { waitUntil: "domcontentloaded", timeout: 30000 });
  await other.waitForFunction(() => document.body.innerText.includes("Sign in with Google") || document.querySelector(".viewport"), { timeout: 20000 });
  if (await other.evaluate(() => document.body.innerText.includes("Sign in with Google"))) {
    await clickText(other, "Sign in with Google");
  }
  await other.waitForSelector(".viewport", { timeout: 20000 });
  await other.waitForSelector('[data-pen="highlighter"]', { timeout: 20000 });
  const otherBox = await other.$eval(".viewport", (node) => {
    const rect = node.getBoundingClientRect();
    return { x: rect.x, y: rect.y };
  });
  await other.mouse.move(otherBox.x + 90, otherBox.y + 90);
  await page.waitForFunction(() => (document.querySelector("#presence")?.textContent || "").includes("2"), { timeout: 8000 });
  await page.waitForSelector(".cursor-dot", { timeout: 8000 });

  console.log("BROWSER_OK", page.url());
} catch (err) {
  console.error("BROWSER_FAIL", err.message);
  console.error(logs.join("\n"));
  const pages = await browser.pages();
  for (const open of pages) {
    const text = await open.evaluate(() => document.body?.innerText?.slice(0, 700)).catch(() => "");
    console.error("PAGE", open.url(), text);
    await open.screenshot({ path: "/tmp/board-fail.png" }).catch(() => {});
  }
  process.exitCode = 1;
} finally {
  await browser.close();
}
