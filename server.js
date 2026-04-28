const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { URL } = require("url");

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const WORKFLOW_PATH = path.join(ROOT, "\u51ef\u8fea\u62c9\u514b.json");
const CONFIG_PATH = path.join(ROOT, "config.json");
const CONFIG_EXAMPLE_PATH = path.join(ROOT, "config.example.json");

const tasks = new Map();
const translationCache = new Map();
const RESOLUTION_PRESETS = {
  fast: { label: "Fast", width: 768, height: 512, steps: 12 },
  balanced: { label: "Balanced", width: 1024, height: 682, steps: 16 },
  quality: { label: "Quality", width: 1536, height: 1024, steps: 20 },
};

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function loadConfig() {
  const baseConfig = fs.existsSync(CONFIG_PATH) ? readJson(CONFIG_PATH) : readJson(CONFIG_EXAMPLE_PATH);
  return {
    ...baseConfig,
    comfyBaseUrl: process.env.COMFY_BASE_URL || baseConfig.comfyBaseUrl,
    clientId: process.env.CLIENT_ID || baseConfig.clientId,
    promptNodeId: process.env.PROMPT_NODE_ID || baseConfig.promptNodeId,
    latentNodeId: process.env.LATENT_NODE_ID || baseConfig.latentNodeId,
    samplerNodeId: process.env.SAMPLER_NODE_ID || baseConfig.samplerNodeId,
    defaultPromptPrefix: process.env.DEFAULT_PROMPT_PREFIX || baseConfig.defaultPromptPrefix,
    translationBaseUrl: process.env.TRANSLATION_BASE_URL || baseConfig.translationBaseUrl,
    translationModel: process.env.TRANSLATION_MODEL || baseConfig.translationModel,
    translationApiKey: process.env.TRANSLATION_API_KEY || baseConfig.translationApiKey,
    defaultNegativePrompt: process.env.DEFAULT_NEGATIVE_PROMPT || baseConfig.defaultNegativePrompt,
    defaultResolution: process.env.DEFAULT_RESOLUTION || baseConfig.defaultResolution,
    pollIntervalMs: Number(process.env.POLL_INTERVAL_MS || baseConfig.pollIntervalMs || 1000),
    host: process.env.HOST || baseConfig.host || "0.0.0.0",
    port: Number(process.env.PORT || baseConfig.port || 3000),
  };
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function sendText(res, statusCode, text) {
  res.writeHead(statusCode, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
  });
  res.end(text);
}

function contentTypeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".html") return "text/html; charset=utf-8";
  if (ext === ".css") return "text/css; charset=utf-8";
  if (ext === ".js") return "application/javascript; charset=utf-8";
  if (ext === ".json") return "application/json; charset=utf-8";
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".svg") return "image/svg+xml";
  return "application/octet-stream";
}

function getLocalIpv4Addresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];

  for (const networkInterface of Object.values(interfaces)) {
    for (const detail of networkInterface || []) {
      if (detail.family === "IPv4" && !detail.internal) {
        addresses.push(detail.address);
      }
    }
  }

  return addresses;
}

function serveStatic(req, res) {
  const url = new URL(req.url, "http://localhost");
  const requestedPath = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
  const filePath = path.join(PUBLIC_DIR, requestedPath);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    sendText(res, 403, "Forbidden");
    return;
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    sendText(res, 404, "Not Found");
    return;
  }

  const body = fs.readFileSync(filePath);
  res.writeHead(200, {
    "Content-Type": contentTypeFor(filePath),
    "Content-Length": body.length,
  });
  res.end(body);
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) {
        reject(new Error("Request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => resolve(raw));
    req.on("error", reject);
  });
}

