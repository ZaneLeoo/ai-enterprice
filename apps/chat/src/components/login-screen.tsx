import { type FC, type FormEvent, useEffect, useState } from "react";
import {
  BookOpenIcon,
  Building2Icon,
  CheckIcon,
  ChevronDownIcon,
  EyeIcon,
  EyeOffIcon,
  FileTextIcon,
  GlobeIcon,
  LoaderCircleIcon,
} from "lucide-react";
import { ApiError, api, errorText, type TenantChoice, type UserSession } from "../api";
import { cn } from "../lib/utils";
import { clearSavedLogin, readSavedLogin, saveLogin } from "../lib/saved-login";
import { readRecentTenants, rememberTenant } from "../lib/tenants";
import { BrandMark } from "./brand-mark";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

const DEFAULT_TENANT_CODE = import.meta.env.VITE_TENANT_CODE ?? "";

const capabilities: { icon: FC<{ className?: string }>; title: string; detail: string }[] = [
  {
    icon: BookOpenIcon,
    title: "企业知识",
    detail: "回答引用内部文档，来源可逐条追溯",
  },
  {
    icon: GlobeIcon,
    title: "联网检索",
    detail: "需要外部信息时自动搜索，并标注出处",
  },
  {
    icon: FileTextIcon,
    title: "办公产物",
    detail: "Word、Excel、PPT 生成后可直接下载",
  },
];

function BrandLockup({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <BrandMark className={compact ? "size-8" : "size-9"} />
      <span
        className={cn(
          "font-semibold tracking-tight",
          compact ? "text-[17px] leading-none" : "text-[20px] leading-none",
        )}
      >
        企好AI
      </span>
    </div>
  );
}

/**
 * 未登录时的独立登录页：左侧品牌与能力说明，右侧企业账号表单。
 * 租户由账号自动识别，命中多个时在卡片右上角选择。
 */
