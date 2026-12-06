import { afterEach, describe, expect, it } from 'vitest';
import badgeSvg from '../../public/brand/river-dell-badge.svg?raw';
import markSvg from '../../public/brand/classamigo-mark.svg?raw';
import { cleanup, render, screen } from '@testing-library/react';
import { SchoolBadge } from './SchoolBadge';
import { BrandProvider, BRAND_PRESETS, DEFAULT_BRAND } from '../brand/brand';

afterEach(cleanup);

describe('SchoolBadge', () => {
  it('renders the configured default brand badge from a local asset', () => {
    render(<SchoolBadge />);
    const badge = screen.getByRole('img', { name: DEFAULT_BRAND.badge.alt });
    expect(badge.getAttribute('src')).toBe(DEFAULT_BRAND.badge.src);
    expect(badge.getAttribute('src')).toMatch(/^\/brand\//);
    expect(badge.getAttribute('width')).toBe('200');
    expect(badge.className).toContain('school-badge');
  });

  it('uses the neutral ClassAmigo mark for the classamigo brand and the Hawks badge for River Dell', () => {
    const neutral = render(<BrandProvider brand={BRAND_PRESETS.classamigo}><SchoolBadge /></BrandProvider>);
    expect(screen.getByRole('img', { name: 'ClassAmigo mark' }).getAttribute('src')).toBe('/brand/classamigo-mark.svg');
    neutral.unmount();
    render(<BrandProvider brand={BRAND_PRESETS['river-dell']}><SchoolBadge /></BrandProvider>);
    expect(screen.getByRole('img', { name: 'River Dell High School Hawks Fly Higher badge' }).getAttribute('src')).toBe('/brand/river-dell-badge.svg');
  });

  it('keeps both River Dell arc lines and the hawk, not the pass photo or personal fields', () => {
    expect(badgeSvg).toMatch(/>Hawks Fly Higher<\/textPath>/);
    expect(badgeSvg).toMatch(/>River Dell High School<\/textPath>/);
    expect(badgeSvg).toContain('data:image/png;base64,');
    expect(badgeSvg).not.toMatch(/Library Lunch Pass|Student name|Issued by|signature/i);
  });

  it('ships a neutral mark with no school name or remote references', () => {
    expect(markSvg).toMatch(/<title[^>]*>ClassAmigo mark<\/title>/);
    expect(markSvg).not.toMatch(/River Dell|https?:\/\/(?!www\.w3\.org)/);
  });
});
