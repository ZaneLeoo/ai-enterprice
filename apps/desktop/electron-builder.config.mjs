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
  directories: { output: "dist", buildResources: "assets" },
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
    "assets/icon.png",
    "assets/icon.ico",
    "package.json",
  ],
  extraMetadata: { eapChatUrl: parseChatUrl(process.env.EAP_CHAT_URL).href },
  win: {
    icon: "assets/icon.ico",
    signAndEditExecutable: false,
  },
  nsis: {
    installerIcon: "assets/icon.ico",
    uninstallerIcon: "assets/icon.ico",
    shortcutName: "企好AI",
    uninstallDisplayName: "企好AI",
  },
};
