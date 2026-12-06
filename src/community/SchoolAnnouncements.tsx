import {useEffect, useState} from 'react';
import {Megaphone} from 'lucide-react';
import {api} from './api';
import {useBrand} from '../brand/brand';

interface Announcement {id: string; title: string; body: string; createdAt: string}

/** School-wide notices published in the admin workspace, filtered by the server for this account. */
export function SchoolAnnouncements() {
  const brand = useBrand();
  const [items, setItems] = useState<Announcement[]>([]);
  useEffect(() => {
    let alive = true;
    api<{items?: Announcement[]}>('/announcements').then((r) => alive && setItems(Array.isArray(r?.items) ? r.items.slice(0, 3) : [])).catch(() => {});
    return () => { alive = false; };
  }, []);
  if (!items.length) return null;
  return <section className="school-announcements" aria-labelledby="school-ann-title">
    <h2 id="school-ann-title" className="today-section-title"><Megaphone size={18} aria-hidden="true" /> From {brand.schoolName ? `${brand.schoolName} administrators` : 'your school administrators'}</h2>
    <ul>{items.map((a) => <li key={a.id}><strong>{a.title}</strong><p>{a.body}</p><small>{new Date(a.createdAt).toLocaleDateString()}</small></li>)}</ul>
  </section>;
}
