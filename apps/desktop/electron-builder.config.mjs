import parseChatUrl from "./chat-url.mjs";

export default {
  appId: "com.eap.desktop",
  productName: "EAP 工作助手",
  artifactName: "EAP-Desktop-${version}-win-${arch}.${ext}",
  directories: { output: "dist" },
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
