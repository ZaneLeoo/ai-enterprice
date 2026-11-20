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

const pillars: { index: string; title: string; detail: string }[] = [
  { index: "01", title: "企业知识", detail: "内部文档溯源问答" },
  { index: "02", title: "本地工作区", detail: "授权目录安全读写" },
  { index: "03", title: "智能文档", detail: "办公文件即刻生成" },
];

function BrandLockup({ dark = false, compact = false }: { dark?: boolean; compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <BrandMark
        className={cn(
          compact ? "size-8" : "size-9",
          dark &&
            "ring-1 ring-white/15 rounded-[9px] shadow-[0_6px_20px_-6px_rgba(25,82,230,0.75)]",
        )}
      />
      <div className="flex items-center gap-2.5">
        <span
          className={cn(
            "font-semibold tracking-tight",
            compact ? "text-[17px] leading-none" : "text-[19px] leading-none",
            dark ? "text-white" : "text-foreground",
          )}
        >
          企好AI
        </span>
        {!compact && (
          <span
            className={cn(
              "rounded-full px-2 py-0.5 text-[10.5px] font-medium tracking-wide",
              dark
                ? "border border-white/15 bg-white/[0.06] text-white/70"
                : "bg-muted text-muted-foreground",
            )}
          >
            智能工作台
          </span>
        )}
      </div>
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
      {/* 左侧深蓝品牌视觉画布：与 CWMM 蓝绿标识呼应的极简建筑感布局 */}
      <aside className="relative hidden flex-[1.08] flex-col justify-between overflow-hidden bg-[#0a1329] px-14 py-12 text-white lg:flex">
        {/* 柔和蓝绿环境光晕 + 极细点阵纹理 */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(68%_56%_at_18%_14%,rgba(25,82,230,0.48),transparent_70%),radial-gradient(46%_42%_at_86%_82%,rgba(0,229,139,0.16),transparent_68%)]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.16]"
          style={{
            backgroundImage: "radial-gradient(rgba(255,255,255,0.6) 1px, transparent 1px)",
            backgroundSize: "28px 28px",
            maskImage: "radial-gradient(ellipse 75% 70% at 35% 45%, #000 15%, transparent 100%)",
          }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/20 to-transparent"
        />

        <div className="relative z-10">
          <BrandLockup dark />
        </div>

        <div className="relative z-10 my-auto flex max-w-[30rem] flex-col gap-10 py-10">
          <div className="flex flex-col gap-4">
            <div className="inline-flex w-fit items-center gap-2 rounded-full border border-white/12 bg-white/[0.05] px-3 py-1 text-[11.5px] tracking-wide text-white/75 backdrop-blur-xs">
              <span
                aria-hidden="true"
                className="size-1.5 rounded-full bg-[#00e58b] shadow-[0_0_8px_#00e58b]"
              />
              企业级 AI 协同空间
            </div>
            <p className="text-[36px] leading-[1.24] font-semibold tracking-[-0.025em] text-white">
              让企业知识与文件，
              <br />
              <span className="bg-gradient-to-r from-white via-[#cfe0ff] to-[#7ef5c2] bg-clip-text text-transparent">
                即问即用。
              </span>
            </p>
            <p className="max-w-[28rem] text-[14px] leading-relaxed text-white/60">
              连接企业知识库、多模型与本地工作区，专注高价值决策与创作。
            </p>
          </div>

          <div className="grid grid-cols-3 gap-5 border-t border-white/12 pt-7">
            {pillars.map(({ index, title, detail }) => (
              <div key={title} className="flex flex-col gap-1.5">
                <span className="font-mono text-[11px] text-[#7ef5c2]/80">{index}</span>
                <span className="text-[13.5px] font-medium text-white/95">{title}</span>
                <span className="text-[12px] leading-5 text-white/50">{detail}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="relative z-10 flex items-center justify-between text-[11.5px] text-white/40">
          <span>企业内网专享部署</span>
          <span>数据可控 · 权限可溯</span>
        </div>
      </aside>

      {/* 右侧极简留白表单区：无重边框浮卡，克制清晰 */}
      <main className="bg-background relative flex flex-1 items-center justify-center px-6 py-10 sm:px-10">
        <div className="w-full max-w-[23rem]">
          <div className="mb-8 flex flex-col gap-6">
            <div className="lg:hidden">
              <BrandLockup compact />
            </div>
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-3">
                <h1 className="text-foreground text-[26px] leading-tight font-semibold tracking-[-0.02em]">
                  登录 企好AI
                </h1>
                {renderTenantChip()}
              </div>
              <p className="text-muted-foreground text-[13.5px] leading-5">
                输入企业账号，进入智能工作台
              </p>
            </div>
          </div>

          <form className="flex flex-col gap-4" onSubmit={(event) => void handleSubmit(event)}>
            <label className="flex flex-col gap-1.5">
              <span className="text-foreground/85 text-[12.5px] font-medium">用户名</span>
              <Input
                name="username"
                autoComplete="username"
                autoFocus
                className="bg-muted/35 focus-visible:bg-background h-11 rounded-xl px-3.5 text-sm shadow-none transition-colors"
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
              <span className="text-foreground/85 text-[12.5px] font-medium">密码</span>
              <span className="relative block">
                <Input
                  type={revealPassword ? "text" : "password"}
                  name="password"
                  autoComplete="current-password"
                  className="bg-muted/35 focus-visible:bg-background h-11 rounded-xl pr-10 pl-3.5 text-sm shadow-none transition-colors"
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
              <label className="text-muted-foreground hover:text-foreground flex cursor-pointer items-center gap-2 text-[12.5px] transition-colors">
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
              <span className="text-muted-foreground/75 text-[12px]">忘记密码？联系管理员</span>
            </div>

            {loginError && (
              <p
                role="alert"
                className="border-destructive/25 bg-destructive/[0.06] text-destructive rounded-xl border px-3.5 py-2.5 text-[12.5px] leading-5"
              >
                {loginError}
              </p>
            )}

            <Button
              type="submit"
              className="mt-2 h-11 w-full rounded-xl text-[14px] font-medium shadow-[0_8px_20px_-10px_rgba(25,82,230,0.65)] transition-all disabled:shadow-none"
              disabled={submitting || !username.trim() || !password}
            >
              {submitting && <LoaderCircleIcon className="size-4 animate-spin" />}
              {submitting ? "正在登录…" : "登录"}
            </Button>
          </form>

          <p className="text-muted-foreground/65 mt-8 text-center text-[11.5px] leading-4">
            账号由企业统一分配 · 登录即遵守数据安全规范
          </p>
        </div>
      </main>
    </div>
  );
}
