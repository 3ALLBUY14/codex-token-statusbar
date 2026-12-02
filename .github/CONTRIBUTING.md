# 参与开发

支持 Windows 10/11 x64，开发要求 Node.js 22.12+。克隆仓库后运行：

```powershell
npm ci
npm test
npm start
```

## 目录结构

- `src/`：Electron 主进程、统计与 IPC 核心逻辑及 `src/ui/` 界面代码
- `native/`：Windows 窗口跟随与贴靠原生助手（C#）
- `assets/icons/`：应用图标资源
- `installer/`：Windows 安装与卸载脚本
- `scripts/`：构建、打包、发布、诊断与基准测试脚本
- `test/`：单元测试与 `test/smoke/` Electron 冒烟检查
- `docs/`：性能说明与 README 界面截图
- `third_party/`：上游参考源码与开源许可证留档
- `.github/`：CI 工作流、Issue 模板、贡献指南与安全策略

`npm start` 与 `npm run package` 会使用 Windows 自带的 .NET Framework 4.x x64 编译器编译 `native/`，产物位于忽略的 `artifacts/native-helper/`。无需额外下载 SDK；源文件未变化时复用缓存。可运行 `npm run build:helper` 单独构建、`npm run verify:helper` 验证真实助手进程、`npm run benchmark:helper` 对比两种助手的首次响应。测量限制见 `docs/PERFORMANCE.md`。不要提交编译后的助手。

修改界面后运行模拟数据检查：

```powershell
.\node_modules\.bin\electron.cmd . --smoke --smoke-no-mouse
```

报告与截图写入 `artifacts/`，不会进入 Git 或发布包。`npm run release` 生成完整 Windows 分享包；版本已存在时构建会停止，请先检查并更新版本。

`package.json` 的 `version` 使用标准语义版本，`displayVersion` 用于界面、安装包和公开发布名称；发布时同步更新版本与更新记录。

修改统计缓存时请运行 `npm run benchmark:store` 并验证与完整解析结果一致。缓存只允许结构化统计，禁止加入原始日志行、命令参数和正文；解析语义或缓存格式变化时更新缓存版本。多显示器几何测试使用 Electron 的 DIP 工作区坐标，真实混合 DPI 硬件测试需另行注明环境。

修复聊天识别、统计或安装行为时，请补充能复现问题的模拟数据测试。保持 PowerShell 安装脚本的 UTF-8 BOM，以兼容 Windows PowerShell 5.1。不要提交真实聊天日志、设置、账号文件、缓存、安装包或个人绝对路径。

问题反馈请包含状态条版本、Codex 版本、Windows 版本、复现步骤，以及设置页“运行诊断”的状态。确认是在自动跟随还是手动锁定模式，并说明是否同时打开多个 Codex 窗口。请先遮挡截图中的聊天标题、内容和账号信息；无需上传原始日志。可用 `npm run diagnose` 生成不包含聊天内容、ID 或用户路径的诊断摘要。

提交 PR 时简述具体问题、修复后的行为和验证结果。维持只读本机日志的设计，不增加遥测、账户访问或模型请求。贡献默认采用本仓库的 MIT 许可。
