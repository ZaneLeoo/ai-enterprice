import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import parseChatUrl from "./chat-url.mjs";

const localElectronDist = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "node_modules",
  "electron",
  "dist",
);

export default {
  appId: "com.qihaoai.desktop",
  productName: "企好AI",
  artifactName: "QiHaoAI-Desktop-${version}-win-${arch}.${ext}",
  directories: { output: "dist", buildResources: "build" },
  ...(fs.existsSync(path.join(localElectronDist, "electron.exe"))
    ? { electronDist: localElectronDist }
    : {}),
  asarUnpack: ["node_modules/@embedpdf/**/*.wasm"],
  files: [
    "main.mjs",
    "preload.cjs",
    "chat-url.mjs",
    "window-state.mjs",
    "workspace-files.mjs",
    "workspace-parsers.mjs",
    "build/icon.png",
    "package.json",
  ],
  extraMetadata: { eapChatUrl: parseChatUrl(process.env.EAP_CHAT_URL).href },
  win: {
    icon: "build/icon.ico",
    signAndEditExecutable: false,
  },
  nsis: {
    installerIcon: "build/icon.ico",
    uninstallerIcon: "build/icon.ico",
    shortcutName: "企好AI",
    uninstallDisplayName: "企好AI",
  },
};
