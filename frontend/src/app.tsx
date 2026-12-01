import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { get, patch, post, ApiError, type AdminTicket, type TicketDetail, type TicketView } from './api';
import { Badge, Button, EmptyState, ErrorPanel, formatDate, Loading, Notice, PageHeader, statusTone } from './ui';

// 用户端：提交工单 + 编号和邮箱联合查询。AI 分析与建议不在用户端展示。
function CustomerPage() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<TicketView | null>(null);
  const [submitted, setSubmitted] = useState<string | null>(null);
  const keyRef = useState(() => crypto.randomUUID())[0];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return; // 防止重复点击：一次提交只建一张工单
    const form = new FormData(event.currentTarget);
    setBusy(true); setError(null); setResult(null);
    try {
      const created = await post<{ ticket_no: string }>('/api/tickets', {
        name: String(form.get('name') ?? ''), email: String(form.get('email') ?? ''),
        description: String(form.get('description') ?? ''), order_id: String(form.get('order_id') ?? ''),
      }, keyRef);
      setSubmitted(created.ticket_no);
    } catch (e) { setError(e); } finally { setBusy(false); }
  }
  async function lookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true); setError(null); setResult(null);
    try {
      setResult(await get<TicketView>(`/api/tickets/lookup?ticket_no=${encodeURIComponent(String(form.get('ticket_no') ?? ''))}&email=${encodeURIComponent(String(form.get('email') ?? ''))}`));
    } catch (e) { setError(e); } finally { setBusy(false); }
  }
  return <>
    <PageHeader title="提交问题与进度查询" description="提交后生成唯一工单编号；凭编号与提交邮箱查询自己的处理状态与公开回复。" />
    <Notice warning>全部为虚构客户与模拟业务数据，不涉及真实支付或退款。AI 分析与建议仅在管理端展示。</Notice>
    <ErrorPanel error={error} />
    <div className="grid-two">
      <form className="form-stack panel" onSubmit={submit}>
        <h2>提交新问题</h2>
        <label>姓名<input name="name" required maxLength={100} /></label>
        <label>邮箱<input name="email" type="email" required maxLength={200} /></label>
        <label>订单号（可选，也可直接写在问题描述中）<input name="order_id" maxLength={64} placeholder="如 A1002" /></label>
        <label>问题描述<textarea name="description" required maxLength={4000} rows={6} placeholder="例如：订单 A1002 被扣款两次，请核实" /></label>
        <Button type="submit" variant="primary" disabled={busy}>{busy ? '正在提交并分析…' : '提交工单'}</Button>
        {submitted && <Notice>工单已保存，编号 <strong>{submitted}</strong>。请凭编号与邮箱查询进度。</Notice>}
      </form>
      <div>
        <form className="form-stack panel" onSubmit={lookup}>
          <h2>查询我的工单</h2>
          <label>工单编号<input name="ticket_no" required maxLength={64} /></label>
          <label>提交时使用的邮箱<input name="email" type="email" required maxLength={200} /></label>
          <Button type="submit" disabled={busy}>查询进度</Button>
        </form>
        {result && <section className="panel">
          <h2>工单 {result.ticket_no}</h2>
          <p>状态：<Badge tone={statusTone(result.status)}>{result.status}</Badge></p>
          <p>原始问题：{result.description}</p>
          <p>公开回复：{result.public_reply || '管理员尚未回复'}</p>
          <p><small>提交时间：{formatDate(result.created_at)} · 最近更新：{formatDate(result.updated_at)}</small></p>
        </section>}
      </div>
    </div>
  </>;
}

