const form = document.getElementById("generateForm");
const promptInput = document.getElementById("promptInput");
const resolutionSelect = document.getElementById("resolutionSelect");
const submitButton = document.getElementById("submitButton");
const statusBox = document.getElementById("statusBox");
const promptMeta = document.getElementById("promptMeta");
const timingMeta = document.getElementById("timingMeta");
const imageWrap = document.getElementById("imageWrap");
const resultImage = document.getElementById("resultImage");
const resultLink = document.getElementById("resultLink");
const configBadge = document.getElementById("configBadge");

async function loadConfigStatus() {
  const response = await fetch("/api/config-status");
  const data = await response.json();
  if (!data.configured) {
    configBadge.textContent = "ComfyUI 地址未配置";
    return;
  }
  configBadge.textContent = data.translationConfigured ? "生成与翻译已就绪" : "翻译密钥未配置";
}

function setStatus(message) {
  statusBox.textContent = message;
}

function setPromptMeta(task) {
  if (!task || !task.translatedPrompt || !task.finalPrompt) {
    promptMeta.textContent = "";
    promptMeta.classList.add("hidden");
    return;
  }

  const resolutionText = task.resolution
    ? ` | 分辨率：${task.resolution.width} x ${task.resolution.height} | 步数：${task.resolution.steps}`
    : "";
  promptMeta.textContent = `英文提示词：${task.translatedPrompt} | 最终提示词：${task.finalPrompt}${resolutionText}`;
  promptMeta.classList.remove("hidden");
}

function setTimingMeta(task) {
  if (!task || !task.timings) {
    timingMeta.textContent = "";
    timingMeta.classList.add("hidden");
    return;
  }

  const { translationMs, submitMs, generationMs, totalMs } = task.timings;
  const parts = [];
  if (typeof translationMs === "number") parts.push(`翻译：${(translationMs / 1000).toFixed(1)}秒`);
  if (typeof submitMs === "number") parts.push(`提交：${(submitMs / 1000).toFixed(1)}秒`);
  if (typeof generationMs === "number") parts.push(`生成等待：${(generationMs / 1000).toFixed(1)}秒`);
  if (typeof totalMs === "number") parts.push(`总计：${(totalMs / 1000).toFixed(1)}秒`);

  if (!parts.length) {
    timingMeta.textContent = "";
    timingMeta.classList.add("hidden");
    return;
  }

  timingMeta.textContent = parts.join(" | ");
  timingMeta.classList.remove("hidden");
}

function setImage(url) {
  if (!url) {
    imageWrap.classList.add("hidden");
    resultImage.removeAttribute("src");
    resultLink.removeAttribute("href");
    return;
  }

  resultImage.src = url;
  resultLink.href = url;
  imageWrap.classList.remove("hidden");
}

async function pollTask(taskId) {
  while (true) {
    const response = await fetch(`/api/tasks/${taskId}`);
    const task = await response.json();

    if (!response.ok) {
      throw new Error(task.error || "任务查询失败");
    }

    setPromptMeta(task);
    setTimingMeta(task);

    if (task.status === "completed") {
      setStatus("生成完成。");
      setImage(task.imageUrl);
      return;
    }

    if (task.status === "failed") {
      throw new Error(task.error || "生成失败");
    }

    setStatus(`任务状态：${task.status}，正在等待 ComfyUI 返回结果...`);
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();

  const prompt = promptInput.value.trim();
  const resolution = resolutionSelect.value;
  if (!prompt) {
    setStatus("请先输入提示词。");
    return;
  }

  submitButton.disabled = true;
  setImage(null);
  setPromptMeta(null);
  setTimingMeta(null);
  setStatus("正在提交生成任务...");

  try {
    const response = await fetch("/api/generate", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ prompt, resolution }),
    });

    const task = await response.json();
    if (!response.ok) {
      throw new Error(task.error || "任务提交失败");
    }

    setPromptMeta(task);
    setTimingMeta(task);
    setStatus(`任务已创建：${task.id}`);
    await pollTask(task.id);
  } catch (error) {
    setStatus(`错误：${error.message}`);
  } finally {
    submitButton.disabled = false;
  }
});

loadConfigStatus().catch(() => {
  configBadge.textContent = "配置检查失败";
});
