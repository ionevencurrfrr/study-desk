import { afterEach, describe, expect, it } from 'vitest';
import badgeSvg from '../../public/brand/river-dell-badge.svg?raw';
import { cleanup, render, screen } from '@testing-library/react';
import { SchoolBadge } from './SchoolBadge';

afterEach(cleanup);

describe('SchoolBadge', () => {
  it('renders the full circular River Dell badge from the local brand asset', () => {
    render(<SchoolBadge />);

    const badge = screen.getByRole('img', {
      name: 'River Dell High School Hawks Fly Higher badge'
    });
    expect(badge.getAttribute('src')).toBe('/brand/river-dell-badge.svg');
    expect(badge.getAttribute('width')).toBe('200');
    expect(badge.getAttribute('height')).toBe('200');
    expect(badge.className).toContain('school-badge');
  });

  it('keeps both arc lines and embeds the matching hawk, not the pass photo or personal fields', () => {
    expect(badgeSvg).toMatch(/>Hawks Fly Higher<\/textPath>/);
    expect(badgeSvg).toMatch(/>River Dell High School<\/textPath>/);
    expect(badgeSvg).toContain('data:image/png;base64,');
    expect(badgeSvg).toMatch(/<title[^>]*>River Dell High School Hawks Fly Higher badge<\/title>/);
    expect(badgeSvg).not.toMatch(/Library Lunch Pass|Student name|Issued by|signature/i);
  });
});