async function translatePromptIfNeeded(userPrompt, config) {
  const trimmed = String(userPrompt || "").trim();
  if (!trimmed) {
    return "";
  }

  const looksEnglish = /^[\x00-\x7F\s,.;:!?'"()\-/]+$/.test(trimmed);
  if (looksEnglish) {
    return trimmed;
  }

  const cacheKey = `${config.translationModel || "default"}::${trimmed}`;
  if (translationCache.has(cacheKey)) {
    return translationCache.get(cacheKey);
  }

  const translationApiKey = config.translationApiKey || process.env.TRANSLATION_API_KEY;
  if (!translationApiKey) {
    throw new Error("Translation API key is missing. Please set translationApiKey in config.json.");
  }

  const translationBaseUrl =
    config.translationBaseUrl || "https://openrouter.ai/api/v1";
  const translationModel = config.translationModel || "openrouter/free";
  const endpoint = new URL("chat/completions", translationBaseUrl.endsWith("/") ? translationBaseUrl : `${translationBaseUrl}/`);
  const payload = {
    model: translationModel,
    temperature: 0.1,
    messages: [
      {
        role: "system",
        content:
          "Translate the user's Chinese image prompt into concise natural English for a text-to-image model. Keep scene, angle, lighting, color, background, and quality cues. Return only the translated English prompt with no explanation.",
      },
      {
        role: "user",
        content: trimmed,
      },
    ],
  };

  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${translationApiKey}`,
      },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    throw new Error(`Prompt translation network error: ${error.message}`);
  }

  if (!response.ok) {
    const message = await response.text();
    throw new Error(`Prompt translation failed: ${response.status} ${message}`);
  }

  const data = await response.json();
  let translated = data?.choices?.[0]?.message?.content?.trim();

  if (!translated) {
    throw new Error("Prompt translation returned an empty result.");
  }

  translated = translated
    .replace(/[`"]/g, "")
    .replace(/\bCadillac\b/gi, "")
    .replace(/\bCT6\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+,/g, ",")
    .replace(/,+/g, ",")
    .replace(/^,\s*/, "")
    .trim();

  translationCache.set(cacheKey, translated);
  return translated;
}

function buildPrompt(config, translatedPrompt) {
  return [config.defaultPromptPrefix, translatedPrompt].filter(Boolean).join(", ");
}

async function createWorkflow(config, userPrompt, resolutionKey = "balanced") {
  const workflow = readJson(WORKFLOW_PATH);
  const promptNode = workflow[config.promptNodeId];
  const latentNodeId = config.latentNodeId || "27";
  const latentNode = workflow[latentNodeId];
  const samplerNodeId = config.samplerNodeId || "31";
  const samplerNode = workflow[samplerNodeId];
  const resolution = RESOLUTION_PRESETS[resolutionKey] || RESOLUTION_PRESETS.balanced;

  if (!promptNode || !promptNode.inputs || typeof promptNode.inputs.text !== "string") {
    throw new Error(`Prompt node ${config.promptNodeId} not found in workflow`);
  }

  if (!latentNode || !latentNode.inputs) {
    throw new Error(`Latent node ${latentNodeId} not found in workflow`);
  }

  if (!samplerNode || !samplerNode.inputs) {
    throw new Error(`Sampler node ${samplerNodeId} not found in workflow`);
  }

  const translatedPrompt = await translatePromptIfNeeded(userPrompt, config);
  promptNode.inputs.text = buildPrompt(config, translatedPrompt);
  latentNode.inputs.width = resolution.width;
  latentNode.inputs.height = resolution.height;
  samplerNode.inputs.steps = resolution.steps;

  if (config.defaultNegativePrompt) {
    const negativeNode = Object.values(workflow).find(
      (node) => node.class_type === "CLIPTextEncode" && node !== promptNode
    );
    if (negativeNode && negativeNode.inputs && typeof negativeNode.inputs.text === "string") {
      negativeNode.inputs.text = config.defaultNegativePrompt;
    }
  }

  return {
    workflow,
    translatedPrompt,
    finalPrompt: promptNode.inputs.text,
    resolution,
    resolutionKey,
  };
}

async function createComfyTask(taskId, userPrompt, resolutionKey) {
  const config = loadConfig();
  const comfyBaseUrl = config.comfyBaseUrl;
  const task = tasks.get(taskId);
  const translationStartedAt = Date.now();

  if (!comfyBaseUrl || comfyBaseUrl.includes("your-comfyui-public-url")) {
    throw new Error("ComfyUI URL is not configured. Please create config.json first.");
  }

  const { workflow, translatedPrompt, finalPrompt, resolution, resolutionKey: appliedResolutionKey } =
    await createWorkflow(config, userPrompt, resolutionKey);
  const translationCompletedAt = Date.now();
  const endpoint = new URL("/prompt", comfyBaseUrl);
  const payload = {
    client_id: config.clientId || "cadillac-ct6-webapp",
    prompt: workflow,
  };

  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    throw new Error(`ComfyUI network error: ${error.message}`);
  }

  if (!response.ok) {
    const message = await response.text();
    throw new Error(`ComfyUI request failed: ${response.status} ${message}`);
  }

  const data = await response.json();
  const promptId = data.prompt_id;
  const submitCompletedAt = Date.now();

  if (!promptId) {
    throw new Error("ComfyUI did not return a prompt_id");
  }

  tasks.set(taskId, {
    ...task,
    id: taskId,
    status: "queued",
    userPrompt,
    translatedPrompt,
    finalPrompt,
    resolution,
    resolutionKey: appliedResolutionKey,
    promptId,
    imageUrl: null,
    error: null,
    timings: {
      ...(task?.timings || {}),
      translationMs: translationCompletedAt - translationStartedAt,
      submitMs: submitCompletedAt - translationCompletedAt,
    },
  });

  pollForResult(taskId, promptId, config).catch((error) => {
    const task = tasks.get(taskId);
    if (task) {
      task.status = "failed";
      task.error = error.message;
    }
  });

  return tasks.get(taskId);
}

