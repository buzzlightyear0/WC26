import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const rootDir = path.resolve(path.dirname(__filename), "..");
const port = 5199;
const baseUrl = `http://localhost:${port}`;
const testState = "data/state.verify.json";
const screenshotPath = path.join(rootDir, "artifacts", "verify-app.png");
const edgeProfileDom = path.join(rootDir, "artifacts", "edge-profile-dom");
const edgeProfileShot = path.join(rootDir, "artifacts", "edge-profile-shot");
const edgeCandidates = [
  process.env.EDGE_PATH,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].filter(Boolean);

async function waitForServer() {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      await request("GET", "/api/state");
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
  throw new Error("Server did not start");
}

function request(method, route, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : "";
    const req = http.request(
      `${baseUrl}${route}`,
      {
        method,
        headers: payload
          ? {
              "content-type": "application/json",
              "content-length": Buffer.byteLength(payload),
            }
          : undefined,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          const data = text ? JSON.parse(text) : {};
          if (res.statusCode >= 400) {
            reject(new Error(data.error || `HTTP ${res.statusCode}`));
          } else {
            resolve(data);
          }
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function requestText(route) {
  return new Promise((resolve, reject) => {
    const req = http.request(`${baseUrl}${route}`, { method: "GET" }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        if (res.statusCode >= 400) reject(new Error(`HTTP ${res.statusCode}`));
        else resolve(text);
      });
    });
    req.on("error", reject);
    req.end();
  });
}

async function expectRequestError(method, route, body, expectedText) {
  try {
    await request(method, route, body);
  } catch (error) {
    if (!error.message.includes(expectedText)) {
      throw new Error(`Expected error containing "${expectedText}", got "${error.message}"`);
    }
    return;
  }
  throw new Error(`Expected ${route} to fail`);
}

async function findEdge() {
  for (const candidate of edgeCandidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Try the next common install path.
    }
  }
  return null;
}

function runProcess(file, args, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: rootDir });
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error(`${path.basename(file)} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      clearTimeout(timeout);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${path.basename(file)} exited ${code}: ${stderr}`));
    });
  });
}

async function main() {
  await fs.mkdir(path.join(rootDir, "artifacts"), { recursive: true });
  await fs.rm(path.join(rootDir, testState), { force: true });
  await fs.rm(path.join(rootDir, `${testState}.tmp`), { force: true });

  const server = spawn(process.execPath, ["server.js"], {
    cwd: rootDir,
    env: {
      ...process.env,
      PORT: String(port),
      STATE_FILE: testState,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stderr = "";
  server.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });

  try {
    await waitForServer();
    const html = await requestText("/");
    const js = await requestText("/app.js");
    const css = await requestText("/styles.css");
    if (!html.includes('id="match-list"') || !js.includes("/api/state") || !css.includes(".match-card")) {
      throw new Error("Static assets missing expected app contracts");
    }
    if (html.includes("Vị trí") || js.includes("#login-player")) {
      throw new Error("Login UI still exposes player positions");
    }

    const initial = await request("GET", "/api/state");
    if (initial.matches.length !== 104 || initial.players.length !== 0) {
      throw new Error("Seed counts do not match workbook");
    }

    const admin = await request("POST", "/api/admin/login", { pin: "1234" });
    const adminToken = admin.adminToken;
    await request("POST", "/api/admin/odds", {
      adminToken,
      matchId: "m019",
      handicapTeam: "Argentina",
      line: 0.5,
    });
    const login = await request("POST", "/api/login", { pin: "1111", name: "Minh" });
    const playerId = login.player.id;
    const renamed = await request("POST", "/api/player/profile", {
      token: login.token,
      name: "Minh Anh",
    });
    if (renamed.player.name !== "Minh Anh") {
      throw new Error("Player self-rename failed");
    }
    const relogin = await request("POST", "/api/login", { pin: "1111", name: "Minh Anh" });
    if (relogin.player.id !== playerId) {
      throw new Error("Login by existing name did not reuse the same player");
    }
    const secondLogin = await request("POST", "/api/login", { name: "Huy" });
    await expectRequestError("POST", "/api/player/profile", {
      token: secondLogin.token,
      name: "Minh Anh",
    }, "Tên này");
    await request("POST", "/api/bet", {
      token: login.token,
      matchId: "m019",
      pickTeam: "Argentina",
      cans: 2,
    });
    const settled = await request("POST", "/api/admin/result", {
      adminToken,
      matchId: "m019",
      homeScore: 2,
      awayScore: 0,
    });
    const playerRow = settled.leaderboard.find((row) => row.playerId === playerId);
    if (!playerRow || playerRow.netCans !== 2 || playerRow.winFull !== 1) {
      throw new Error("Leaderboard scoring mismatch");
    }

    let browserVerified = false;
    const edgePath = process.env.VERIFY_BROWSER === "1" ? await findEdge() : null;
    if (edgePath) {
      const commonArgs = (profileDir) => [
        "--headless",
        "--disable-gpu",
        "--disable-gpu-compositing",
        "--disable-gpu-sandbox",
        "--disable-accelerated-2d-canvas",
        "--disable-dev-shm-usage",
        "--disable-features=VizDisplayCompositor,UseSkiaRenderer",
        "--in-process-gpu",
        "--no-first-run",
        "--disable-extensions",
        `--user-data-dir=${profileDir}`,
      ];
      await fs.rm(edgeProfileDom, { recursive: true, force: true });
      await fs.rm(edgeProfileShot, { recursive: true, force: true });
      const dom = await runProcess(edgePath, [
        ...commonArgs(edgeProfileDom),
        "--virtual-time-budget=3000",
        "--dump-dom",
        baseUrl,
      ]);
      if (!dom.stdout.includes("match-card") || !dom.stdout.includes("leader-row")) {
        throw new Error("Rendered DOM did not include expected app content");
      }
      await runProcess(edgePath, [
        ...commonArgs(edgeProfileShot),
        `--screenshot=${screenshotPath}`,
        "--window-size=1366,900",
        baseUrl,
      ]);
      browserVerified = true;
    } else {
      console.warn("Browser render screenshot skipped");
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          matches: initial.matches.length,
          players: initial.players.length,
          playerNetCans: playerRow.netCans,
          browserVerified,
          screenshot: browserVerified ? screenshotPath : null,
        },
        null,
        2,
      ),
    );
  } finally {
    server.kill();
    await new Promise((resolve) => server.once("exit", resolve));
    await fs.rm(path.join(rootDir, testState), { force: true });
    await fs.rm(path.join(rootDir, `${testState}.tmp`), { force: true });
    if (stderr.trim()) {
      console.error(stderr.trim());
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
