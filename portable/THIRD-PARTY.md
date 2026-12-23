# 第三方元件

版本、來源和 SHA-256 記載在 [runtime-lock.json](runtime-lock.json)。建置時保留各原始封裝的授權與附帶聲明。

| 元件 | 成品位置 | 來源 |
| --- | --- | --- |
| Node.js | `runtime/node`，含上游 `LICENSE` | [Node.js 發行檔](https://nodejs.org/dist/v24.19.0/) |
| Python Windows embeddable | `runtime/python`，含上游 `LICENSE.txt` | [Python Windows 發行檔](https://www.python.org/downloads/windows/) |
| pypdfium2 與 Pillow | `runtime/python`，保留 wheel 的 dist-info 及授權檔 | [pypdfium2](https://pypi.org/project/pypdfium2/) · [Pillow](https://pypi.org/project/Pillow/) |
| Codex Windows | `runtime/codex`，保留上游發行檔的通知與同版 Apache-2.0 授權 | [OpenAI Codex 發行檔](https://github.com/openai/codex/releases/tag/rust-v0.180.0) |
| pdf-lib | `payload/assets/pdf-lib`，保留現有報告所附授權 | [pdf-lib](https://github.com/Hopding/pdf-lib) |

原始碼不含 OpenAI SIWC Devkit。OAuth 依公開文件實作。使用者的服務授權仍適用 [Sign in with ChatGPT 條款](https://openai.com/policies/sign-in-with-chatgpt-terms/)。