function extractImageUrl(comfyBaseUrl, history) {
  if (!history || !history.outputs) {
    return null;
  }

  for (const nodeOutput of Object.values(history.outputs)) {
    if (!nodeOutput.images || !nodeOutput.images.length) {
      continue;
    }
    const image = nodeOutput.images[0];
    const viewUrl = new URL("/view", comfyBaseUrl);
    viewUrl.searchParams.set("filename", image.filename);
    viewUrl.searchParams.set("subfolder", image.subfolder || "");
    viewUrl.searchParams.set("type", image.type || "output");
    return viewUrl.toString();
  }

  return null;
}

function extractImageInfo(history) {
  if (!history || !history.outputs) {
    return null;
  }

  for (const nodeOutput of Object.values(history.outputs)) {
    if (!nodeOutput.images || !nodeOutput.images.length) {
      continue;
    }

    const image = nodeOutput.images[0];
    return {
      filename: image.filename,
      subfolder: image.subfolder || "",
      type: image.type || "output",
    };
  }

  return null;
}

async function waitForImageAvailability(comfyBaseUrl, imageInfo) {
  const viewUrl = new URL("/view", comfyBaseUrl);
  viewUrl.searchParams.set("filename", imageInfo.filename);
  viewUrl.searchParams.set("subfolder", imageInfo.subfolder || "");
  viewUrl.searchParams.set("type", imageInfo.type || "output");

  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      const response = await fetch(viewUrl, { method: "HEAD" });
      if (response.ok) {
        return true;
      }
    } catch (error) {
    }

    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  return false;
}

async function pollForResult(taskId, promptId, config) {
  const historyUrl = new URL(`/history/${promptId}`, config.comfyBaseUrl);
  const pollIntervalMs = Number(config.pollIntervalMs || 1000);

  for (let attempt = 0; attempt < 120; attempt += 1) {
    const task = tasks.get(taskId);
    if (!task) {
      return;
    }

    task.status = attempt === 0 ? "running" : task.status;

    let response;
    try {
      response = await fetch(historyUrl);
    } catch (error) {
      task.status = "failed";
      task.error = `ComfyUI history network error: ${error.message}`;
      return;
    }
    if (response.ok) {
      const data = await response.json();
      const history = data[promptId];
      const imageInfo = extractImageInfo(history);

      if (imageInfo) {
        await waitForImageAvailability(config.comfyBaseUrl, imageInfo);
        task.status = "completed";
        task.imageInfo = imageInfo;
        task.imageUrl = `/api/tasks/${taskId}/image`;
        task.completedAt = new Date().toISOString();
        task.timings = {
          ...(task.timings || {}),
          generationMs: Date.now() - Date.parse(task.queuedAt || task.createdAt),
          totalMs: Date.now() - Date.parse(task.createdAt),
        };
        return;
      }
    }

    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }

  const task = tasks.get(taskId);
  if (task) {
    task.status = "failed";
    task.error = "Timed out while waiting for ComfyUI result.";
  }
}

