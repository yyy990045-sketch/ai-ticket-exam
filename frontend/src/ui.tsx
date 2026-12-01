// Shared visual components: Button/Badge/Notice/PageHeader/Loading/EmptyState.
import { AlertCircle, FileText, Loader2 } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { ApiError } from './api';

export function Button({ variant = 'secondary', className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger' }) {
  return <button className={`ui-button button-${variant} ${className}`} {...props} />;
}
export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'green' | 'amber' | 'red' | 'blue' }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}
export function EmptyState({ title, detail }: { title: string; detail: string }) {
  return <div className="empty-state"><FileText size={28} strokeWidth={1.3} /><h3>{title}</h3><p>{detail}</p></div>;
}
export function Loading({ label = '正在加载' }: { label?: string }) {
  return <div className="loading" role="status" aria-live="polite"><Loader2 className="spin" size={20} /><span>{label}</span></div>;
}
export function ErrorPanel({ error }: { error: unknown }) {
  if (!error) return null;
  const message = error instanceof ApiError ? `[${error.code}] ${error.message}` : error instanceof Error ? error.message : '操作未完成';
  return <div className="notice notice-error" role="alert"><AlertCircle size={18} /><div><strong>操作未完成</strong><p>{message}</p></div></div>;
}
export function Notice({ children, warning = false }: { children: ReactNode; warning?: boolean }) {
  return <div className={`notice ${warning ? 'notice-warning' : ''}`}>{children}</div>;
}
export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return <div className="page-header"><div><h1>{title}</h1>{description && <p className="page-description">{description}</p>}</div>{actions && <div className="actions">{actions}</div>}</div>;
}
export const formatDate = (value?: string | null) => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '未记录';
export const statusTone = (status: string) => status === '已解决' ? 'green' : status === '处理中' ? 'blue' : status === '高' ? 'red' : status === 'FAILED' || status === 'UNKNOWN' ? 'amber' : 'neutral';