export function LoginScreen({ onLoggedIn }: { onLoggedIn: (session: UserSession) => void }) {
  // 勾选“记住密码”时，下一次打开直接用上次的账号与密码填充。
  const [saved] = useState(readSavedLogin);
  const [username, setUsername] = useState(saved?.username ?? "");
  const [password, setPassword] = useState(saved?.password ?? "");
  const [remember, setRemember] = useState(saved !== null);
  const [revealPassword, setRevealPassword] = useState(false);
  const [tenantChoices, setTenantChoices] = useState<TenantChoice[]>([]);
  const [tenantCode, setTenantCode] = useState(DEFAULT_TENANT_CODE);
  const [resolving, setResolving] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [needsTenant, setNeedsTenant] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [loginError, setLoginError] = useState("");

  const selectedTenant = tenantChoices.find((tenant) => tenant.code === tenantCode);
  const multipleTenants = tenantChoices.length > 1;

  // 凭据填完后由服务端按密码反查租户：唯一匹配直接登录，多个匹配交给右上角选择。
  useEffect(() => {
    const name = username.trim();
    if (!name || !password) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      setResolving(true);
      void api<{ tenants: TenantChoice[] }>("/auth/tenants", {
        method: "POST",
        body: JSON.stringify({ username: name, password }),
      })
        .then((result) => {
          if (cancelled) return;
          setTenantChoices(result.tenants);
          setTenantCode((current: string) => {
            if (result.tenants.length === 1) return result.tenants[0]!.code;
            if (result.tenants.some((tenant) => tenant.code === current)) return current;
            const recent = readRecentTenants();
            return result.tenants.find((tenant) => recent.includes(tenant.code))?.code ?? "";
          });
        })
        .catch(() => {
          if (cancelled) return;
          setTenantChoices([]);
          setTenantCode(DEFAULT_TENANT_CODE);
        })
        .finally(() => {
          if (!cancelled) setResolving(false);
        });
    }, 500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [username, password]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!username.trim() || !password || submitting) return;
    if (multipleTenants && !tenantCode) {
      setNeedsTenant(true);
      setPickerOpen(true);
      setLoginError("该账号属于多个租户，请在右上角选择所属租户。");
      return;
    }
    setSubmitting(true);
    setLoginError("");
    setNeedsTenant(false);
    try {
      const session = await api<UserSession>("/auth/login", {
        method: "POST",
        body: JSON.stringify({
          username: username.trim(),
          password,
          ...(tenantCode ? { tenant_code: tenantCode } : {}),
        }),
      });
      if (remember) {
        saveLogin({ username: username.trim(), password });
      } else {
        clearSavedLogin();
      }
      setPassword(remember ? password : "");
      rememberTenant(session.tenant_code ?? tenantCode);
      onLoggedIn(session);
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === "tenant_required") {
        setNeedsTenant(true);
        setPickerOpen(true);
        setLoginError("该账号属于多个租户，请在右上角选择所属租户。");
      } else {
        setLoginError(errorText(failure));
      }
    } finally {
      setSubmitting(false);
    }
  }

  function renderTenantChip() {
    if (!username.trim() || !password) return null;
    if (resolving) {
      return (
        <span className="border-border text-muted-foreground inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px]">
          <LoaderCircleIcon className="size-3 animate-spin" />
          识别中
        </span>
      );
    }
    if (tenantChoices.length === 0) return null;
    if (!multipleTenants) {
      return (
        <span
          data-slot="tenant-chip"
          title="由账号自动识别"
          className="border-border text-muted-foreground inline-flex max-w-[10rem] items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px]"
        >
          <Building2Icon className="size-3 shrink-0" />
          <span className="truncate">{tenantChoices[0]!.name}</span>
        </span>
      );
    }
    return (
      <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label="选择租户"
            data-slot="tenant-chip"
            className={cn(
              "inline-flex max-w-[10rem] items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition-colors",
              needsTenant || !selectedTenant
                ? "border-primary/50 bg-primary-soft text-primary-soft-foreground hover:bg-primary-soft-hover"
                : "border-border text-muted-foreground hover:bg-muted",
            )}
          >
            <Building2Icon className="size-3 shrink-0" />
            <span className="truncate">{selectedTenant?.name ?? "选择租户"}</span>
            <ChevronDownIcon className="size-3 shrink-0 opacity-70" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" sideOffset={6} className="w-56 p-1">
          <p className="text-muted-foreground px-2 py-1.5 text-[11px]">该账号属于多个租户</p>
          {tenantChoices.map((tenant) => (
            <button
              key={tenant.code}
              type="button"
              onClick={() => {
                setTenantCode(tenant.code);
                setNeedsTenant(false);
                setPickerOpen(false);
                setLoginError("");
              }}
              aria-pressed={tenant.code === tenantCode}
              className="hover:bg-muted flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-[12px]"
            >
              <span className="truncate">{tenant.name}</span>
              {tenant.code === tenantCode && (
                <CheckIcon className="text-primary size-3.5 shrink-0" />
              )}
            </button>
          ))}
        </PopoverContent>
      </Popover>
    );
  }

  return (
    <div className="bg-background flex min-h-dvh flex-col lg:flex-row">
      <aside className="bg-primary-soft border-primary-soft-foreground/10 relative hidden flex-1 flex-col border-r px-14 py-12 lg:flex">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(120%_80%_at_12%_0%,rgba(255,255,255,0.85),transparent_55%)]"
        />
        <div className="relative">
          <BrandLockup />
        </div>
        <div className="relative flex flex-1 flex-col justify-center gap-9">
          <p className="max-w-[26rem] text-[32px] leading-[1.28] font-semibold tracking-[-0.015em]">
            登录企业工作台，
            <br />
            把知识与工单交给 AI 助手。
          </p>
          <ul className="flex max-w-[26rem] flex-col gap-3">
            {capabilities.map(({ icon: Icon, title, detail }) => (
              <li
                key={title}
                className="bg-card/80 border-primary-soft-foreground/10 flex items-start gap-3 rounded-xl border p-3 shadow-[0_1px_2px_rgba(16,24,40,0.04)]"
              >
                <span className="border-primary-soft-foreground/15 bg-primary-soft-foreground/[0.06] mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border">
                  <Icon className="size-4" />
                </span>
                <span className="flex flex-col gap-0.5">
                  <span className="text-[13.5px] leading-5 font-semibold">{title}</span>
                  <span className="text-primary-soft-foreground/70 text-[12px] leading-5">
                    {detail}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>
        <p className="text-primary-soft-foreground/55 relative text-[10.5px] leading-4">
          企业内部统一部署 · 文档不外流 · 账号由企业管理员统一分配
        </p>
      </aside>

      <main className="bg-muted/40 flex flex-1 items-center justify-center px-4 py-8 sm:px-8">
        <div className="bg-card w-full max-w-[26rem] rounded-2xl border p-6 shadow-[0_1px_2px_rgba(16,24,40,0.04),0_12px_32px_-20px_rgba(16,24,40,0.18)] sm:p-8">
          <div className="mb-6 flex flex-col gap-5">
            <div className="lg:hidden">
              <BrandLockup compact />
            </div>
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-3">
                <h1 className="text-[23px] leading-tight font-semibold tracking-tight">
                  登录 企好AI
                </h1>
                {renderTenantChip()}
              </div>
              <p className="text-muted-foreground text-[13px] leading-5">
                使用企业账号，开启智能工作。
              </p>
            </div>
          </div>

          <form className="flex flex-col gap-4" onSubmit={(event) => void handleSubmit(event)}>
            <label className="flex flex-col gap-1.5">
              <span className="text-[12px] font-medium">用户名</span>
              <Input
                name="username"
                autoComplete="username"
                autoFocus
                className="h-10 rounded-lg text-sm"
                value={username}
                onChange={(event) => {
                  setUsername(event.target.value);
                  setTenantChoices([]);
                  setTenantCode(DEFAULT_TENANT_CODE);
                  setNeedsTenant(false);
                  setPickerOpen(false);
                }}
                placeholder="请输入用户名"
                aria-label="用户名"
                required
              />
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-[12px] font-medium">密码</span>
              <span className="relative block">
                <Input
                  type={revealPassword ? "text" : "password"}
                  name="password"
                  autoComplete="current-password"
                  className="h-10 rounded-lg pr-10 text-sm"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="请输入密码"
                  aria-label="密码"
                  required
                />
                <button
                  type="button"
                  onClick={() => setRevealPassword((current) => !current)}
                  aria-label={revealPassword ? "隐藏密码" : "显示密码"}
                  className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 absolute inset-y-0 right-1 my-auto flex size-7 items-center justify-center rounded-md outline-none focus-visible:ring-[3px]"
                >
                  {revealPassword ? (
                    <EyeOffIcon className="size-3.5" />
                  ) : (
                    <EyeIcon className="size-3.5" />
                  )}
                </button>
              </span>
            </label>

            <div className="flex items-center justify-between gap-3">
              <label className="text-muted-foreground flex cursor-pointer items-center gap-1.5 text-[11.5px]">
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(event) => {
                    setRemember(event.target.checked);
                    if (!event.target.checked) clearSavedLogin();
                  }}
                  className="accent-primary size-3.5 cursor-pointer rounded"
                  aria-label="记住密码"
                />
                记住密码
              </label>
              <span className="text-muted-foreground/80 text-[11px] leading-4">
                忘记密码请联系租户管理员
              </span>
            </div>

            {loginError && (
              <p
                role="alert"
                className="border-destructive/25 bg-destructive/[0.06] text-destructive rounded-lg border px-3 py-2 text-[12px] leading-5"
              >
                {loginError}
              </p>
            )}

            <Button
              type="submit"
              className="mt-1 h-10 w-full rounded-lg"
              disabled={submitting || !username.trim() || !password}
            >
              {submitting && <LoaderCircleIcon className="size-4 animate-spin" />}
              {submitting ? "正在登录…" : "登录"}
            </Button>
          </form>

          <p className="text-muted-foreground/80 mt-5 text-[11px] leading-4">
            登录即表示同意遵守企业数据使用规范。
          </p>
        </div>
      </main>
    </div>
  );
}
