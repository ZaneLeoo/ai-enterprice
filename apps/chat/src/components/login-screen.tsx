import { type FormEvent, useEffect, useState } from "react";
import {
  Building2Icon,
  CheckIcon,
  ChevronDownIcon,
  EyeIcon,
  EyeOffIcon,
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

/**
 * 未登录时的独立登录页（极净留白居中布局）。
 * 租户由账号自动识别，命中多个时显示租户切换胶囊。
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
    <div className="relative flex min-h-dvh flex-col items-center justify-between overflow-hidden bg-[#fafafb] px-6 py-8 text-[#0f172a] dark:bg-background dark:text-foreground">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(60%_45%_at_50%_0%,rgba(25,82,230,0.06),transparent_70%)] dark:bg-[radial-gradient(60%_45%_at_50%_0%,rgba(59,130,246,0.14),transparent_70%)]"
      />
      <div className="h-4 shrink-0" />

      <main className="relative z-10 flex w-full max-w-[22.5rem] flex-col items-center py-6">
        <BrandMark className="size-11 rounded-[12px] shadow-[0_10px_24px_-10px_rgba(15,23,42,0.22)] dark:shadow-[0_10px_28px_-10px_rgba(0,0,0,0.55)]" />
        <h1 className="mt-4 text-[23px] leading-tight font-semibold tracking-[-0.02em]">
          登录 企好AI
        </h1>
        <p className="text-muted-foreground mt-1.5 text-[13px] leading-5">输入企业账号继续</p>

        {renderTenantChip() && <div className="mt-3">{renderTenantChip()}</div>}

        <form
          className="mt-7 flex w-full flex-col gap-4"
          onSubmit={(event) => void handleSubmit(event)}
        >
          <label className="flex flex-col gap-1.5">
            <span className="text-foreground/85 text-[12px] font-medium">用户名</span>
            <Input
              name="username"
              autoComplete="username"
              autoFocus
              className="bg-card dark:bg-card h-10.5 rounded-xl border-[#e2e8f0] px-3.5 text-sm shadow-[0_1px_2px_rgba(15,23,42,0.03)] focus-visible:border-[#1952e6] focus-visible:ring-[#1952e6]/15 dark:border-border"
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
            <span className="text-foreground/85 text-[12px] font-medium">密码</span>
            <span className="relative block">
              <Input
                type={revealPassword ? "text" : "password"}
                name="password"
                autoComplete="current-password"
                className="bg-card dark:bg-card h-10.5 rounded-xl border-[#e2e8f0] pr-10 pl-3.5 text-sm shadow-[0_1px_2px_rgba(15,23,42,0.03)] focus-visible:border-[#1952e6] focus-visible:ring-[#1952e6]/15 dark:border-border"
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
                className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 absolute inset-y-0 right-1.5 my-auto flex size-8 items-center justify-center rounded-lg outline-none focus-visible:ring-[3px]"
              >
                {revealPassword ? (
                  <EyeOffIcon className="size-4" />
                ) : (
                  <EyeIcon className="size-4" />
                )}
              </button>
            </span>
          </label>

          <div className="flex items-center justify-between gap-3 pt-0.5">
            <label className="text-muted-foreground hover:text-foreground flex cursor-pointer items-center gap-1.5 text-[12px] transition-colors">
              <input
                type="checkbox"
                checked={remember}
                onChange={(event) => {
                  setRemember(event.target.checked);
                  if (!event.target.checked) clearSavedLogin();
                }}
                className="size-3.5 cursor-pointer rounded accent-[#1952e6]"
                aria-label="记住密码"
              />
              记住密码
            </label>
            <span className="text-muted-foreground/75 text-[11.5px]">忘记密码？联系管理员</span>
          </div>

          {loginError && (
            <p
              role="alert"
              className="border-destructive/25 bg-destructive/[0.06] text-destructive rounded-xl border px-3.5 py-2.5 text-[12px] leading-5"
            >
              {loginError}
            </p>
          )}

          <Button
            type="submit"
            className="mt-1 h-10.5 w-full rounded-xl bg-[#1952e6] text-[13.5px] font-medium text-white shadow-[0_8px_20px_-10px_rgba(25,82,230,0.65)] transition-colors hover:bg-[#1445c4] active:bg-[#1039a6] dark:bg-[#1952e6] dark:text-white dark:hover:bg-[#1445c4]"
            disabled={submitting}
          >
            {submitting && <LoaderCircleIcon className="size-4 animate-spin" />}
            {submitting ? "正在登录…" : "登录"}
          </Button>
        </form>
      </main>

      <footer className="text-muted-foreground/70 relative z-10 text-[11px] tracking-wide">
        企好AI · 内部专享部署
      </footer>
    </div>
  );
}
