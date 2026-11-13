import { Alert, Button, Empty, Skeleton } from "antd";
import type { ReactNode } from "react";
import "./PanelBoundary.css";

export type PanelBoundaryProps = {
  /** 首次加载或重新加载中：渲染骨架，避免先闪出「0」「暂无数据」或整片空白。 */
  loading?: boolean;
  /** 加载失败文案；传入后替代正常内容，避免把失败渲染成空态。 */
  error?: string;
  onRetry?: () => void;
  /** 自定义骨架，与真实内容同尺寸；缺省为 4 行列表骨架。 */
  skeleton?: ReactNode;
  /** 数据已加载但确实为空。 */
  empty?: boolean;
  emptyText?: ReactNode;
  children: ReactNode;
};

/**
 * 面板统一三态：加载中 → 骨架，失败 → 错误 + 重试，为空 → 空态。
 * 只负责展示，不参与请求，避免各面板各写一套 spin/empty 组合。
 */
export function PanelBoundary({
  loading,
  error,
  onRetry,
  skeleton,
  empty,
  emptyText,
  children,
}: PanelBoundaryProps) {
  if (error) {
    return (
      <div className="eap-panel-boundary" role="alert">
        <Alert
          type="error"
          showIcon
          title="加载失败"
          description={
            <span>
              {error}
              {onRetry ? (
                <Button size="small" style={{ marginLeft: 8 }} onClick={onRetry}>
                  重试
                </Button>
              ) : null}
            </span>
          }
        />
      </div>
    );
  }

  if (loading) {
    return (
      <div className="eap-panel-boundary" aria-busy="true">
        {skeleton ?? <Skeleton active paragraph={{ rows: 4 }} />}
      </div>
    );
  }

  if (empty) {
    return (
      <div className="eap-panel-boundary">
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText ?? "暂无数据"} />
      </div>
    );
  }

  return <>{children}</>;
}
