import { Button, Image, Spin } from "antd";
import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { adminAssetUrls } from "./knowledgeMarkdown";

export function KnowledgeImage({ src, description }: { src: string; description: string }) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  return (
    <span className="eap-knowledge-image">
      {failed ? (
        <span role="alert">
          图片加载失败。
          <Button
            size="small"
            onClick={() => {
              setFailed(false);
              setAttempt(attempt + 1);
            }}
          >
            重试
          </Button>
        </span>
      ) : (
        <Image
          key={attempt}
          src={src}
          alt={description.slice(0, 140) || "文档图片"}
          loading="lazy"
          placeholder={<Spin />}
          onError={() => setFailed(true)}
        />
      )}
      {description && <span className="eap-knowledge-image-caption">{description}</span>}
    </span>
  );
}

export function KnowledgeMarkdown({
  content,
  assetUrls = [],
}: {
  content: string;
  assetUrls?: readonly string[];
}) {
  const images = new Map(
    adminAssetUrls(assetUrls).map((url) => [url.split("/").at(-1)!.split("?")[0]!, url]),
  );
  return (
    <div className="eap-markdown-preview">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ children }) => <div className="eap-markdown-paragraph">{children}</div>,
          img: ({ src, alt }) => {
            const url = typeof src === "string" ? images.get(src) : undefined;
            return url ? (
              <KnowledgeImage key={url} src={url} description={alt ?? ""} />
            ) : (
              <span role="alert">{alt || "文档图片"}（图片引用无效）</span>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
      {[...images]
        .filter(([id]) => !content.includes(`](${id})`))
        .map(([, url]) => (
          <KnowledgeImage key={url} src={url} description="关联原图" />
        ))}
    </div>
  );
}