async function handleApi(req, res) {
  const url = new URL(req.url, "http://localhost");

  if (req.method === "GET" && url.pathname === "/api/config-status") {
    const config = loadConfig();
    const configured = Boolean(config.comfyBaseUrl && !config.comfyBaseUrl.includes("your-comfyui-public-url"));
    sendJson(res, 200, {
      configured,
      promptNodeId: config.promptNodeId,
      port: config.port,
      translationEnabled: true,
      translationConfigured: Boolean(config.translationApiKey || process.env.TRANSLATION_API_KEY),
      presets: RESOLUTION_PRESETS,
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/generate") {
    try {
      const rawBody = await readRequestBody(req);
      const body = JSON.parse(rawBody || "{}");
      const userPrompt = String(body.prompt || "").trim();
      const config = loadConfig();
      const requestedResolution = String(body.resolution || config.defaultResolution || "balanced").trim();
      const normalizedResolution = RESOLUTION_PRESETS[requestedResolution] ? requestedResolution : "balanced";

      if (!userPrompt) {
        sendJson(res, 400, { error: "Prompt is required." });
        return;
      }

      const taskId = crypto.randomUUID();
      tasks.set(taskId, {
        id: taskId,
        status: "preparing",
        userPrompt,
        resolution: RESOLUTION_PRESETS[normalizedResolution],
        resolutionKey: normalizedResolution,
        translatedPrompt: null,
        finalPrompt: null,
        promptId: null,
        createdAt: new Date().toISOString(),
        queuedAt: null,
        imageUrl: null,
        error: null,
        timings: {
          translationMs: null,
          submitMs: null,
          generationMs: null,
          totalMs: null,
        },
      });

      const task = await createComfyTask(taskId, userPrompt, normalizedResolution);
      task.queuedAt = new Date().toISOString();
      sendJson(res, 202, task);
    } catch (error) {
      sendJson(res, 500, { error: error.message });
    }
    return;
  }

  if (req.method === "GET" && url.pathname.startsWith("/api/tasks/")) {
    const parts = url.pathname.split("/").filter(Boolean);
    const taskId = parts[2];
    const task = tasks.get(taskId);

    if (parts[3] === "image") {
      if (!task || !task.imageInfo) {
        sendJson(res, 404, { error: "Task image not found." });
        return;
      }

      const imageUrl = new URL("/view", loadConfig().comfyBaseUrl);
      imageUrl.searchParams.set("filename", task.imageInfo.filename);
      imageUrl.searchParams.set("subfolder", task.imageInfo.subfolder || "");
      imageUrl.searchParams.set("type", task.imageInfo.type || "output");

      try {
        const imageResponse = await fetch(imageUrl);
        if (!imageResponse.ok) {
          sendJson(res, 502, { error: `Image fetch failed: ${imageResponse.status}` });
          return;
        }

        const contentType = imageResponse.headers.get("content-type") || "image/png";
        const arrayBuffer = await imageResponse.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);
        res.writeHead(200, {
          "Content-Type": contentType,
          "Content-Length": buffer.length,
          "Cache-Control": "no-store",
        });
        res.end(buffer);
        return;
      } catch (error) {
        sendJson(res, 502, { error: `Image proxy failed: ${error.message}` });
        return;
      }
    }

    if (!task) {
      sendJson(res, 404, { error: "Task not found." });
      return;
    }
    sendJson(res, 200, task);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/workflow-preview") {
    try {
      const config = loadConfig();
      const preview = await createWorkflow(
        config,
        "sunset lighting, desert background, cinematic atmosphere",
        config.defaultResolution || "balanced"
      );
      sendJson(res, 200, preview);
    } catch (error) {
      sendJson(res, 500, { error: error.message });
    }
    return;
  }

  sendJson(res, 404, { error: "API route not found." });
}

const server = http.createServer((req, res) => {
  if (!req.url) {
    sendText(res, 400, "Bad Request");
    return;
  }

  if (req.url.startsWith("/api/")) {
    handleApi(req, res).catch((error) => {
      sendJson(res, 500, { error: error.message });
    });
    return;
  }

  serveStatic(req, res);
});

const config = loadConfig();
const port = Number(config.port || 3000);
const host = config.host || "0.0.0.0";

server.listen(port, host, () => {
  console.log(`Cadillac CT6 web app is running at http://localhost:${port}`);
  const addresses = getLocalIpv4Addresses();
  for (const address of addresses) {
    console.log(`LAN access: http://${address}:${port}`);
  }
});
