export default function parseChatUrl(value = "http://127.0.0.1:8081") {
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
    url.username ||
    url.password
  ) {
    throw new Error("EAP Chat 地址需使用 HTTPS 或本机 HTTP，且不能包含凭据。");
  }
  return url;
}
