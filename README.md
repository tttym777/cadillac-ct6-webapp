# 凯迪拉克 CT6 Web App

这是一个先行版 Web App，已经具备这些能力：

- 提供一个可直接打开的网页界面
- 读取当前目录下的 `凯迪拉克.json` 作为 ComfyUI 工作流模板
- 接收用户提示词
- 先把中文提示词翻译成英文
- 自动在前面加入 `kdlk`
- 把合并后的完整提示词注入到工作流中的 `45.inputs.text`
- 预留 ComfyUI 标准 API 对接方式：`/prompt`、`/history/{prompt_id}`、`/view`
- 翻译部分使用 OpenAI 兼容接口，当前默认示例为火山引擎方舟

## 启动方式

1. 安装 `Node.js 18+`
2. 在项目根目录复制一份配置文件

```powershell
Copy-Item .\config.example.json .\config.json
```

3. 在 `config.json` 中填入你的公网地址，例如：

```json
{
  "comfyBaseUrl": "https://your-domain.example.com",
  "clientId": "cadillac-ct6-webapp",
  "promptNodeId": "45",
  "defaultPromptPrefix": "kdlk",
  "translationBaseUrl": "https://ark.cn-beijing.volces.com/api/v3",
  "translationModel": "Doubao-seed-2.0-mini",
  "translationApiKey": "your-volcengine-api-key",
  "translationAppName": "Cadillac CT6 Web App",
  "translationAppUrl": "http://localhost:3000",
  "defaultNegativePrompt": "",
  "port": 3000
}
```

4. 启动

```powershell
npm start
```

5. 打开浏览器访问

```text
http://localhost:3000
```

## 生产部署建议

- 不要把真实 `config.json` 上传到 Git 仓库
- 当前项目已支持优先读取环境变量
- 推荐在部署平台上配置这些环境变量：

```text
COMFY_BASE_URL=https://your-comfyui-public-url
TRANSLATION_BASE_URL=https://ark.cn-beijing.volces.com/api/v3
TRANSLATION_MODEL=ep-your-volcengine-endpoint-id
TRANSLATION_API_KEY=your-volcengine-api-key
DEFAULT_PROMPT_PREFIX=kdlk
DEFAULT_RESOLUTION=balanced
HOST=0.0.0.0
PORT=3000
```

- 本地开发继续用 `config.json`
- 公网部署时建议只提交 `config.example.json`，真实配置放平台环境变量

## 当前默认假设

- 你的公网服务是标准 ComfyUI 接口
- 工作流提示词节点是 `45`
- 最终结果会出现在 ComfyUI 的 `history` 输出里
- 用户可以直接输入中文，系统会先翻译成英文
- 系统会把英文结果和固定触发词 `kdlk` 组合成最终提示词，例如：`kdlk, a white luxury sedan, facing the camera at a 45-degree angle, in the Gobi desert`
- 你需要一个可访问的火山引擎方舟 API key，模型名可改为你自己的接入点或模型名称

如果你的公网服务接口和标准 ComfyUI 略有不同，后面只需要调整 [server.js](d:\AI\凯迪拉克生成器\server.js) 里的接口调用部分即可。
