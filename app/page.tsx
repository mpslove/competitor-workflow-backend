"use client";

import { useEffect, useMemo, useRef, useState } from "react";

type ProviderKey = "fastmoss" | "kalodata" | "zhenghe";
type SourceState = { status: string; phase: string; importedCount: number; exportedCount?: number; lastError?: string; browserJobId?: string; scriptPid?: number; scriptPercent?: number; collectedCount?: number; message?: string; account?: { masked?: string; plan?: string }; warnings?: string[]; appliedFilters?: string[]; matchMode?: string };
type Candidate = {
  id: string; title: string; videoUrl: string; productName: string; creator: string; market: string;
  views: number; likes: number; comments: number; shares: number; orders: number; gmv: number;
  publishedAt: string; score: number; sourceNames: string[]; selected: boolean;
};
type Task = {
  id: string; name: string; status: string; phase: string; createdAt: string; updatedAt: string;
  product: { name: string; sku: string; category: string; productUrl: string; imageUrl: string; keywords: string[] };
  filters: Record<string, string | number>; sources: Record<ProviderKey, SourceState>; candidates: Candidate[];
  rankingVideos?: Candidate[]; growthSync?: { status?: string; syncedAt?: string; rankingCount?: number; videoCount?: number };
  collectionRevision?: number; collectionRunId?: string; collectionRuns?: { id: string; revision: number; status: string; startedAt: string; completedAt?: string; error?: string }[];
  events: { at: string; level: string; message: string }[]; exportFile?: string;
};
type Provider = { key: ProviderKey; name: string; color: string; moduleName: string; workflow: string[]; homepage: string };

const apiRoot = () => typeof window === "undefined" ? "http://127.0.0.1:3108/api" : `${window.location.protocol}//${window.location.hostname}:3108/api`;
const marketOptions = [["GLOBAL", "全球"], ["US", "美国"], ["ID", "印尼"], ["UK", "英国"], ["PH", "菲律宾"], ["TH", "泰国"], ["MY", "马来西亚"], ["VN", "越南"], ["SG", "新加坡"], ["MX", "墨西哥"], ["ES", "西班牙"], ["DE", "德国"], ["IT", "意大利"], ["FR", "法国"], ["BR", "巴西"], ["JP", "日本"], ["PL", "波兰"], ["NL", "荷兰"], ["BE", "比利时"], ["CZ", "捷克"], ["AT", "奥地利"], ["GR", "希腊"], ["PT", "葡萄牙"], ["HU", "匈牙利"]];
const categoryOptions = ["全部", "家居用品", "厨房用品", "家纺布艺", "家电", "女装与女士内衣", "穆斯林时尚", "鞋靴", "美妆个护", "手机与数码", "电脑办公", "宠物用品", "母婴用品", "运动与户外", "玩具和爱好", "家具", "五金工具", "家装建材", "汽车与摩托车", "时尚配件", "食品饮料", "保健", "图书、杂志和音频", "儿童时尚", "男装与男士内衣", "箱包", "虚拟商品", "二手", "收藏品", "珠宝与衍生品", "票务与代金券"];
const blankForm = {
  name: "", imageUrl: "", category: "全部", market: "US", searchPeriod: "recent30", sortBy: "orders", targetCount: "100",
};
const phaseLabels: Record<string, string> = {
  draft: "待启动", collecting: "采集中", waiting_login: "等待登录", waiting_manual_export: "等待平台导出",
  script_starting: "正在启动脚本", waiting_script_slot: "脚本排队中", script_filtering: "正在应用筛选", script_collecting: "脚本采集中", script_failed: "脚本执行异常",
  waiting_for_codex_browser: "等待 Codex 浏览器", importing: "解析数据", ready_for_review: "待审核", ready_for_growth: "可同步", completed: "已同步", completed_no_match: "未找到相关结果", failed: "执行异常", blocked: "需要处理",
};
const providerStatus: Record<string, string> = {
  idle: "未开始", browser_session_ready: "会话待确认", browser_open: "浏览器已打开", waiting_login: "等待登录", ready: "可采集",
  script_starting: "正在启动脚本", waiting_script_slot: "脚本排队中", script_filtering: "正在筛选", script_collecting: "脚本采集中", script_failed: "脚本异常",
  queued: "等待浏览器执行", collecting: "自动采集中", waiting_export: "等待导出文件", imported: "已导入", failed: "异常",
};