// 管理端：工单列表 + 详情 + 重分析 / 通知重试。
function AdminPage() {
  const [tickets, setTickets] = useState<AdminTicket[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<TicketDetail | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    setError(null);
    try { setTickets((await get<{ tickets: AdminTicket[] }>('/api/admin/tickets')).tickets); }
    catch (e) { setError(e); } finally { setLoading(false); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  const open = async (id: string) => {
    setSelected(id); setDetail(null); setBusy(true); setError(null);
    try { setDetail(await get<TicketDetail>(`/api/admin/tickets/${encodeURIComponent(id)}`)); }
    catch (e) { setError(e); } finally { setBusy(false); }
  };
  const mutate = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await fn(); await refresh(); if (selected) await open(selected); }
    catch (e) { setError(e); } finally { setBusy(false); }
  };

  return <>
    <PageHeader title="AI 工单工作台" description="查看 AI 分类、优先级、摘要、建议、工具调用与通知结果；处理工单与重试通知。" actions={<Button onClick={() => void refresh()} disabled={busy}>刷新列表</Button>} />
    <ErrorPanel error={error} />
    {loading ? <Loading /> : tickets.length === 0 ? <EmptyState title="暂无工单" detail="用户提交的第一张工单会显示在这里。" /> :
      <table className="data-table">
        <thead><tr><th>工单编号</th><th>客户</th><th>状态</th><th>分类</th><th>优先级</th><th>部门 / 负责人</th><th>通知</th><th></th></tr></thead>
        <tbody>{tickets.map(t => <tr key={t.id}>
          <td>{t.ticket_no}</td><td>{t.name}</td><td><Badge tone={statusTone(t.status)}>{t.status}</Badge></td>
          <td>{t.category || (t.analysis_status === 'FAILED' ? '分析失败' : '分析中')}</td>
          <td>{t.priority ? <Badge tone={statusTone(t.priority)}>{t.priority}</Badge> : '—'}</td>
          <td>{t.department ? `${t.department} / ${t.assignee}` : '—'}</td>
          <td>{t.notification_status ? <Badge tone={statusTone(t.notification_status)}>{t.notification_status === 'SUCCESS' ? '成功' : t.notification_status === 'FAILED' ? '失败' : t.notification_status === 'UNKNOWN' ? '结果未知' : t.notification_status}</Badge> : '—'}</td>
          <td><Button variant="ghost" onClick={() => void open(t.id)}>查看处理</Button></td>
        </tr>)}</tbody>
      </table>}
    {selected && detail && <section className="panel">
      <PageHeader title={`工单详情 ${detail.ticket.ticket_no}`} description={formatDate(String(detail.ticket.created_at ?? ''))} />
      {busy && <Loading label="正在处理…" />}
      <div className="grid-two">
        <div>
          <h3>原始问题</h3>
          <p>{String(detail.ticket.description)}</p>
          <p><small>客户：{String(detail.ticket.name)} · {String(detail.ticket.email)} · 订单号：{String(detail.ticket.order_id ?? '未提供')}</small></p>
          <form className="form-stack" onSubmit={async event => {
            event.preventDefault(); const form = new FormData(event.currentTarget);
            await mutate(() => patch(`/api/admin/tickets/${encodeURIComponent(selected)}`, {
              status: String(form.get('status') ?? ''), assignee: String(form.get('assignee') ?? ''), public_reply: String(form.get('public_reply') ?? ''),
            }));
          }}>
            <label>状态<select name="status" defaultValue={String(detail.ticket.status)}><option>待处理</option><option>处理中</option><option>已解决</option></select></label>
            <label>负责人<input name="assignee" defaultValue={String(detail.ticket.assignee ?? '')} maxLength={100} /></label>
            <label>公开回复（客户可见）<textarea name="public_reply" defaultValue={String(detail.ticket.public_reply ?? '')} rows={3} maxLength={4000} /></label>
            <Button type="submit" variant="primary" disabled={busy}>保存处理</Button>
          </form>
          <p><Button disabled={busy} onClick={() => void mutate(() => post(`/api/admin/tickets/${encodeURIComponent(selected)}/reanalyze`, {}))}>重新分析</Button></p>
        </div>
        <div>
          <h3>AI 分析记录</h3>
          {detail.analyses.map(analysis => <article className="evidence-item" key={analysis.id}>
            <p>第 {analysis.attempt} 次分析 · <Badge tone={analysis.status === 'SUCCESS' ? 'green' : analysis.status === 'FAILED' ? 'red' : 'neutral'}>{analysis.status}</Badge></p>
            {analysis.status === 'FAILED' ? <Notice warning>分析失败：{analysis.error_code} {analysis.error_message}</Notice> : <>
              <p>分类：{analysis.category} · 优先级：{analysis.priority ? <Badge tone={statusTone(analysis.priority)}>{analysis.priority}</Badge> : '—'}</p>
              <p><strong>摘要：</strong>{analysis.summary}</p>
              <p><strong>建议：</strong>{analysis.suggestion}</p>
              {analysis.validated_output && <details><summary>业务校验与模型记录</summary><pre>{analysis.validated_output}</pre></details>}
            </>}
            {analysis.tool_calls.length > 0 && <details><summary>工具调用记录（{analysis.tool_calls.length}）</summary>
              {analysis.tool_calls.map(call => <div key={call.id} className="evidence-item"><code>{call.tool_name}({call.arguments})</code><pre>{call.result}</pre></div>)}
            </details>}
          </article>)}
          <h3>通知结果</h3>
          {detail.notifications.length === 0 ? <p>本工单无需发送紧急通知。</p> : detail.notifications.map(n => <article className="evidence-item" key={n.id}>
            <p><Badge tone={statusTone(n.status)}>{n.status}</Badge> · 第 {n.attempts} 次发送 · {formatDate(n.updated_at)}</p>
            {n.last_error && <Notice warning>{n.last_error}</Notice>}
            <details><summary>通知内容 / 返回</summary><pre>{n.request_payload}</pre><pre>{n.response_payload}</pre></details>
            {(n.status === 'FAILED' || n.status === 'UNKNOWN') && <Button disabled={busy} onClick={() => void mutate(() => post(`/api/admin/notifications/${encodeURIComponent(n.id)}/retry`, {}))}>确认重试通知</Button>}
          </article>)}
        </div>
      </div>
    </section>}
  </>;
}

export function App() {
  const [tab, setTab] = useState<'customer' | 'admin'>(() => window.location.hash === '#admin' ? 'admin' : 'customer');
  useEffect(() => {
    const handler = () => setTab(window.location.hash === '#admin' ? 'admin' : 'customer');
    window.addEventListener('hashchange', handler);
    return () => window.removeEventListener('hashchange', handler);
  }, []);
  return <div className="app-shell">
    <header className="topbar"><div className="wordmark"><span className="brand-mark">AI↗</span><strong>AI Ticket 智能工单</strong></div>
      <nav aria-label="主要导航" className="nav-tabs">
        <a href="#" className={tab === 'customer' ? 'active' : ''}>用户端</a>
        <a href="#admin" className={tab === 'admin' ? 'active' : ''}>管理端</a>
      </nav>
    </header>
    <main id="main" className="main-content">{tab === 'customer' ? <CustomerPage /> : <AdminPage />}</main>
    <footer className="app-footer"><span>AI Ticket · 演示系统</span><span>全部数据为虚构</span></footer>
  </div>;
}

export function ErrorBoundaryFallback() {
  return <EmptyState title="页面未能正常显示" detail="请重新打开页面；已保存的记录不会丢失。" />;
}
