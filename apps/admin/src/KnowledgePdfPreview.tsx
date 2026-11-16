import { PDFViewer } from "@embedpdf/viewer-react";

export default function KnowledgePdfPreview({ url }: { url: string }) {
  return (
    <PDFViewer
      src={url}
      style={{ display: "block", height: 620 }}
      locale="zh-CN"
      theme={{ preference: "light" }}
      readOnly
      features={{
        "documents.open": false,
        "documents.tabs": false,
        annotations: false,
        comments: false,
        forms: false,
        signatures: false,
        attachments: false,
        pages: false,
        measurement: false,
        snapshots: false,
        redaction: false,
      }}
      warnBeforeLeaving={false}
    />
  );
}