function formatNumber(value: number) {
  return new Intl.NumberFormat("zh-CN", { notation: value > 99999 ? "compact" : "standard", maximumFractionDigits: 1 }).format(value || 0);
}

function timeLabel(value: string) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function rankingLabel(filters: Record<string, string | number>) {
  if (filters.searchPeriod) {
    const searchPeriodLabels: Record<string, string> = { recent7: "近7天", recent30: "近30天", recent90: "近90天", recent180: "近180天", week: "周", month: "月" };
    return searchPeriodLabels[String(filters.searchPeriod)] || "近30天";
  }
  if (filters.rankingPeriod) {
    const periodLabels: Record<string, string> = { daily: "日榜", weekly: "周榜", monthly: "月榜" };
    const period = periodLabels[String(filters.rankingPeriod)] || "日榜";
    return `${period}${filters.dataDate ? ` · ${filters.dataDate}` : ""}`;
  }
  return `近 ${filters.days || 0} 天`;
}

function requestKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `request_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

async function api(path: string, options: RequestInit = {}) {
  const response = await fetch(`${apiRoot()}${path}`, { ...options, headers: { ...(options.body instanceof ArrayBuffer ? {} : { "Content-Type": "application/json" }), ...(options.headers || {}) } });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `请求失败（${response.status}）`);
  return payload;
}

export default function Home() {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [activeId, setActiveId] = useState("");
  const [view, setView] = useState<"tasks" | "new" | "accounts">("tasks");
  const [form, setForm] = useState(blankForm);
  const [selectedSources, setSelectedSources] = useState<ProviderKey[]>(["zhenghe"]);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [bridgeOnline, setBridgeOnline] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploadProvider, setUploadProvider] = useState<ProviderKey>("fastmoss");

  const activeTask = useMemo(() => tasks.find((task) => task.id === activeId) || tasks[0] || null, [tasks, activeId]);
  const activeSource = selectedSources[0] || "zhenghe";
  const displayVideos = useMemo(() => activeTask?.rankingVideos?.length ? activeTask.rankingVideos : activeTask?.candidates || [], [activeTask]);

  async function refresh(silent = false) {
    try {
      const [health, config, list] = await Promise.all([api("/health"), api("/config"), api("/tasks")]);
      setBridgeOnline(Boolean(health.ok));
      setProviders(config.providers);
      setTasks(list.tasks);
      setActiveId((current) => current || list.tasks[0]?.id || "");
    } catch (error) {
      setBridgeOnline(false);
      if (!silent) setNotice(error instanceof Error ? error.message : "本地执行服务未启动");
    }
  }

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(true), 3000);
    return () => window.clearInterval(timer);
  }, []);

  function toast(message: string) {
    setNotice(message);
    window.setTimeout(() => setNotice(""), 3200);
  }

  async function createTask(event: React.FormEvent) {
    event.preventDefault();
    if (!form.name.trim()) return toast("请先填写商品名称");
    if (selectedSources.length === 1 && selectedSources[0] === "zhenghe" && !/^https?:\/\//i.test(form.imageUrl.trim())) return toast("郑和识图搜索需要可访问的商品图片 URL");
    setBusy("create");
    try {
      const isZhengheScript = selectedSources.length === 1 && selectedSources[0] === "zhenghe";
      const payload = {
        product: { name: form.name, imageUrl: form.imageUrl.trim(), category: activeSource === "zhenghe" ? "" : form.category },
        filters: activeSource === "zhenghe"
          ? { sourceModule: "product_search_first", market: form.market, searchPeriod: form.searchPeriod, sortBy: form.sortBy, targetCount: Number(form.targetCount) }
          : { sourceModule: "provider_video_rank", market: form.market, category: form.category, targetCount: Number(form.targetCount) },
        ...(isZhengheScript ? { requestKey: requestKey() } : { sourceKeys: selectedSources }),
      };
      const result = await api(isZhengheScript ? "/automations/zhenghe" : "/tasks", { method: "POST", body: JSON.stringify(payload) });
      await refresh(true);
      setActiveId(result.task.id);
      setView("tasks");
      toast(isZhengheScript ? "郑和自动采集脚本已启动" : "采集任务已创建");
    } catch (error) { toast(error instanceof Error ? error.message : "创建失败"); }
    finally { setBusy(""); }
  }

  async function action(taskId: string, actionName: string, body: object = {}) {
    setBusy(`${taskId}:${actionName}`);
    try {
      const result = await api(`/tasks/${taskId}/${actionName}`, { method: "POST", body: JSON.stringify(body) });
      await refresh(true);
      toast(result.message || "操作已完成");
    } catch (error) { toast(error instanceof Error ? error.message : "操作失败"); }
    finally { setBusy(""); }
  }

  async function syncBrowserJob(taskId: string, provider: ProviderKey) {
    setBusy(`${taskId}:browser-job`);
    try {
      const result = await api(`/tasks/${taskId}/browser-job?provider=${provider}`);
      await refresh(true);
      toast(result.job?.result ? "Codex 浏览器数据已回填" : result.job?.blocked ? "任务需要登录或人工处理" : "Codex 浏览器仍在执行");
    } catch (error) { toast(error instanceof Error ? error.message : "同步失败"); }
    finally { setBusy(""); }
  }

  async function importFile(file: File | null) {
    if (!file || !activeTask) return;
    setBusy("upload");
    try {
      const buffer = await file.arrayBuffer();
      const response = await fetch(`${apiRoot()}/tasks/${activeTask.id}/import?provider=${uploadProvider}`, {
        method: "POST", headers: { "Content-Type": "application/octet-stream", "X-Filename": encodeURIComponent(file.name) }, body: buffer,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "导入失败");
      await refresh(true);
      toast(`已导入 ${result.importedCount} 条，去重后 ${result.candidateCount} 条`);
    } catch (error) { toast(error instanceof Error ? error.message : "导入失败"); }
    finally { setBusy(""); if (fileRef.current) fileRef.current.value = ""; }
  }

  function downloadExport(taskId: string, format: "json" | "csv") {
    window.open(`${apiRoot()}/tasks/${taskId}/export?format=${format}`, "_blank", "noopener,noreferrer");
    window.setTimeout(() => void refresh(true), 800);
  }

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark">CV</span><span><b>竞品视频采集器</b><small>Growth Intelligence</small></span></div>
        <nav>
          <button className={view === "tasks" ? "active" : ""} onClick={() => setView("tasks")}><span>▦</span>采集任务</button>
          <button className={view === "new" ? "active" : ""} onClick={() => setView("new")}><span>＋</span>新建工作流</button>
          <button className={view === "accounts" ? "active" : ""} onClick={() => setView("accounts")}><span>◉</span>数据源账号</button>
        </nav>
        <div className="sidebar-note"><b>独立项目 · 自动采集脚本</b><p>郑和任务由独立 Node 脚本和专用浏览器会话执行，完成后自动回填并同步增长工作台。</p></div>
        <div className={`bridge-state ${bridgeOnline ? "online" : "offline"}`}><i />{bridgeOnline ? "采集编排服务在线" : "本地工作台离线"}</div>
      </aside>

      <section className="workspace">
        <header className="topbar">
          <div><p className="eyebrow">COMPETITOR VIDEO WORKFLOW</p><h1>{view === "new" ? "创建采集任务" : view === "accounts" ? "数据源账号与浏览器" : "找竞品视频工作流"}</h1></div>
          <div className="top-actions"><button className="ghost" onClick={() => void refresh()}>刷新</button><button className="primary" onClick={() => setView("new")}>＋ 新建任务</button></div>
        </header>

        {view === "new" && <form className="new-task-layout" onSubmit={createTask}>
          <section className="panel form-panel">
            <div className="panel-heading"><span className="step-no">1</span><div><h2>设置商品项目</h2><p>郑和任务会把商品图提交给平台“识图搜索”；数据不会发送给 AI 商品内容中心。</p></div></div>
            <div className="form-grid">
              <label><span>商品项目名称 *</span><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="例如：无线蓝牙耳机竞品项目" /></label>
              <label><span>商品图片 URL {activeSource === "zhenghe" ? "*" : ""}</span><input value={form.imageUrl} onChange={(e) => setForm({ ...form, imageUrl: e.target.value })} placeholder="https://.../product.jpg" /></label>
            </div>
          </section>
          <section className="panel form-panel">
            <div className="panel-heading"><span className="step-no">2</span><div><h2>选择数据源</h2><p>郑和数据使用该项目专用的持久浏览器会话；首次登录后，后续任务可直接自动执行。</p></div></div>
            <div className="provider-choice-grid">{providers.map((provider) => {
              const checked = selectedSources.includes(provider.key);
              return <button type="button" key={provider.key} className={`provider-choice ${checked ? "selected" : ""}`} onClick={() => setSelectedSources([provider.key])}>
                <span className="provider-letter" style={{ background: provider.color }}>{provider.name[0]}</span><span><b>{provider.name}</b><small>{provider.moduleName}</small></span><i>{checked ? "✓" : "+"}</i>
              </button>;
            })}</div>
          </section>
          <section className="panel form-panel">
            <div className="panel-heading"><span className="step-no">3</span><div><h2>{activeSource === "zhenghe" ? "郑和识图结果筛选" : "数据源榜单筛选"}</h2><p>{activeSource === "zhenghe" ? "脚本上传步骤 1 的商品图执行识图搜索，只筛选国家、周期和排序；选择结果第一名后采集关联视频。" : "仅保留当前数据源通用可执行的市场、类目和采集数量。"}</p></div></div>
            <div className="form-grid cols-3">
              <label><span>国家/地区</span><select value={form.market} onChange={(e) => setForm({ ...form, market: e.target.value })}>{marketOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
              {activeSource !== "zhenghe" && <label><span>商品类目</span><select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>{categoryOptions.map((value) => <option key={value}>{value}</option>)}</select></label>}
              {activeSource === "zhenghe" && <>
                <label><span>排序指标</span><select value={form.sortBy} onChange={(e) => setForm({ ...form, sortBy: e.target.value })}><option value="orders">销量</option><option value="gmv">销售额</option><option value="price">售价</option><option value="commission">佣金</option><option value="totalOrders">总销量</option><option value="exposure">曝光量</option><option value="conversion">转化率</option><option value="relatedCreators">关联达人</option><option value="relatedVideos">关联视频</option><option value="relatedLives">关联直播</option><option value="listedAt">预估上架时间</option></select></label>
                <label><span>商品搜索周期</span><select value={form.searchPeriod} onChange={(e) => setForm({ ...form, searchPeriod: e.target.value })}><option value="recent7">近7天</option><option value="recent30">近30天</option><option value="recent90">近90天</option><option value="recent180">近180天</option><option value="week">周</option><option value="month">月</option></select></label>
              </>}
              <label><span>采集数量</span><input type="number" min="10" max="1000" value={form.targetCount} onChange={(e) => setForm({ ...form, targetCount: e.target.value })} /></label>
            </div>
          </section>
          <div className="create-bar"><span>预计采集上限 <b>{form.targetCount} 条 / 平台</b></span><button className="primary large" disabled={busy === "create" || !selectedSources.length}>{busy === "create" ? "正在创建…" : "创建自动采集任务 →"}</button></div>
        </form>}

        {view === "accounts" && <div className="account-grid">{providers.map((provider) => <article className="panel account-card" key={provider.key}>
          <div className="account-head"><span className="provider-letter large" style={{ background: provider.color }}>{provider.name[0]}</span><div><h2>{provider.name}</h2><a href={provider.homepage} target="_blank" rel="noreferrer">访问官网 ↗</a></div><span className="status ready">{provider.key === "zhenghe" ? "脚本专用会话" : "Codex 会话"}</span></div>
          <div className="module-flow">{provider.workflow.map((step, index) => <span key={step}><i>{index + 1}</i>{step}</span>)}</div>
          <div className="info-box"><b>首次使用方式</b><p>{provider.key === "zhenghe" ? "启动任务后会打开该项目专用浏览器；完成一次登录后，脚本会自动继续并在后续任务中复用登录状态。" : "在 Codex 内置浏览器打开平台官网并登录一次；采集任务会通过桥接队列复用该会话。"}</p></div>
          <p className="security-line">{provider.key === "zhenghe" ? "✓ 工作台不读取账号密码 · ✓ 登录状态仅保存在该项目专用浏览器 Profile · ✓ 验证码只由人工处理" : "✓ 项目不保存账号密码 · ✓ 复用 Codex 登录会话 · ✓ 验证码只由人工处理"}</p>
        </article>)}</div>}

        {view === "tasks" && <div className="task-layout">
          <aside className="task-list panel">
            <div className="panel-title"><div><h2>采集任务</h2><p>{tasks.length} 个任务</p></div><button className="icon-button" onClick={() => setView("new")}>＋</button></div>
            {!tasks.length && <div className="empty"><b>还没有采集任务</b><p>先上传商品信息并选择数据源。</p><button className="primary" onClick={() => setView("new")}>创建第一个任务</button></div>}
            {tasks.map((task) => <button key={task.id} className={`task-list-item ${activeTask?.id === task.id ? "active" : ""}`} onClick={() => setActiveId(task.id)}>
              <span className="task-thumb">{task.product.imageUrl ? <img src={task.product.imageUrl} alt="" /> : task.product.name.slice(0, 1)}</span><span><b>{task.product.name}</b><small>{task.filters.market} · {task.product.category || "识图搜索"}</small><em>{timeLabel(task.updatedAt)}</em></span><i className={`phase-dot ${task.status}`} />
            </button>)}
          </aside>

          <section className="task-content">{activeTask ? <>
            <article className="task-hero panel">
              <div className="task-identity"><span className="task-thumb large">{activeTask.product.imageUrl ? <img src={activeTask.product.imageUrl} alt="" /> : activeTask.product.name.slice(0, 1)}</span><div><div className="title-row"><h2>{activeTask.product.name}</h2><span className={`status ${activeTask.status}`}>{phaseLabels[activeTask.phase] || activeTask.phase}</span></div><p>{activeTask.product.imageUrl ? "识图搜索" : activeTask.product.category || "商品名搜索"} · {activeTask.filters.market} · {rankingLabel(activeTask.filters)}{activeTask.collectionRevision ? ` · 批次 R${activeTask.collectionRevision}` : ""}</p></div></div>
              <div className="hero-stats"><span><small>完整榜单</small><b>{displayVideos.length}</b></span><span><small>严格候选</small><b>{activeTask.candidates.filter((item) => item.selected).length}</b></span><span><small>覆盖数据源</small><b>{Object.values(activeTask.sources).filter((source) => source.importedCount > 0).length}/3</b></span></div>
            </article>

            <article className="panel workflow-panel">
              <div className="panel-title"><div><h2>郑和自动采集脚本流程</h2><p>服务端启动独立脚本，自动进入榜单、应用筛选、采集关联视频并同步增长工作台。</p></div><span className="task-id">{activeTask.id}</span></div>
              <div className="workflow-steps">{["商品与筛选", "打开数据源", "进入功能模块", "筛选并导出", "解析与去重", "增长工作台"].map((step, index) => {
                const completed = index === 0 || (index <= 3 && Object.values(activeTask.sources).some((source) => source.status !== "idle")) || (index === 4 && displayVideos.length > 0) || (index === 5 && activeTask.status === "completed");
                return <div className={completed ? "done" : ""} key={step}><i>{completed ? "✓" : index + 1}</i><span>{step}</span></div>;
              })}</div>
            </article>

            <div className="source-grid">{providers.filter((provider) => activeTask.sources[provider.key]).map((provider) => {
              const source = activeTask.sources[provider.key];
              return <article className="panel source-card" key={provider.key}>
                <div className="source-head"><span className="provider-letter" style={{ background: provider.color }}>{provider.name[0]}</span><span><b>{provider.name}</b><small>{provider.moduleName}</small></span><em className={`status ${source.status}`}>{providerStatus[source.status] || source.status}</em></div>
                <div className="source-count"><b>{source.exportedCount ?? source.importedCount}</b><span>条榜单原始记录{source.account?.plan ? ` · ${source.account.plan}` : ""}</span></div>
                <div className="source-actions"><a className="ghost source-link" href={provider.homepage} target="_blank" rel="noreferrer">打开官网</a><button className="primary" disabled={busy.startsWith(activeTask.id) || ["script_starting", "waiting_script_slot", "waiting_login", "script_filtering", "script_collecting"].includes(source.status)} onClick={() => void action(activeTask.id, provider.key === "zhenghe" ? "run-script" : "run-source", { provider: provider.key })}>{provider.key === "zhenghe" ? (source.status === "failed" ? "重新启动脚本" : "启动自动脚本") : (source.status === "queued" ? "重新排队" : "启动 Codex 采集")}</button>{source.browserJobId && <button className="ghost" disabled={busy.startsWith(activeTask.id)} onClick={() => void syncBrowserJob(activeTask.id, provider.key)}>检查回填结果</button>}</div>
                <p className="source-help">{source.lastError || source.message || source.warnings?.[0] || (provider.key === "zhenghe" ? "点击后自动启动独立脚本；首次使用会打开专用登录窗口。" : source.status === "idle" ? "等待启动 Codex 浏览器采集" : source.status === "queued" ? "任务已排队；保持 Codex 桌面任务可用，完成后会自动回填" : "Codex 将进入目标模块、筛选真实数据并回填")}</p>
                {source.appliedFilters?.length ? <div className="source-filter-audit">{source.appliedFilters.map((filter) => <span key={filter}>{filter}</span>)}</div> : null}
              </article>;
            })}</div>

            <article className="panel import-panel">
              <div className="panel-title"><div><h2>导入平台榜单文件</h2><p>平台导出的 CSV、XLSX 或 JSON 会按批次保留；系统不会把未经验证的文件范围标记为完整榜单。</p></div></div>
              <div className="upload-row"><select value={uploadProvider} onChange={(e) => setUploadProvider(e.target.value as ProviderKey)}>{providers.filter((provider) => activeTask.sources[provider.key]).map((provider) => <option value={provider.key} key={provider.key}>{provider.name}</option>)}</select><button className="upload-zone" onClick={() => fileRef.current?.click()} disabled={busy === "upload"}><span>⇧</span><b>{busy === "upload" ? "正在解析…" : "选择平台导出文件"}</b><small>支持 .csv / .xlsx / .json</small></button><input ref={fileRef} hidden type="file" accept=".csv,.xlsx,.xls,.json" onChange={(e) => void importFile(e.target.files?.[0] || null)} /></div>
            </article>

            <article className="panel candidate-panel">
              <div className="panel-title"><div><h2>完整榜单与严格候选</h2><p>完整保留平台榜单；达到相关性、播放、订单和 GMV 阈值的记录标记为严格候选。</p></div><div className="export-actions"><button className="ghost" disabled={!displayVideos.length} onClick={() => downloadExport(activeTask.id, "csv")}>导出完整 CSV</button><button className="primary" disabled={!displayVideos.length || busy.startsWith(activeTask.id)} onClick={() => void action(activeTask.id, "sync-growth")}>{busy.endsWith("sync-growth") ? "同步中…" : activeTask.growthSync?.status === "completed" ? "重新同步增长工作台" : "同步到增长工作台"}</button></div></div>
              {!displayVideos.length ? <div className="empty compact"><b>等待平台数据</b><p>完成任一数据源采集后，完整榜单会在这里展示并自动生成严格候选。</p></div> : <div className="table-wrap"><table><thead><tr><th>视频</th><th>达人</th><th>播放</th><th>订单</th><th>GMV</th><th>来源</th><th>分层</th></tr></thead><tbody>{displayVideos.slice(0, 100).map((video) => <tr key={video.id}><td><div className="video-title"><span>▶</span><a href={video.videoUrl || undefined} target="_blank" rel="noreferrer"><b>{video.title || video.productName || "未命名视频"}</b><small>{video.productName} · {video.market}</small></a></div></td><td>{video.creator || "—"}</td><td>{formatNumber(video.views)}</td><td><b>{formatNumber(video.orders)}</b></td><td>${formatNumber(video.gmv)}</td><td>{video.sourceNames.map((name) => <em className="source-tag" key={name}>{name}</em>)}</td><td><span className={`score ${video.selected ? "high" : ""}`}>{video.selected ? `候选 ${video.score}` : "整榜"}</span></td></tr>)}</tbody></table></div>}
            </article>

            <article className="panel event-panel"><div className="panel-title"><div><h2>执行记录</h2><p>每一步均落盘，可从中断处继续。</p></div></div><div className="event-list">{activeTask.events.slice(-8).reverse().map((event, index) => <div key={`${event.at}-${index}`}><time>{timeLabel(event.at)}</time><i className={event.level} /><span>{event.message}</span></div>)}</div></article>
          </> : <div className="panel empty"><b>请选择任务</b></div>}</section>
        </div>}
      </section>
      {notice && <div className="toast">{notice}</div>}
    </main>
  );
}
