import { useState, type ReactNode } from 'react';
import {
  BookOpen, Library, Swords, MessageCircle, School, Sparkles, ClipboardCheck, CalendarClock, CalendarDays, CalendarRange, ClipboardList, Home, Users, ShieldCheck, Settings,
  LogOut, Menu, GraduationCap, Sun, Moon
} from 'lucide-react';
import type { Viewer } from './api';
import { BrandLockup } from './BrandLockup';
import { SchoolBadge } from './SchoolBadge';
import { useBrand, brandTitle, campusLabel } from '../brand/brand';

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
  const brand = useBrand();

  // Route keys stay stable while visible labels change: Homework remains
  // `homework` as Assignments, and the friend flow keeps the `peers` key under
  // the Friends label. Study guides and teacher practice are assignments too.
  const nav = [
    { key: 'home', label: user.role === 'student' ? 'Today' : user.role === 'admin' ? 'Overview' : 'Home', Icon: Home },
    ...(user.role === 'student' ? [{ key: 'library', label: 'Study', Icon: Library }] : []),
    ...(user.role === 'student' ? [{ key: 'challenges', label: 'Head-to-head', Icon: Swords }] : []),
    ...(user.role === 'student' ? [{ key: 'messages', label: 'Messages', Icon: MessageCircle }] : []),
    ...(['student', 'teacher'].includes(user.role) ? [{ key: 'classroom', label: 'Classroom', Icon: School }] : []),
    ...(user.role === 'teacher' && user.verified
      ? [{ key: 'create', label: 'Create & assign', Icon: Sparkles }, { key: 'review', label: 'Review work', Icon: ClipboardCheck }]
      : []),
    { key: 'classes', label: 'Classes', Icon: GraduationCap },
    { key: 'homework', label: 'Assignments', Icon: ClipboardList },
    ...(['student', 'teacher'].includes(user.role)
      ? [
          { key: 'weekly-plan', label: 'Weekly plan', Icon: CalendarRange },
          { key: 'extra-help', label: 'Extra help', Icon: CalendarClock }
        ]
      : []),
    { key: 'sets', label: 'Study sets', Icon: BookOpen },
    { key: 'schedule', label: 'Now & next', Icon: CalendarDays },
    ...(user.role === 'student' ? [{ key: 'peers', label: 'Friends', Icon: Users }] : []),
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
          aria-label={brandTitle(brand)}
          onClick={() => onNavigate('home')}
        >
          <BrandLockup as="span" variant="sidebar" showSlogan={false} />
        </button>
        <p className="community-brand-slogan">{brand.slogan.lead} <span>{brand.slogan.accent}</span></p>
        <p className="community-brand-tag">{brand.shortIndependence}</p>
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
          <p className="community-brand-promise">{brand.supporting}</p>
          <p>{brand.independenceNotice}</p>
        </div>
      </aside>
      <div className="community-main-wrap">
        <header className="community-topbar">
          <div className="community-topbar-start">
            <button
              className="quiet community-mobile-toggle"
              aria-label="Toggle community navigation"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              <Menu size={22} />
            </button>
            <button
              className="community-topbar-brand"
              aria-label={`${brand.productName} home`}
              onClick={() => { onNavigate('home'); setOpen(false); }}
            >
              <SchoolBadge size="topbar" />
            </button>
            <span className="community-campus">
              {campusLabel(brand, user.campus)}
              <small>{user.role === 'admin' ? 'School admin' : user.role}</small>
            </span>
          </div>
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
          Independent community — not run or endorsed by {brand.schoolFullName ?? 'any school or district'}.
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
