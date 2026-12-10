import { useEffect, useState } from 'react';
import { api } from '../api/client.js';
import { Icon } from './ui.jsx';

/**
 * Choose who can read a document: everyone in the company, or a restricted set of departments
 * (groups) and people. Admins and the uploader always keep access. The server validates every id.
 */
export default function AccessPicker({ value, onChange, groups }) {
  const [people, setPeople] = useState(null);
  const restricted = value.accessPolicy === 'restricted';
  useEffect(() => {
    if (restricted && people === null) api.directory().then((r) => setPeople(r.users)).catch(() => setPeople([]));
  }, [restricted, people]);

  const toggle = (key, id) => {
    const set = new Set(value[key]);
    set.has(id) ? set.delete(id) : set.add(id);
    onChange({ ...value, [key]: [...set] });
  };

  return (
    <div className="stack">
      <div className="access-options" role="radiogroup" aria-label="Who can access">
        <button type="button" role="radio" aria-checked={restricted} className={`access-option ${restricted ? 'on' : ''}`} onClick={() => onChange({ ...value, accessPolicy: 'restricted' })}>
          <Icon name="lock" />
          <div><b>Restricted</b><span>Only selected departments and people (plus admins and the uploader).</span></div>
        </button>
        <button type="button" role="radio" aria-checked={!restricted} className={`access-option ${!restricted ? 'on' : ''}`} onClick={() => onChange({ ...value, accessPolicy: 'company', allowedGroups: [], allowedUsers: [] })}>
          <Icon name="globe" />
          <div><b>Everyone in the company</b><span>All active members can find and cite it.</span></div>
        </button>
      </div>
      {restricted && (
        <>
          <div>
            <div className="field" style={{ marginBottom: 8 }}>Departments</div>
            {groups.length ? (
              <div className="chips">
                {groups.map((g) => (
                  <button type="button" key={g.id} className={`chip-toggle ${value.allowedGroups.includes(g.id) ? 'on' : ''}`} aria-pressed={value.allowedGroups.includes(g.id)} onClick={() => toggle('allowedGroups', g.id)}>
                    {g.name}
                  </button>
                ))}
              </div>
            ) : <p className="faint small">No departments yet. Administrators can create them under Access &amp; Members.</p>}
          </div>
          <div>
            <div className="field" style={{ marginBottom: 8 }}>Specific people</div>
            {people === null ? <p className="faint small">Loading…</p> : people.length ? (
              <div className="chips">
                {people.map((u) => (
                  <button type="button" key={u.id} title={u.email} className={`chip-toggle ${value.allowedUsers.includes(u.id) ? 'on' : ''}`} aria-pressed={value.allowedUsers.includes(u.id)} onClick={() => toggle('allowedUsers', u.id)}>
                    {u.name}
                  </button>
                ))}
              </div>
            ) : <p className="faint small">No other members.</p>}
          </div>
          {!value.allowedGroups.length && !value.allowedUsers.length && (
            <div className="alert info small"><Icon name="lock" size={15} />Nobody else is selected: only administrators and the uploader will have access.</div>
          )}
        </>
      )}
    </div>
  );
}
