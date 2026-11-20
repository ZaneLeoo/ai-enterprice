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
  appId: "com.eap.desktop",
  productName: "EAP 工作助手",
  artifactName: "EAP-Desktop-${version}-win-${arch}.${ext}",
  directories: { output: "dist" },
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
    "package.json",
  ],
  extraMetadata: { eapChatUrl: parseChatUrl(process.env.EAP_CHAT_URL).href },
  win: { signAndEditExecutable: false },
};
