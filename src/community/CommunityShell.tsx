import { useState, type ReactNode } from 'react';
import {
  BookOpen, CalendarDays, ClipboardList, Home, Users, ShieldCheck, Settings,
  LogOut, Menu, GraduationCap, Sun, Moon
} from 'lucide-react';
import type { Viewer } from './api';

export interface ShellProps {
  user: Viewer;
  view: string;
  onNavigate: (view: string) => void;
  onSignOut: () => void;
  onRefresh: () => void;
  children: ReactNode;
}

export function CommunityShell({ user, view, onNavigate, onSignOut, onRefresh, children }: ShellProps) {
  const [open, setOpen] = useState(false);
  const [dark, setDark] = useState(false);

  // Route keys stay stable: only the visible label changes from Homework to
  // Assignments. Study guides and teacher practice are assignments too.
  const nav = [
    { key: 'home', label: 'My day', Icon: Home },
    { key: 'classes', label: 'Classes', Icon: GraduationCap },
    { key: 'homework', label: 'Assignments', Icon: ClipboardList },
    { key: 'sets', label: 'Study sets', Icon: BookOpen },
    { key: 'schedule', label: 'Now & next', Icon: CalendarDays },
    ...(user.role === 'student' ? [{ key: 'peers', label: 'Study buddies', Icon: Users }] : []),
    ...(['parent', 'admin', 'student'].includes(user.role)
      ? [{ key: 'family', label: user.role === 'student' ? 'Family access' : 'Family', Icon: Users }]
      : []),
    ...(user.role === 'admin' && user.verified
      ? [{ key: 'admin', label: 'School overview', Icon: ShieldCheck }]
      : []),
    ...(user.verified && ['teacher', 'admin'].includes(user.role)
      ? [
          { key: 'progress', label: 'Class progress', Icon: GraduationCap },
          { key: 'moderation', label: 'Reports & support', Icon: ShieldCheck }
        ]
      : []),
    { key: 'settings', label: 'My account', Icon: Settings }
  ].filter(
    (item) =>
      (user.role !== 'parent' || !['classes', 'schedule'].includes(item.key)) &&
      (user.role !== 'admin' || item.key !== 'schedule')
  );

  return (
    <div className={`community-app ${dark ? 'community-dark' : ''}`}>
      <a className="skip-link" href="#community-main">Skip to content</a>
      <aside className={`community-sidebar ${open ? 'is-open' : ''}`}>
        <button
          className="community-brand"
          aria-label="StuddyBuddy · River Dell School District"
          onClick={() => onNavigate('home')}
        >
          <span className="community-mark" aria-hidden="true">sb</span>
          <span className="community-brand-text">
            <span className="community-brand-name">StuddyBuddy</span>
            <small>RIVER DELL SCHOOL DISTRICT</small>
          </span>
        </button>
        <p className="community-brand-tag">Independent · not district-run</p>
        <p className="community-nav-label">STUDY FIRST · TOGETHER</p>
        <nav aria-label="Community navigation">
          {nav.map(({ key, label, Icon }) => (
            <button
              key={key}
              aria-current={view === key ? 'page' : undefined}
              onClick={() => { onNavigate(key); setOpen(false); }}
            >
              <Icon size={19} />{label}
            </button>
          ))}
        </nav>
        <div className="community-sidebar-footer">
          <a href="/local"><BookOpen size={16} />Private study desk →</a>
          <p>Independent project. Not affiliated with or endorsed by River Dell School District.</p>
        </div>
      </aside>
      <div className="community-main-wrap">
        <header className="community-topbar">
          <button
            className="quiet community-mobile-toggle"
            aria-label="Toggle community navigation"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <Menu size={22} />
          </button>
          <span className="community-campus">
            {user.campus === 'rdhs' ? 'High school' : 'Middle school'}
            <small>{user.role === 'admin' ? 'School admin' : user.role}</small>
          </span>
          <div className="community-actions">
            <button
              className="quiet"
              aria-label={dark ? 'Use light colors' : 'Use dark colors'}
              onClick={() => setDark(!dark)}
            >
              {dark ? <Sun size={18} /> : <Moon size={18} />}
            </button>
            <span className="community-user-name">{user.displayName}</span>
            <button className="quiet" onClick={onSignOut}>
              <LogOut size={16} /><span>Sign out</span>
            </button>
          </div>
        </header>
        <p className="community-independence-bar">
          Independent community — not run or endorsed by River Dell School District.
        </p>
        <main id="community-main" className="community-main">
          {!user.verified && (
            <div className="community-pending" role="status">
              <span>
                <strong>Your private workspace is ready.</strong> Class, peer and staff access needs approval.
              </span>
              <button className="secondary" onClick={onRefresh}>Refresh account</button>
            </div>
          )}
          {children}
        </main>
      </div>
    </div>
  );
}
