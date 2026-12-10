import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client.js';
import { Icon, Spinner, timeAgo } from '../components/ui.jsx';

const TYPE_ICON = {
  'doc.indexed': 'check', 'doc.failed': 'alert',
  'invite.approval_requested': 'key', 'invite.approved': 'check', 'invite.rejected': 'x', 'invite.accepted': 'users',
};

/** In-app notifications (real events from the server). Polls every 30 s while the tab is visible. */
export default function NotificationBell({ companyId }) {
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const nav = useNavigate();

  const load = useCallback(() => {
    if (document.visibilityState === 'hidden') return;
    api.notifications({ limit: 20 }).then(setData).catch(() => {});
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 30000);
    document.addEventListener('visibilitychange', load);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', load); };
  }, [load, companyId]);

  useEffect(() => {
    if (!open) return;
    load();
    const close = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open, load]);

  const openItem = async (n) => {
    setOpen(false);
    if (!n.read) api.readNotification(n.id).then(load).catch(() => {});
    if (n.link?.startsWith('/app/')) nav(n.link);
  };
  const unread = data?.unread || 0;

  return (
    <div className="bell" ref={ref}>
      <button className="btn ghost icon sm bell-btn" aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)}>
        <Icon name="bell" size={17} />
        {unread > 0 && <span className="bell-count" aria-hidden>{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className="notif-panel" role="dialog" aria-label="Notifications">
          <div className="row-between notif-head">
            <b>Notifications</b>
            {unread > 0 && <button className="link-btn small" onClick={() => api.readAllNotifications().then(load)}>Mark all read</button>}
          </div>
          {!data ? <div className="center" style={{ padding: 24 }}><Spinner /></div> : data.items.length === 0 ? (
            <div className="notif-empty"><Icon name="inbox" /><span>You're all caught up.</span><span className="faint small">Document processing results and invitation updates appear here.</span></div>
          ) : (
            <ul className="notif-list">
              {data.items.map((n) => (
                <li key={n.id}>
                  <button className={`notif ${n.read ? '' : 'unread'} t-${n.type.split('.')[1]}`} onClick={() => openItem(n)}>
                    <span className="notif-icon"><Icon name={TYPE_ICON[n.type] || 'bell'} size={14} /></span>
                    <span className="grow">
                      <span className="notif-title">{n.title}</span>
                      {n.body && <span className="notif-body">{n.body}</span>}
                      <span className="faint small">{timeAgo(n.createdAt)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
